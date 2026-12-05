use std::path::PathBuf;
use std::time::Duration;

pub const MIN_TOKEN: usize = 16;

#[derive(Clone, Debug)]
pub struct Config {
    pub port: u16,
    pub token: String,
    pub slots: usize,
    pub work_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub uid_base: Option<u32>,
    pub python: String,
    pub node: String,
    pub npm: String,
    pub install_timeout: Duration,
    pub max_output_bytes: usize,
    pub max_log_bytes: usize,
}

fn parse_env<T: std::str::FromStr>(name: &str, fallback: T) -> T {
    std::env::var(name)
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(fallback)
}

fn text_env(name: &str, fallback: &str) -> String {
    std::env::var(name)
        .ok()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| fallback.to_string())
}

impl Config {
    pub fn from_env() -> Result<Config, String> {
        let token = text_env("CODE_RUNNER_TOKEN", "");
        if token.len() < MIN_TOKEN {
            eprintln!(
                "CODE_RUNNER_TOKEN is not set or is shorter than {MIN_TOKEN} characters. The code runner refuses all code until it has a token."
            );
        }
        let is_root = unsafe { libc::geteuid() } == 0;
        Ok(Config {
            port: parse_env("PORT", 8788),
            token,
            slots: parse_env("RUNNER_SLOTS", 4usize).clamp(1, 64),
            work_dir: PathBuf::from(text_env("RUNNER_WORK_DIR", "/work")),
            cache_dir: PathBuf::from(text_env("RUNNER_CACHE_DIR", "/cache")),
            uid_base: is_root.then(|| parse_env("RUNNER_UID_BASE", 20000u32)),
            python: text_env("RUNNER_PYTHON", "python3"),
            node: text_env("RUNNER_NODE", "node"),
            npm: text_env("RUNNER_NPM", "npm"),
            install_timeout: Duration::from_secs(parse_env("RUNNER_INSTALL_TIMEOUT", 300u64)),
            max_output_bytes: 1024 * 1024,
            max_log_bytes: 256 * 1024,
        })
    }
}
