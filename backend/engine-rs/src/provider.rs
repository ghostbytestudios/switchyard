use serde_json::{json, Map, Value};

use crate::rng::{between, mulberry32};
use crate::schema::ChaosSettings;

#[derive(Clone, Debug)]
pub struct ToolSpec {
    pub name: String,
    pub description: String,
    pub parameters: Option<Value>,
}

#[derive(Clone, Debug)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub args: Value,
}

#[derive(Clone, Debug)]
pub enum ChatMessage {
    User {
        content: String,
    },
    Assistant {
        content: String,
        tool_calls: Vec<ToolCall>,
    },
    Tool {
        content: String,
        tool_call_id: String,
    },
}

impl ChatMessage {
    fn content(&self) -> &str {
        match self {
            ChatMessage::User { content }
            | ChatMessage::Assistant { content, .. }
            | ChatMessage::Tool { content, .. } => content,
        }
    }
}

pub struct GenerateRequest<'a> {
    pub persona: &'a str,
    pub system: String,
    pub messages: &'a [ChatMessage],
    pub tools: &'a [ToolSpec],
    pub model: &'a str,
    pub temperature: Option<f64>,
    pub max_output_tokens: Option<i64>,
    pub output_schema: Option<&'a Value>,
    pub seed: u32,
}

#[derive(Clone, Debug)]
pub enum StreamEvent {
    Text(String),
    ToolCall(ToolCall),
    Usage {
        input_tokens: i64,
        output_tokens: i64,
    },
    Done,
}

#[derive(Clone, Debug)]
pub struct RetryableErr {
    pub message: String,
    pub code: String,
    pub retryable: bool,
}

pub trait Provider: Send + Sync {
    fn generate(
        &self,
        req: &GenerateRequest,
        chaos: &ChaosSettings,
    ) -> Result<Vec<StreamEvent>, RetryableErr>;
}

pub type ProviderMap = std::collections::HashMap<String, Box<dyn Provider>>;

pub struct Simulated;

impl Provider for Simulated {
    fn generate(
        &self,
        req: &GenerateRequest,
        chaos: &ChaosSettings,
    ) -> Result<Vec<StreamEvent>, RetryableErr> {
        generate(req, chaos)
    }
}

fn is_ws(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r' | '\u{0b}' | '\u{0c}')
}

pub(crate) fn approx_tokens(s: &str) -> i64 {
    let n = s.chars().count() as i64;
    ((n + 3) / 4).max(1)
}

fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

fn last_user_text(req: &GenerateRequest) -> String {
    for m in req.messages.iter().rev() {
        if let ChatMessage::User { content } = m {
            return content.clone();
        }
    }
    String::new()
}

fn tool_results(req: &GenerateRequest) -> Vec<Value> {
    let mut out = Vec::new();
    for m in req.messages {
        if let ChatMessage::Tool { content, .. } = m {
            match serde_json::from_str::<Value>(content) {
                Ok(v) => out.push(v),
                Err(_) => out.push(Value::String(content.clone())),
            }
        }
    }
    out
}

fn classify(text: &str) -> Value {
    let t = text.to_lowercase();
    let has = |ws: &[&str]| ws.iter().any(|w| t.contains(w));
    let category = if has(&[
        "charge", "refund", "invoice", "payment", "billing", "billed",
    ]) {
        "billing"
    } else if has(&[
        "error", "bug", "crash", "login", "api", "502", "broken", "outage",
    ]) {
        "technical"
    } else {
        "general"
    };
    let urgency = if has(&["urgent", "asap", "immediately", "down", "outage"]) {
        "high"
    } else {
        "normal"
    };
    let summary = sentence_summary(text);
    let mut m = Map::new();
    m.insert("category".into(), json!(category));
    m.insert("urgency".into(), json!(urgency));
    m.insert("summary".into(), json!(summary));
    Value::Object(m)
}

fn sentence_summary(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut cut = chars.len();
    let mut prev: Option<char> = None;
    for (i, &c) in chars.iter().enumerate() {
        if is_ws(c) && matches!(prev, Some('.') | Some('!') | Some('?')) {
            cut = i;
            break;
        }
        prev = Some(c);
    }
    let first: String = chars[..cut].iter().collect();
    let sliced: String = first.chars().take(140).collect();
    sliced.trim().to_string()
}

fn find_customer(results: &[Value]) -> Value {
    for r in results {
        if let Value::Object(map) = r {
            if map.contains_key("name") {
                return r.clone();
            }
        }
    }
    Value::Object(Map::new())
}

fn embedded_json(s: &str) -> Option<Value> {
    let start = s.find('{')?;
    let end = s.rfind('}')?;
    if end <= start {
        return None;
    }
    serde_json::from_str(&s[start..=end]).ok()
}

fn email_match(prompt: &str) -> Option<String> {
    let b: Vec<char> = prompt.chars().collect();
    let local_ok = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '+' | '-');
    let dom1_ok = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
    let dom2_ok = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '.';
    for (i, &c) in b.iter().enumerate() {
        if c != '@' {
            continue;
        }
        let mut ls = i;
        while ls > 0 && local_ok(b[ls - 1]) {
            ls -= 1;
        }
        if ls == i {
            continue;
        }
        let mut j = i + 1;
        let d1 = j;
        while j < b.len() && dom1_ok(b[j]) {
            j += 1;
        }
        if j == d1 || j >= b.len() || b[j] != '.' {
            continue;
        }
        j += 1;
        let d2 = j;
        while j < b.len() && dom2_ok(b[j]) {
            j += 1;
        }
        if j == d2 {
            continue;
        }
        return Some(b[ls..j].iter().collect());
    }
    None
}

fn args_for(tool: &str, prompt: &str) -> Value {
    match tool {
        "crm.lookup_customer" => {
            let email = email_match(prompt).unwrap_or_else(|| "dana@example.com".to_string());
            json!({ "email": email })
        }
        "kb.search" => {
            let query = prompt
                .split_whitespace()
                .take(8)
                .collect::<Vec<_>>()
                .join(" ");
            json!({ "query": query })
        }
        _ => json!({}),
    }
}

fn compose(persona: &str, req: &GenerateRequest, rng: &mut dyn FnMut() -> f64) -> String {
    let prompt = last_user_text(req);
    let results = tool_results(req);
    match persona {
        "triage" => serde_json::to_string(&classify(&prompt)).unwrap(),
        "researcher" => {
            let mut found: Vec<Value> = Vec::new();
            for r in &results {
                if let Value::Object(map) = r {
                    if let Some(Value::Array(arr)) = map.get("results") {
                        found.extend(arr.iter().cloned());
                    }
                }
            }
            if found.is_empty() {
                return "No matching help articles. This likely needs an engineer to look at it."
                    .to_string();
            }
            let titles: Vec<String> = found
                .iter()
                .map(|a| {
                    a.get("title")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string()
                })
                .collect();
            let plural = if found.len() > 1 { "s" } else { "" };
            format!(
                "Found {} related article{}: {}.",
                found.len(),
                plural,
                titles.join("; ")
            )
        }
        "writer" => {
            let source = if results.is_empty() {
                match embedded_json(&prompt) {
                    Some(v) => vec![v],
                    None => vec![Value::Null],
                }
            } else {
                results.clone()
            };
            let customer = find_customer(&source);
            let first = customer
                .get("name")
                .and_then(Value::as_str)
                .and_then(|n| n.split(' ').next())
                .unwrap_or("there")
                .to_string();
            let category = classify(&prompt)
                .get("category")
                .and_then(Value::as_str)
                .unwrap_or("general")
                .to_string();
            let invoice = customer
                .get("invoices")
                .and_then(Value::as_array)
                .and_then(|arr| {
                    arr.iter().find(|i| {
                        i.get("status")
                            .and_then(Value::as_str)
                            .map(|s| s.contains("twice"))
                            .unwrap_or(false)
                    })
                });
            let openers = [
                format!("Hi {first}, thanks for getting in touch."),
                format!("Hi {first}, thanks for flagging this."),
            ];
            let billing_body = if let Some(inv) = invoice {
                let id = inv.get("id").and_then(Value::as_str).unwrap_or("");
                format!("I can see invoice {id} was paid twice, and I've opened a refund for the duplicate payment. It should reach your account within 5 business days.")
            } else {
                "I've checked your billing history and I'm looking into the charge you mentioned. I'll confirm the outcome by email today.".to_string()
            };
            let body = match category.as_str() {
                "billing" => billing_body,
                "technical" => "I've shared the details with our engineers and linked the most relevant help article below. I'll update you as soon as we have a fix.".to_string(),
                _ => "I've passed your note to the right team, and someone will follow up within one business day.".to_string(),
            };
            let idx = (rng() * openers.len() as f64).floor() as usize;
            let opener = openers.get(idx).unwrap_or(&openers[0]);
            format!("{opener} {body}")
        }
        "reviewer" => {
            let score = js_round_to((0.6 + rng() * 0.35) * 100.0) / 100.0;
            let mut m = Map::new();
            m.insert("score".into(), super::executor::js_number(score));
            m.insert(
                "notes".into(),
                json!("Clear and polite. Check the refund timeline."),
            );
            serde_json::to_string(&Value::Object(m)).unwrap()
        }
        _ => {
            let p: String = prompt.chars().take(200).collect();
            format!("Noted: {p}")
        }
    }
}

fn js_round_to(x: f64) -> f64 {
    js_round(x)
}

fn chunk_split(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        while i < chars.len() && is_ws(chars[i]) {
            i += 1;
        }
        if i >= chars.len() {
            break;
        }
        let start = i;
        while i < chars.len() && !is_ws(chars[i]) {
            i += 1;
        }
        while i < chars.len() && is_ws(chars[i]) {
            i += 1;
        }
        out.push(chars[start..i].iter().collect());
    }
    if out.is_empty() {
        out.push(text.to_string());
    }
    out
}

pub fn generate(
    req: &GenerateRequest,
    chaos: &ChaosSettings,
) -> Result<Vec<StreamEvent>, RetryableErr> {
    let mut rng = mulberry32(req.seed);
    let min_latency = chaos.latency_ms.0 as f64;
    let max_latency = chaos.latency_ms.1 as f64;

    let _ = between(&mut rng, min_latency, max_latency);

    if rng() < chaos.failure_rate {
        return Err(if rng() < 0.7 {
            RetryableErr {
                message: "Simulated rate limit (429)".into(),
                code: "rate_limited".into(),
                retryable: true,
            }
        } else {
            RetryableErr {
                message: "Simulated provider error (503)".into(),
                code: "unavailable".into(),
                retryable: true,
            }
        });
    }

    let prompt = last_user_text(req);
    let mut input_tokens = approx_tokens(&req.system);
    for m in req.messages {
        input_tokens += approx_tokens(m.content());
    }

    let already_called = req
        .messages
        .iter()
        .any(|m| matches!(m, ChatMessage::Tool { .. }));
    if !req.tools.is_empty() && !already_called {
        let mut evs = Vec::new();
        for (i, tool) in req.tools.iter().enumerate() {
            evs.push(StreamEvent::ToolCall(ToolCall {
                id: format!("call_{i}"),
                name: tool.name.clone(),
                args: args_for(&tool.name, &prompt),
            }));
        }
        evs.push(StreamEvent::Usage {
            input_tokens,
            output_tokens: 12 * req.tools.len() as i64,
        });
        evs.push(StreamEvent::Done);
        return Ok(evs);
    }

    let mut text = compose(req.persona, req, &mut rng);
    if text.starts_with('{') && rng() < chaos.malformed_rate {
        let half = text.chars().count() / 2;
        text = text.chars().take(half).collect();
    }

    let _per_chunk = js_round(between(&mut rng, min_latency, max_latency) / 20.0);

    let mut evs = Vec::new();
    for chunk in chunk_split(&text) {
        evs.push(StreamEvent::Text(chunk));
    }
    evs.push(StreamEvent::Usage {
        input_tokens,
        output_tokens: approx_tokens(&text),
    });
    evs.push(StreamEvent::Done);
    Ok(evs)
}
