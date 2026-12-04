use serde_json::Value;

fn type_of(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
        Value::Number(n) => {
            let whole = n.is_i64() || n.is_u64() || n.as_f64().is_some_and(|f| f.fract() == 0.0);
            if whole {
                "integer"
            } else {
                "number"
            }
        }
    }
}

fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(p, q)| same(p, q))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len()
                && x.iter()
                    .all(|(k, v)| y.get(k).is_some_and(|other| same(v, other)))
        }
        _ => a == b,
    }
}

fn check(value: &Value, schema: &Value, path: &str) -> Option<String> {
    let schema = schema.as_object()?;
    let actual = type_of(value);
    let wanted: Option<Vec<&str>> = match schema.get("type") {
        Some(Value::String(t)) => Some(vec![t.as_str()]),
        Some(Value::Array(list)) => Some(list.iter().filter_map(Value::as_str).collect()),
        _ => None,
    };
    if let Some(wanted) = wanted {
        let ok = wanted
            .iter()
            .any(|t| *t == actual || (*t == "number" && actual == "integer"));
        if !ok {
            return Some(format!("{path}: expected type {}", wanted.join(" or ")));
        }
    }
    if let Some(options) = schema.get("enum").and_then(Value::as_array) {
        if !options.iter().any(|option| same(option, value)) {
            return Some(format!("{path}: the value is not in the enum"));
        }
    }
    if let Some(number) = value.as_f64().filter(|_| value.is_number()) {
        if let Some(minimum) = schema.get("minimum").and_then(Value::as_f64) {
            if number < minimum {
                return Some(format!("{path}: the value is less than the minimum"));
            }
        }
        if let Some(maximum) = schema.get("maximum").and_then(Value::as_f64) {
            if number > maximum {
                return Some(format!("{path}: the value is greater than the maximum"));
            }
        }
    }
    if let Some(object) = value.as_object() {
        let properties = schema.get("properties").and_then(Value::as_object);
        if let Some(required) = schema.get("required").and_then(Value::as_array) {
            for key in required.iter().filter_map(Value::as_str) {
                if !object.contains_key(key) {
                    return Some(format!("{path}: the property \"{key}\" is missing"));
                }
            }
        }
        for (key, item) in object {
            match properties.and_then(|p| p.get(key)) {
                Some(sub) => {
                    if let Some(error) = check(item, sub, &format!("{path}.{key}")) {
                        return Some(error);
                    }
                }
                None => {
                    if schema.get("additionalProperties") == Some(&Value::Bool(false)) {
                        return Some(format!("{path}: the property \"{key}\" is not permitted"));
                    }
                }
            }
        }
    }
    if let (Some(items), Some(sub)) = (value.as_array(), schema.get("items")) {
        for (i, item) in items.iter().enumerate() {
            if let Some(error) = check(item, sub, &format!("{path}[{i}]")) {
                return Some(error);
            }
        }
    }
    None
}

pub fn check_schema(value: &Value, schema: &Value) -> Option<String> {
    check(value, schema, "$")
}

pub fn strip_code_fence(text: &str) -> &str {
    let body = text.trim();
    if !body.starts_with("```") {
        return body;
    }
    let body = match body.find('\n') {
        Some(at) => &body[at + 1..],
        None => "",
    };
    body.strip_suffix("```").unwrap_or(body).trim()
}

pub fn schema_instruction(schema: &Value) -> String {
    format!(
        "Reply with one JSON value only. Do not add other text. The JSON value must match this JSON Schema:\n{schema}"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn schema() -> Value {
        json!({
            "type": "object",
            "required": ["category", "score"],
            "additionalProperties": false,
            "properties": {
                "category": { "type": "string", "enum": ["billing", "technical"] },
                "score": { "type": "number", "minimum": 0, "maximum": 1 },
                "tags": { "type": "array", "items": { "type": "string" } },
                "count": { "type": ["integer", "null"] },
            },
        })
    }

    #[test]
    fn a_value_that_matches_has_no_error() {
        let value = json!({ "category": "billing", "score": 1, "tags": ["a"], "count": null });
        assert_eq!(check_schema(&value, &schema()), None);
    }

    #[test]
    fn the_first_problem_comes_back_with_its_path() {
        let cases = [
            (json!("x"), "$: expected type object"),
            (
                json!({ "category": "billing" }),
                "$: the property \"score\" is missing",
            ),
            (
                json!({ "category": "sales", "score": 0.5 }),
                "$.category: the value is not in the enum",
            ),
            (
                json!({ "category": "billing", "score": 2 }),
                "$.score: the value is greater than the maximum",
            ),
            (
                json!({ "category": "billing", "score": 0.5, "tags": ["a", 3] }),
                "$.tags[1]: expected type string",
            ),
            (
                json!({ "category": "billing", "score": 0.5, "count": 1.5 }),
                "$.count: expected type integer or null",
            ),
            (
                json!({ "category": "billing", "score": 0.5, "extra": true }),
                "$: the property \"extra\" is not permitted",
            ),
        ];
        for (value, expected) in cases {
            assert_eq!(check_schema(&value, &schema()).as_deref(), Some(expected));
        }
    }

    #[test]
    fn a_code_fence_around_the_json_goes_away() {
        assert_eq!(strip_code_fence("```json\n{\"a\":1}\n```"), "{\"a\":1}");
        assert_eq!(strip_code_fence("  {\"a\":1} "), "{\"a\":1}");
    }
}
