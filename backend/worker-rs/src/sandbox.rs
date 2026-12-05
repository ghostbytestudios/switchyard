use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use switchyard_engine::{CodeFailure, CodeLog, CodeRequest, CodeResult, CodeRunner};

const INSTALL_ALLOWANCE_MS: u64 = 330_000;

pub struct HttpRunner {
    url: String,
    token: String,
    agent: ureq::Agent,
    cancel: Arc<AtomicBool>,
}

fn text_env(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn logs_of(body: &Value) -> Vec<CodeLog> {
    body.get("logs")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|log| {
            Some(CodeLog {
                stream: log.get("stream")?.as_str()?.to_string(),
                text: log.get("text")?.as_str()?.to_string(),
            })
        })
        .collect()
}

fn failure(message: &str, retryable: bool) -> CodeFailure {
    CodeFailure {
        message: message.to_string(),
        retryable,
        logs: Vec::new(),
    }
}

impl HttpRunner {
    pub fn new(url: &str, token: &str, cancel: Arc<AtomicBool>) -> HttpRunner {
        HttpRunner {
            url: url.trim_end_matches('/').to_string(),
            token: token.to_string(),
            agent: ureq::AgentBuilder::new()
                .timeout_connect(Duration::from_secs(10))
                .redirects(0)
                .build(),
            cancel,
        }
    }

    pub fn from_env(cancel: Arc<AtomicBool>) -> Option<HttpRunner> {
        let url = text_env("CODE_RUNNER_URL")?;
        let token = text_env("CODE_RUNNER_TOKEN").unwrap_or_default();
        Some(HttpRunner::new(&url, &token, cancel))
    }
}

impl CodeRunner for HttpRunner {
    fn run(&self, request: &CodeRequest) -> Result<CodeResult, CodeFailure> {
        if self.cancel.load(Ordering::Relaxed) {
            return Err(failure("The run was cancelled.", false));
        }
        let body = json!({
            "language": request.language,
            "code": request.code,
            "packages": request.packages,
            "context": request.context,
            "timeoutMs": request.timeout_ms,
            "memoryMb": request.memory_mb,
            "env": {},
        });
        let wait = Duration::from_millis(request.timeout_ms.max(0) as u64 + INSTALL_ALLOWANCE_MS);
        let sent = self
            .agent
            .post(&format!("{}/run", self.url))
            .set("Authorization", &format!("Bearer {}", self.token))
            .set("Content-Type", "application/json")
            .timeout(wait)
            .send_string(&body.to_string());
        let response = match sent {
            Ok(response) => response,
            Err(ureq::Error::Status(429, _)) => {
                return Err(failure("The code runner is busy.", true));
            }
            Err(ureq::Error::Status(401, _)) => {
                return Err(failure(
                    "The code runner refused the token of the worker. Make sure that CODE_RUNNER_TOKEN is the same on the worker and on the code runner.",
                    false,
                ));
            }
            Err(ureq::Error::Status(status, response)) => {
                let reason = response
                    .into_string()
                    .ok()
                    .and_then(|text| serde_json::from_str::<Value>(&text).ok())
                    .and_then(|v| v.get("error").and_then(Value::as_str).map(str::to_string))
                    .unwrap_or_else(|| format!("It answered with the status {status}."));
                return Err(failure(
                    &format!("The code runner refused the request. {reason}"),
                    false,
                ));
            }
            Err(ureq::Error::Transport(_)) => {
                return Err(failure(
                    "The code runner did not answer. Make sure that it runs and that CODE_RUNNER_URL is correct.",
                    true,
                ));
            }
        };
        let answer: Value = response
            .into_string()
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .ok_or_else(|| failure("The code runner gave an answer that is not JSON.", true))?;
        let logs = logs_of(&answer);
        if answer.get("ok") == Some(&Value::Bool(true)) {
            return Ok(CodeResult {
                output: answer.get("output").cloned().unwrap_or(Value::Null),
                logs,
            });
        }
        Err(CodeFailure {
            message: answer
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("The code failed.")
                .to_string(),
            retryable: answer.get("retryable") == Some(&Value::Bool(true)),
            logs,
        })
    }
}
