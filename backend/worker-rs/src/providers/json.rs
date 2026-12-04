use serde_json::{Map, Value};

pub fn parse_args(json: &str) -> Value {
    let trimmed = json.trim();
    if trimmed.is_empty() {
        return Value::Object(Map::new());
    }
    match serde_json::from_str::<Value>(trimmed) {
        Ok(v) if v.is_object() => v,
        _ => Value::Object(Map::new()),
    }
}
