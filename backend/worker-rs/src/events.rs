use serde_json::Value;

use crate::redact::redact;

pub fn merge_tokens(events: Vec<Value>) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for event in events {
        let is_token = event.get("type").and_then(Value::as_str) == Some("node.token");
        if is_token {
            if let Some(prev) = out.last_mut() {
                let same_node = prev.get("type").and_then(Value::as_str) == Some("node.token")
                    && prev.get("nodeId") == event.get("nodeId");
                if same_node {
                    let prev_text = prev.get("text").and_then(Value::as_str).unwrap_or("");
                    let add = event.get("text").and_then(Value::as_str).unwrap_or("");
                    let merged = format!("{prev_text}{add}");
                    prev["text"] = Value::String(merged);
                    continue;
                }
            }
        }
        out.push(event);
    }
    out
}

pub fn redact_event(event: &Value, secrets: &[String]) -> Value {
    let text = redact(&event.to_string(), secrets);
    serde_json::from_str(&text).unwrap_or_else(|_| event.clone())
}
