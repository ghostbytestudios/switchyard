use anyhow::{anyhow, Result};

pub struct Config {
    pub database_url: String,
    pub private_key: Option<String>,
    pub port: u16,
    pub concurrency: usize,
    pub flush_ms: u64,
}

impl Config {
    pub fn from_env() -> Result<Config> {
        let database_url =
            std::env::var("DATABASE_URL").map_err(|_| anyhow!("DATABASE_URL is not set."))?;
        let private_key = std::env::var("KEYVAULT_PRIVATE_KEY")
            .ok()
            .filter(|s| !s.is_empty());
        let port = parse_env("PORT", 8787);
        let concurrency = parse_env("WORKER_CONCURRENCY", 4).max(1);
        let flush_ms = parse_env("WORKER_FLUSH_MS", 300).max(1);
        Ok(Config {
            database_url,
            private_key,
            port,
            concurrency,
            flush_ms,
        })
    }
}

fn parse_env<T: std::str::FromStr>(name: &str, fallback: T) -> T {
    std::env::var(name)
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(fallback)
}
