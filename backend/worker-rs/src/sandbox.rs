use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{anyhow, Result};
use serde_json::{json, Map, Value};
use switchyard_engine::schema::WorkflowNode;
use switchyard_engine::{
    CodeEvent, CodeFailure, CodeLog, CodeRequest, CodeResult, CodeRunner, CodeSecret, WorkflowGraph,
};
use switchyard_keyvault::{load_private_key, open, SealedSecret};

use crate::db::{begin_tenant, Db};

const INSTALL_ALLOWANCE_MS: u64 = 330_000;
const MAX_STREAM: u64 = 16 * 1024 * 1024;

#[derive(Clone, Debug, Default)]
pub struct SecretValue {
    pub value: String,
    pub base_url: Option<String>,
    pub model: Option<String>,
}

pub type CodeSecrets = HashMap<(String, String), SecretValue>;

pub struct HttpRunner {
    url: String,
    token: String,
    agent: ureq::Agent,
    secrets: CodeSecrets,
    cancel: Arc<AtomicBool>,
}

fn wanted_secrets(graph: &WorkflowGraph) -> HashSet<(String, String)> {
    graph
        .nodes
        .iter()
        .filter_map(|node| match node {
            WorkflowNode::Code { config, .. } => Some(config.secrets.iter()),
            _ => None,
        })
        .flatten()
        .map(|secret| (secret.kind.to_string(), secret.id.to_string()))
        .collect()
}

pub async fn load_secrets(
    db: &Db,
    private_key: Option<&str>,
    tenant_id: &str,
    graph: &WorkflowGraph,
) -> Result<(CodeSecrets, Vec<String>)> {
    let wanted = wanted_secrets(graph);
    let mut values = CodeSecrets::new();
    let mut plain = Vec::new();
    if wanted.is_empty() {
        return Ok((values, plain));
    }
    let private_key =
        private_key.ok_or_else(|| anyhow!("KEYVAULT_PRIVATE_KEY is not set on the worker."))?;
    let key = load_private_key(private_key)
        .map_err(|e| anyhow!("the worker private key does not load: {e}"))?;

    let mut client = db.client().await?;
    let tx = begin_tenant(&mut client, tenant_id).await?;
    let connections = tx
        .query("select id::text, sealed from connections", &[])
        .await?;
    let models = tx
        .query(
            "select id::text, model, base_url, sealed from provider_keys",
            &[],
        )
        .await?;
    tx.rollback().await.ok();

    for (kind, rows) in [("connection", &connections), ("model", &models)] {
        for row in rows {
            let id: String = row.get("id");
            let place = (kind.to_string(), id);
            if !wanted.contains(&place) {
                continue;
            }
            let sealed: SealedSecret = serde_json::from_value(row.get("sealed"))
                .map_err(|e| anyhow!("a stored secret is not in the sealed format: {e}"))?;
            let value = open(&sealed, &key, tenant_id)
                .map_err(|e| anyhow!("a stored secret did not open: {e}"))?;
            plain.push(value.clone());
            let (model, base_url) = if kind == "model" {
                (row.get("model"), row.get("base_url"))
            } else {
                (None, None)
            };
            values.insert(
                place,
                SecretValue {
                    value,
                    base_url,
                    model,
                },
            );
        }
    }
    Ok((values, plain))
}

fn environment(secrets: &CodeSecrets, wanted: &[CodeSecret]) -> Result<Map<String, Value>, String> {
    let mut env = Map::new();
    for secret in wanted {
        let found = secrets
            .get(&(secret.kind.clone(), secret.id.clone()))
            .ok_or_else(|| {
                format!(
                    "The secret {} is not available. Select its {} again in the node.",
                    secret.name,
                    if secret.kind == "model" {
                        "model key"
                    } else {
                        "connection"
                    }
                )
            })?;
        env.insert(secret.name.clone(), json!(found.value));
        for (suffix, extra) in [("_BASE_URL", &found.base_url), ("_MODEL", &found.model)] {
            if let Some(extra) = extra.as_deref().filter(|text| !text.is_empty()) {
                env.insert(format!("{}{suffix}", secret.name), json!(extra));
            }
        }
    }
    Ok(env)
}

fn text_env(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn failure(message: &str, retryable: bool) -> CodeFailure {
    CodeFailure {
        message: message.to_string(),
        retryable,
        logs: Vec::new(),
    }
}

impl HttpRunner {
    pub fn new(
        url: &str,
        token: &str,
        secrets: CodeSecrets,
        cancel: Arc<AtomicBool>,
    ) -> HttpRunner {
        HttpRunner {
            url: url.trim_end_matches('/').to_string(),
            token: token.to_string(),
            agent: ureq::AgentBuilder::new()
                .timeout_connect(Duration::from_secs(10))
                .redirects(0)
                .build(),
            secrets,
            cancel,
        }
    }

    pub fn from_env(secrets: CodeSecrets, cancel: Arc<AtomicBool>) -> Option<HttpRunner> {
        let url = text_env("CODE_RUNNER_URL")?;
        let token = text_env("CODE_RUNNER_TOKEN").unwrap_or_default();
        Some(HttpRunner::new(&url, &token, secrets, cancel))
    }
}

impl CodeRunner for HttpRunner {
    fn run(
        &self,
        request: &CodeRequest,
        on_event: &mut dyn FnMut(CodeEvent),
    ) -> Result<CodeResult, CodeFailure> {
        if self.cancel.load(Ordering::Relaxed) {
            return Err(failure("The run was cancelled.", false));
        }
        let env = environment(&self.secrets, &request.secrets)
            .map_err(|message| failure(&message, false))?;
        let body = json!({
            "language": request.language,
            "code": request.code,
            "packages": request.packages,
            "context": request.context,
            "timeoutMs": request.timeout_ms,
            "memoryMb": request.memory_mb,
            "env": env,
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
        let mut lines = BufReader::new(response.into_reader().take(MAX_STREAM)).lines();
        loop {
            let line = match lines.next() {
                Some(Ok(line)) => line,
                _ => {
                    return Err(failure(
                        "The code runner stopped before it gave a result.",
                        true,
                    ))
                }
            };
            if self.cancel.load(Ordering::Relaxed) {
                return Err(failure("The run was cancelled.", false));
            }
            let Ok(event) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let text = |name: &str| {
                event
                    .get(name)
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string()
            };
            let count = |name: &str| event.get(name).and_then(Value::as_i64).unwrap_or(0);
            match event.get("type").and_then(Value::as_str) {
                Some("log") => on_event(CodeEvent::Log(CodeLog {
                    stream: text("stream"),
                    text: text("text"),
                })),
                Some("text") => on_event(CodeEvent::Text(text("text"))),
                Some("usage") => on_event(CodeEvent::Usage {
                    input_tokens: count("inputTokens"),
                    output_tokens: count("outputTokens"),
                }),
                Some("result") => {
                    if event.get("ok") == Some(&Value::Bool(true)) {
                        return Ok(CodeResult {
                            output: event.get("output").cloned().unwrap_or(Value::Null),
                            logs: Vec::new(),
                        });
                    }
                    return Err(CodeFailure {
                        message: event
                            .get("error")
                            .and_then(Value::as_str)
                            .unwrap_or("The code failed.")
                            .to_string(),
                        retryable: event.get("retryable") == Some(&Value::Bool(true)),
                        logs: Vec::new(),
                    });
                }
                _ => {}
            }
        }
    }
}
