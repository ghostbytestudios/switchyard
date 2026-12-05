use serde_json::Value;

pub const MAX_LOG_LINES: usize = 200;
pub const MAX_LOG_CHARS: usize = 2000;
pub const MAX_TEXT_CHARS: usize = 200_000;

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

#[derive(Clone, Debug, PartialEq)]
pub enum CodeEvent {
    Log(CodeLog),
    Text(String),
    Usage {
        input_tokens: i64,
        output_tokens: i64,
    },
}

pub trait CodeRunner: Send + Sync {
    fn run(
        &self,
        request: &CodeRequest,
        on_event: &mut dyn FnMut(CodeEvent),
    ) -> Result<CodeResult, CodeFailure>;
}

#[derive(Default)]
pub struct CodeFeed {
    lines: usize,
    chars: usize,
}

impl CodeFeed {
    pub fn log(&mut self, log: CodeLog) -> Option<CodeLog> {
        self.lines += 1;
        if self.lines > MAX_LOG_LINES + 1 {
            return None;
        }
        if self.lines == MAX_LOG_LINES + 1 {
            return Some(CodeLog {
                stream: "stderr".into(),
                text: format!("Only the first {MAX_LOG_LINES} lines of the log are shown."),
            });
        }
        if log.text.chars().count() > MAX_LOG_CHARS {
            let text: String = log.text.chars().take(MAX_LOG_CHARS).collect();
            return Some(CodeLog {
                stream: log.stream,
                text: format!("{text}…"),
            });
        }
        Some(log)
    }

    pub fn text(&mut self, text: String) -> Option<String> {
        if self.chars >= MAX_TEXT_CHARS || text.is_empty() {
            return None;
        }
        let room = MAX_TEXT_CHARS - self.chars;
        let size = text.chars().count();
        self.chars += size.min(room);
        if size > room {
            return Some(text.chars().take(room).collect());
        }
        Some(text)
    }
}
