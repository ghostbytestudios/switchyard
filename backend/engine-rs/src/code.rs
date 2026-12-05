use serde_json::Value;

pub const MAX_LOG_LINES: usize = 200;
pub const MAX_LOG_CHARS: usize = 2000;

#[derive(Clone, Debug, PartialEq)]
pub struct CodeSecret {
    pub name: String,
    pub kind: String,
    pub id: String,
}

#[derive(Clone, Debug)]
pub struct CodeRequest {
    pub node_id: String,
    pub language: String,
    pub code: String,
    pub packages: Vec<String>,
    pub secrets: Vec<CodeSecret>,
    pub context: Value,
    pub timeout_ms: i64,
    pub memory_mb: i64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CodeLog {
    pub stream: String,
    pub text: String,
}

#[derive(Clone, Debug, Default)]
pub struct CodeResult {
    pub output: Value,
    pub logs: Vec<CodeLog>,
}

#[derive(Clone, Debug, Default)]
pub struct CodeFailure {
    pub message: String,
    pub retryable: bool,
    pub logs: Vec<CodeLog>,
}

pub trait CodeRunner: Send + Sync {
    fn run(&self, request: &CodeRequest) -> Result<CodeResult, CodeFailure>;
}

pub fn trim_logs(logs: Vec<CodeLog>) -> Vec<CodeLog> {
    let total = logs.len();
    let mut kept: Vec<CodeLog> = logs
        .into_iter()
        .take(MAX_LOG_LINES)
        .map(|log| {
            if log.text.chars().count() > MAX_LOG_CHARS {
                let text: String = log.text.chars().take(MAX_LOG_CHARS).collect();
                CodeLog {
                    stream: log.stream,
                    text: format!("{text}…"),
                }
            } else {
                log
            }
        })
        .collect();
    if total > MAX_LOG_LINES {
        kept.push(CodeLog {
            stream: "stderr".into(),
            text: format!(
                "The log has {total} lines. Only the first {MAX_LOG_LINES} lines are shown."
            ),
        });
    }
    kept
}
