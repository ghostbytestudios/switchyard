use std::collections::BTreeMap;
use std::os::unix::fs::{chown, PermissionsExt};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::config::Config;
use crate::exec::{self, Exit, Limits, Log};
use crate::packages;

const HARNESS_PY: &str = include_str!("harness.py");

static COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRequest {
    pub language: String,
    pub code: String,
    #[serde(default)]
    pub packages: Vec<String>,
    #[serde(default)]
    pub context: Value,
    pub timeout_ms: u64,
    pub memory_mb: u64,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct RunResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub retryable: bool,
    pub logs: Vec<Log>,
    pub ms: u64,
}

fn failure(message: impl Into<String>, retryable: bool, logs: Vec<Log>) -> RunResponse {
    RunResponse {
        ok: false,
        output: None,
        error: Some(message.into()),
        retryable,
        logs,
        ms: 0,
    }
}

fn valid_env_name(name: &str) -> bool {
    let reserved = [
        "PATH",
        "HOME",
        "TMPDIR",
        "LANG",
        "LD_PRELOAD",
        "LD_LIBRARY_PATH",
    ];
    !name.is_empty()
        && name.len() <= 80
        && name
            .chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
        && !name.starts_with(|c: char| c.is_ascii_digit())
        && !reserved.contains(&name)
        && !name.starts_with("PYTHON")
        && !name.starts_with("NODE_")
}

fn write_private(path: &Path, text: &str, uid: Option<u32>) -> std::io::Result<()> {
    std::fs::write(path, text)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    if let Some(uid) = uid {
        chown(path, Some(uid), Some(uid))?;
    }
    Ok(())
}

fn prepare(dir: &Path, request: &RunRequest, uid: Option<u32>) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    if let Some(uid) = uid {
        chown(dir, Some(uid), Some(uid))?;
    }
    write_private(&dir.join("main.py"), &request.code, uid)?;
    write_private(&dir.join("harness.py"), HARNESS_PY, uid)?;
    write_private(
        &dir.join("ctx.json"),
        &serde_json::to_string(&request.context).unwrap_or_else(|_| "null".into()),
        uid,
    )
}

pub fn run(config: &Config, slot: usize, request: &RunRequest) -> RunResponse {
    let started = Instant::now();
    let mut response = run_inner(config, slot, request);
    response.ms = started.elapsed().as_millis() as u64;
    response
}

fn run_inner(config: &Config, slot: usize, request: &RunRequest) -> RunResponse {
    if request.language != "python" {
        return failure(
            format!(
                "The code runner does not support the language \"{}\".",
                request.language
            ),
            false,
            vec![],
        );
    }
    if let Some(bad) = request.env.keys().find(|name| !valid_env_name(name)) {
        return failure(
            format!("\"{bad}\" is not a correct name for an environment variable."),
            false,
            vec![],
        );
    }
    let uid = config.uid_base.map(|base| base + slot as u32);
    let timeout = Duration::from_millis(request.timeout_ms.clamp(1000, 300_000));
    let memory_mb = request.memory_mb.clamp(128, 4096);

    let site = match packages::ensure(config, &request.language, &request.packages, uid) {
        Ok(site) => site,
        Err(error) => return failure(error.message, false, error.logs),
    };

    let serial = COUNTER.fetch_add(1, Ordering::Relaxed);
    let dir = config
        .work_dir
        .join(format!("run-{}-{slot}-{serial}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    if let Err(error) = prepare(&dir, request, uid) {
        let _ = std::fs::remove_dir_all(&dir);
        return failure(
            format!("The work folder of the code runner is not available. {error}"),
            true,
            vec![],
        );
    }

    let mut args = vec!["-u".to_string(), "-B".to_string(), "harness.py".to_string()];
    if let Some(site) = &site {
        args.push(site.to_string_lossy().to_string());
    }
    let home = dir.to_string_lossy().to_string();
    let mut env = vec![
        (
            "PATH".to_string(),
            std::env::var("PATH").unwrap_or_default(),
        ),
        ("HOME".to_string(), home.clone()),
        ("TMPDIR".to_string(), home),
        ("LANG".to_string(), "C.UTF-8".to_string()),
        ("PYTHONDONTWRITEBYTECODE".to_string(), "1".to_string()),
        ("PYTHONUNBUFFERED".to_string(), "1".to_string()),
    ];
    env.extend(request.env.iter().map(|(k, v)| (k.clone(), v.clone())));
    let limits = Limits {
        timeout,
        memory_mb,
        uid,
        max_log_bytes: config.max_log_bytes,
    };
    let finished = exec::run(&config.python, &args, &dir, &env, &limits);
    let result = std::fs::metadata(dir.join("result.json"))
        .ok()
        .map(|meta| meta.len());
    let payload = match result {
        Some(size) if size as usize <= config.max_output_bytes => {
            std::fs::read_to_string(dir.join("result.json")).ok()
        }
        _ => None,
    };
    let _ = std::fs::remove_dir_all(&dir);

    let finished = match finished {
        Ok(finished) => finished,
        Err(error) => {
            return failure(format!("The code did not start. {error}"), true, vec![]);
        }
    };
    let logs = finished.logs;
    if finished.exit == Exit::TimedOut {
        return failure(
            format!("The code ran longer than {} seconds.", timeout.as_secs()),
            false,
            logs,
        );
    }
    if matches!(result, Some(size) if size as usize > config.max_output_bytes) {
        return failure(
            format!(
                "The output is larger than {} KB.",
                config.max_output_bytes / 1024
            ),
            false,
            logs,
        );
    }
    let parsed = payload.and_then(|text| serde_json::from_str::<Value>(&text).ok());
    match parsed {
        Some(value) if value.get("ok") == Some(&Value::Bool(true)) => RunResponse {
            ok: true,
            output: Some(value.get("output").cloned().unwrap_or(Value::Null)),
            error: None,
            retryable: false,
            logs,
            ms: 0,
        },
        Some(value) => failure(
            value
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("The code failed.")
                .to_string(),
            false,
            logs,
        ),
        None => failure(
            format!(
                "The code stopped before it gave a result. It is possible that it used more than {memory_mb} MB of memory."
            ),
            false,
            logs,
        ),
    }
}
