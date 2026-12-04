use std::io::{BufRead, BufReader, Read};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use switchyard_engine::RetryableErr;

pub struct ByokOptions {
    pub base_url: Option<String>,
}

pub fn base_url_of(opts: &ByokOptions, fallback: &str) -> String {
    let raw = opts.base_url.as_deref().map(str::trim).unwrap_or("");
    let base = if raw.is_empty() { fallback } else { raw };
    base.trim_end_matches('/').to_string()
}

pub fn pick_model(model: &str, fallback: &str) -> String {
    let trimmed = model.trim();
    if trimmed.is_empty() || trimmed == "default" {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn model_of<'a>(requested: &'a str, fallback: &'a str) -> &'a str {
    let trimmed = requested.trim();
    if trimmed.is_empty() {
        fallback
    } else {
        trimmed
    }
}

pub fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .build()
}

fn retryable(status: u16) -> bool {
    status == 429 || status == 529 || status >= 500
}

pub fn send(
    req: ureq::Request,
    body: &[u8],
    provider: &str,
) -> Result<ureq::Response, RetryableErr> {
    match req.send_bytes(body) {
        Ok(res) => Ok(res),
        Err(ureq::Error::Status(status, res)) => {
            let detail = res.into_string().unwrap_or_default();
            let detail: String = detail.chars().take(500).collect();
            let message = if detail.is_empty() {
                format!("{provider} returned {status}")
            } else {
                format!("{provider} returned {status}: {detail}")
            };
            Err(RetryableErr {
                message,
                code: if status == 429 {
                    "rate_limited".into()
                } else {
                    "server_error".into()
                },
                retryable: retryable(status),
            })
        }
        Err(err) => Err(RetryableErr {
            message: format!("{provider} request failed: {err}"),
            code: "network".into(),
            retryable: true,
        }),
    }
}

pub struct SseReader {
    reader: BufReader<Box<dyn Read + Send + Sync + 'static>>,
    cancel: Arc<AtomicBool>,
}

impl SseReader {
    pub fn new(res: ureq::Response, cancel: Arc<AtomicBool>) -> SseReader {
        SseReader {
            reader: BufReader::new(res.into_reader()),
            cancel,
        }
    }

    pub fn next_data(&mut self) -> Option<String> {
        let mut line = String::new();
        loop {
            if self.cancel.load(Ordering::Relaxed) {
                return None;
            }
            line.clear();
            match self.reader.read_line(&mut line) {
                Ok(0) => return None,
                Ok(_) => {
                    let trimmed = line.trim_end_matches(['\r', '\n']);
                    if let Some(rest) = trimmed.strip_prefix("data:") {
                        let data = rest.trim();
                        if !data.is_empty() {
                            return Some(data.to_string());
                        }
                    }
                }
                Err(_) => return None,
            }
        }
    }
}
