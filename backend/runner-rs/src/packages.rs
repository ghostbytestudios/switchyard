use std::os::unix::fs::{chown, lchown};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use sha2::{Digest, Sha256};

use crate::config::Config;
use crate::exec::{self, Exit, Limits, Log};

static INSTALL: Mutex<()> = Mutex::new(());

pub struct InstallError {
    pub message: String,
    pub logs: Vec<Log>,
}

pub fn valid_package(language: &str, spec: &str) -> bool {
    if spec.is_empty() || spec.len() > 120 {
        return false;
    }
    let first = spec.chars().next().unwrap_or(' ');
    let allowed: &str = match language {
        "python" => "._-[],=<>~!*+",
        _ => "",
    };
    first.is_ascii_alphanumeric()
        && spec
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || allowed.contains(c))
}

pub fn cache_key(language: &str, packages: &[String]) -> String {
    let mut sorted: Vec<&str> = packages.iter().map(String::as_str).collect();
    sorted.sort_unstable();
    sorted.dedup();
    let mut hasher = Sha256::new();
    hasher.update(language.as_bytes());
    for spec in sorted {
        hasher.update(b"\n");
        hasher.update(spec.as_bytes());
    }
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn give_to_root(path: &Path) {
    let _ = lchown(path, Some(0), Some(0));
    if let Ok(meta) = std::fs::symlink_metadata(path) {
        if meta.is_dir() {
            if let Ok(entries) = std::fs::read_dir(path) {
                for entry in entries.flatten() {
                    give_to_root(&entry.path());
                }
            }
        }
    }
}

fn pass_through(env: &mut Vec<(String, String)>, names: &[&str]) {
    for name in names {
        if let Ok(value) = std::env::var(name) {
            if !value.trim().is_empty() {
                env.push((name.to_string(), value));
            }
        }
    }
}

pub fn ensure(
    config: &Config,
    language: &str,
    packages: &[String],
    uid: Option<u32>,
) -> Result<Option<PathBuf>, InstallError> {
    if packages.is_empty() {
        return Ok(None);
    }
    if let Some(bad) = packages.iter().find(|p| !valid_package(language, p)) {
        return Err(InstallError {
            message: format!("The package \"{bad}\" is not a correct package name."),
            logs: Vec::new(),
        });
    }
    let root = config.cache_dir.join(language);
    let key = cache_key(language, packages);
    let ready = root.join(&key);
    if ready.join(".ready").exists() {
        return Ok(Some(ready));
    }

    let _guard = INSTALL.lock().unwrap_or_else(|e| e.into_inner());
    if ready.join(".ready").exists() {
        return Ok(Some(ready));
    }
    let problem = |message: String, logs: Vec<Log>| InstallError { message, logs };
    let staging = root.join(format!("staging-{key}"));
    let _ = std::fs::remove_dir_all(&staging);
    let _ = std::fs::remove_dir_all(&ready);
    let target = staging.join("site");
    let home = staging.join("home");
    std::fs::create_dir_all(&target)
        .and_then(|_| std::fs::create_dir_all(&home))
        .map_err(|e| problem(format!("The package folder is not available. {e}"), vec![]))?;
    if let Some(uid) = uid {
        for dir in [&staging, &target, &home] {
            let _ = chown(dir, Some(uid), Some(uid));
        }
    }

    let mut args: Vec<String> = [
        "-m",
        "pip",
        "install",
        "--disable-pip-version-check",
        "--no-input",
        "--no-cache-dir",
        "--target",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    args.push(target.to_string_lossy().to_string());
    args.push("--".to_string());
    args.extend(packages.iter().cloned());
    let mut env = vec![
        (
            "PATH".to_string(),
            std::env::var("PATH").unwrap_or_default(),
        ),
        ("HOME".to_string(), home.to_string_lossy().to_string()),
        ("TMPDIR".to_string(), home.to_string_lossy().to_string()),
        ("LANG".to_string(), "C.UTF-8".to_string()),
    ];
    pass_through(
        &mut env,
        &[
            "PIP_INDEX_URL",
            "PIP_EXTRA_INDEX_URL",
            "PIP_TRUSTED_HOST",
            "PIP_NO_INDEX",
            "PIP_FIND_LINKS",
            "PIP_CERT",
            "HTTPS_PROXY",
            "HTTP_PROXY",
            "NO_PROXY",
            "SSL_CERT_FILE",
        ],
    );
    let limits = Limits {
        timeout: config.install_timeout,
        memory_mb: 4096,
        uid,
        max_log_bytes: config.max_log_bytes,
    };
    let finished = exec::run(&config.python, &args, &staging, &env, &limits)
        .map_err(|e| problem(format!("The package installer did not start. {e}"), vec![]))?;
    if finished.exit != Exit::Code(0) {
        let _ = std::fs::remove_dir_all(&staging);
        let reason = match finished.exit {
            Exit::TimedOut => format!(
                "The installation ran longer than {} seconds.",
                config.install_timeout.as_secs()
            ),
            _ => finished
                .logs
                .iter()
                .rev()
                .find(|log| log.stream == "stderr" && !log.text.trim().is_empty())
                .map(|log| log.text.trim().to_string())
                .unwrap_or_else(|| "The installer gave no reason.".to_string()),
        };
        return Err(problem(
            format!("The packages did not install. {reason}"),
            finished.logs,
        ));
    }
    if uid.is_some() {
        give_to_root(&target);
    }
    std::fs::rename(&target, &ready)
        .and_then(|_| std::fs::write(ready.join(".ready"), b""))
        .map_err(|e| problem(format!("The package folder is not available. {e}"), vec![]))?;
    let _ = std::fs::remove_dir_all(&staging);
    Ok(Some(ready))
}
