use serde_json::{json, Map, Value};

use crate::provider::ToolSpec;

pub struct ToolError(pub String);

fn customers() -> Vec<Value> {
    vec![
        json!({ "email": "dana@example.com", "name": "Dana Reyes", "plan": "Team", "invoices": [{ "id": "INV-2291", "amount": 240, "status": "paid twice" }] }),
        json!({ "email": "sam@example.com", "name": "Sam Okafor", "plan": "Starter", "invoices": [{ "id": "INV-2307", "amount": 29, "status": "paid" }] }),
        json!({ "email": "lee@example.com", "name": "Lee Park", "plan": "Enterprise", "invoices": [] }),
    ]
}

fn articles() -> Vec<Value> {
    vec![
        json!({ "id": "kb-101", "title": "Resetting two-factor authentication", "tags": ["login", "2fa", "account"] }),
        json!({ "id": "kb-114", "title": "Fixing webhook signature errors", "tags": ["api", "webhook", "error"] }),
        json!({ "id": "kb-120", "title": "Why the dashboard shows a 502", "tags": ["error", "outage", "502"] }),
        json!({ "id": "kb-131", "title": "Exporting data to CSV", "tags": ["export", "csv", "data"] }),
    ]
}

fn deploys() -> Vec<Value> {
    vec![
        json!({ "id": "dep-881", "service": "api", "at": "2026-11-28T14:02:00Z", "author": "ci", "change": "Bump connection pool to 50" }),
        json!({ "id": "dep-882", "service": "web", "at": "2026-11-28T15:40:00Z", "author": "ci", "change": "New billing page" }),
    ]
}

fn words(v: &Value) -> Vec<String> {
    let s = match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    };
    s.to_lowercase()
        .split(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit()))
        .filter(|w| !w.is_empty())
        .map(str::to_string)
        .collect()
}

pub fn tool_specs(names: &[String]) -> Vec<ToolSpec> {
    names
        .iter()
        .filter_map(|n| {
            tool_description(n).map(|d| ToolSpec {
                name: n.clone(),
                description: d.into(),
            })
        })
        .collect()
}

fn tool_description(name: &str) -> Option<&'static str> {
    match name {
        "crm.lookup_customer" => {
            Some("Find a customer by email and return their plan and recent invoices.")
        }
        "kb.search" => Some("Search help-center articles by keywords."),
        "deploys.recent" => {
            Some("List deploys from the last 24 hours, optionally for one service.")
        }
        _ => None,
    }
}

pub fn run_tool(name: &str, args: &Value) -> Result<Value, ToolError> {
    match name {
        "crm.lookup_customer" => {
            let email = args
                .get("email")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_lowercase();
            let found = customers()
                .into_iter()
                .find(|c| c.get("email").and_then(Value::as_str) == Some(email.as_str()));
            Ok(found.unwrap_or_else(|| json!({ "found": false, "email": email })))
        }
        "kb.search" => {
            let q: std::collections::HashSet<String> =
                words(args.get("query").unwrap_or(&Value::Null))
                    .into_iter()
                    .collect();
            let hits: Vec<Value> = articles()
                .into_iter()
                .filter(|a| {
                    let tag_hit = a
                        .get("tags")
                        .and_then(Value::as_array)
                        .map(|tags| tags.iter().filter_map(Value::as_str).any(|t| q.contains(t)))
                        .unwrap_or(false);
                    let title_hit = words(a.get("title").unwrap_or(&Value::Null))
                        .iter()
                        .any(|w| q.contains(w));
                    tag_hit || title_hit
                })
                .take(3)
                .collect();
            let mut m = Map::new();
            m.insert(
                "query".into(),
                args.get("query").cloned().unwrap_or(Value::Null),
            );
            m.insert("results".into(), Value::Array(hits));
            Ok(Value::Object(m))
        }
        "deploys.recent" => {
            let service = args.get("service").and_then(Value::as_str);
            let filtered: Vec<Value> = deploys()
                .into_iter()
                .filter(|d| match service {
                    Some(s) => d.get("service").and_then(Value::as_str) == Some(s),
                    None => true,
                })
                .collect();
            Ok(json!({ "deploys": filtered }))
        }
        other => Err(ToolError(format!("Unknown tool \"{other}\"."))),
    }
}
