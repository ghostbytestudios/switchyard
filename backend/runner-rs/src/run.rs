use std::collections::BTreeMap;
use std::os::unix::fs::{chown, PermissionsExt};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::config::Config;
use crate::exec::{self, Event, Exit, Feed, Limits, Log, Sink};
use crate::packages;

const HARNESS_PY: &str = include_str!("harness.py");
const HARNESS_JS: &str = include_str!("harness.mjs");
const TYPESCRIPT_NODE: (u32, u32) = (22, 18);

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
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub logs: Vec<Log>,
    pub ms: u64,
}

fn failure(message: impl Into<String>, retryable: bool) -> RunResponse {
    RunResponse {
        ok: false,
        output: None,
        error: Some(message.into()),
        retryable,
        logs: Vec::new(),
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

#[derive(Clone, Copy, PartialEq)]
enum Language {
    Python,
    JavaScript,
    TypeScript,
}

impl Language {
    fn of(name: &str) -> Option<Language> {
        match name {
            "python" => Some(Language::Python),
            "javascript" => Some(Language::JavaScript),
            "typescript" => Some(Language::TypeScript),
            _ => None,
        }
    }

    fn file(self) -> &'static str {
        match self {
            Language::Python => "main.py",
            Language::JavaScript => "main.mjs",
            Language::TypeScript => "main.mts",
        }
    }

    fn harness(self) -> (&'static str, &'static str) {
        match self {
            Language::Python => ("harness.py", HARNESS_PY),
            _ => ("harness.mjs", HARNESS_JS),
        }
    }
}

pub fn node_version(node: &str) -> Option<(u32, u32)> {
    static VERSION: OnceLock<Option<(u32, u32)>> = OnceLock::new();
    *VERSION.get_or_init(|| {
        let output = std::process::Command::new(node)
            .arg("--version")
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&output.stdout);
        let mut parts = text.trim().trim_start_matches('v').split('.');
        Some((parts.next()?.parse().ok()?, parts.next()?.parse().ok()?))
    })
}

pub fn typescript_ready(node: &str) -> bool {
    node_version(node).is_some_and(|version| version >= TYPESCRIPT_NODE)
}

fn write_private(path: &Path, text: &str, uid: Option<u32>) -> std::io::Result<()> {
    std::fs::write(path, text)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    if let Some(uid) = uid {
        chown(path, Some(uid), Some(uid))?;
    }
    Ok(())
}

fn prepare(
    dir: &Path,
    language: Language,
    request: &RunRequest,
    site: Option<&Path>,
    uid: Option<u32>,
) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    if let Some(uid) = uid {
        chown(dir, Some(uid), Some(uid))?;
    }
    let (harness, text) = language.harness();
    write_private(&dir.join(language.file()), &request.code, uid)?;
    write_private(&dir.join(harness), text, uid)?;
    if let (Some(site), true) = (site, language != Language::Python) {
        std::os::unix::fs::symlink(site.join("node_modules"), dir.join("node_modules"))?;
    }
    write_private(
        &dir.join("ctx.json"),
        &serde_json::to_string(&request.context).unwrap_or_else(|_| "null".into()),
        uid,
    )
}

fn open_feed(dir: &Path, uid: Option<u32>) -> std::io::Result<Feed> {
    let path = dir.join("events.jsonl");
    let feed = Feed::create(&path)?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    if let Some(uid) = uid {
        chown(&path, Some(uid), Some(uid))?;
    }
    Ok(feed)
}

pub fn run(config: &Config, slot: usize, request: &RunRequest) -> RunResponse {
    let mut logs = Vec::new();
    let mut response = run_with(config, slot, request, &mut |event| {
        if let Event::Log(log) = event {
            logs.push(log);
        }
        true
    });
    response.logs = logs;
    response
}

pub fn run_with(config: &Config, slot: usize, request: &RunRequest, sink: Sink) -> RunResponse {
    let started = Instant::now();
    let mut response = run_inner(config, slot, request, sink);
    response.ms = started.elapsed().as_millis() as u64;
    response
}

fn run_inner(config: &Config, slot: usize, request: &RunRequest, sink: Sink) -> RunResponse {
    let Some(language) = Language::of(&request.language) else {
        return failure(
            format!(
                "The code runner does not support the language \"{}\".",
                request.language
            ),
            false,
        );
    };
    if language == Language::TypeScript && !typescript_ready(&config.node) {
        return failure(
            format!(
                "TypeScript needs Node.js {}.{} or later in the code runner.",
                TYPESCRIPT_NODE.0, TYPESCRIPT_NODE.1
            ),
            false,
        );
    }
    if let Some(bad) = request.env.keys().find(|name| !valid_env_name(name)) {
        return failure(
            format!("\"{bad}\" is not a correct name for an environment variable."),
            false,
        );
    }
    let uid = config.uid_base.map(|base| base + slot as u32);
    let timeout = Duration::from_millis(request.timeout_ms.clamp(1000, 300_000));
    let memory_mb = request.memory_mb.clamp(128, 4096);

    let site = match packages::ensure(
        config,
        &request.language,
        &request.packages,
        uid,
        &mut *sink,
    ) {
        Ok(site) => site,
        Err(error) => return failure(error.message, false),
    };

    let serial = COUNTER.fetch_add(1, Ordering::Relaxed);
    let dir = config
        .work_dir
        .join(format!("run-{}-{slot}-{serial}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let prepared =
        prepare(&dir, language, request, site.as_deref(), uid).and_then(|_| open_feed(&dir, uid));
    let mut feed = match prepared {
        Ok(feed) => feed,
        Err(error) => {
            let _ = std::fs::remove_dir_all(&dir);
            return failure(
                format!("The work folder of the code runner is not available. {error}"),
                true,
            );
        }
    };

    let (program, args) = match language {
        Language::Python => {
            let mut args = vec!["-u".to_string(), "-B".to_string(), "harness.py".to_string()];
            if let Some(site) = &site {
                args.push(site.to_string_lossy().to_string());
            }
            (&config.python, args)
        }
        _ => {
            let mut args = vec![
                format!("--max-old-space-size={}", memory_mb * 3 / 4),
                "--disable-warning=ExperimentalWarning".to_string(),
            ];
            if language == Language::TypeScript {
                args.push("--experimental-transform-types".to_string());
            }
            args.push("harness.mjs".to_string());
            args.push(language.file().to_string());
            (&config.node, args)
        }
    };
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
        limit_address_space: language == Language::Python,
        uid,
        max_log_bytes: config.max_log_bytes,
    };
    let finished = exec::run(program, &args, &dir, &env, &limits, Some(&mut feed), sink);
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
            return failure(format!("The code did not start. {error}"), true);
        }
    };
    if finished.exit == Exit::Abandoned {
        return failure("The worker stopped the code.", false);
    }
    if finished.exit == Exit::Memory {
        return failure(
            format!("The code used more than {memory_mb} MB of memory."),
            false,
        );
    }
    if finished.exit == Exit::TimedOut {
        return failure(
            format!("The code ran longer than {} seconds.", timeout.as_secs()),
            false,
        );
    }
    if matches!(result, Some(size) if size as usize > config.max_output_bytes) {
        return failure(
            format!(
                "The output is larger than {} KB.",
                config.max_output_bytes / 1024
            ),
            false,
        );
    }
    let parsed = payload.and_then(|text| serde_json::from_str::<Value>(&text).ok());
    match parsed {
        Some(value) if value.get("ok") == Some(&Value::Bool(true)) => RunResponse {
            ok: true,
            output: Some(value.get("output").cloned().unwrap_or(Value::Null)),
            error: None,
            retryable: false,
            logs: Vec::new(),
            ms: 0,
        },
        Some(value) => failure(
            value
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("The code failed.")
                .to_string(), false),
        None => failure(
            format!(
                "The code stopped before it gave a result. It is possible that it used more than {memory_mb} MB of memory."
            ), false),
    }
}
