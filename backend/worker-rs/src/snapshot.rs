use indexmap::IndexMap;
use serde_json::{json, Map, Value};
use switchyard_engine::executor::Tokens;
use switchyard_engine::{NodeRecord, RunSnapshot};

pub fn to_json(snap: &RunSnapshot) -> Value {
    let mut nodes = Map::new();
    for (id, rec) in &snap.nodes {
        nodes.insert(
            id.clone(),
            json!({
                "status": rec.status,
                "output": rec.output.clone().unwrap_or(Value::Null),
                "attempts": rec.attempts,
                "error": rec.error.clone(),
            }),
        );
    }
    let mut edges = Map::new();
    for (id, val) in &snap.edges {
        edges.insert(id.clone(), json!(val));
    }
    let mut revisions = Map::new();
    for (id, val) in &snap.revisions {
        revisions.insert(id.clone(), json!(val));
    }
    json!({
        "nodes": Value::Object(nodes),
        "edges": Value::Object(edges),
        "state": Value::Object(snap.state.clone()),
        "tokens": { "input": snap.tokens.input, "output": snap.tokens.output },
        "steps": snap.steps,
        "revisions": Value::Object(revisions),
    })
}

pub fn from_json(value: &Value) -> Option<RunSnapshot> {
    let obj = value.as_object()?;
    let mut nodes = IndexMap::new();
    if let Some(map) = obj.get("nodes").and_then(Value::as_object) {
        for (id, rec) in map {
            nodes.insert(
                id.clone(),
                NodeRecord {
                    status: rec
                        .get("status")
                        .and_then(Value::as_str)
                        .unwrap_or("pending")
                        .to_string(),
                    output: match rec.get("output") {
                        Some(Value::Null) | None => None,
                        Some(v) => Some(v.clone()),
                    },
                    attempts: rec.get("attempts").and_then(Value::as_i64).unwrap_or(0),
                    error: rec.get("error").and_then(Value::as_str).map(str::to_string),
                },
            );
        }
    }
    let mut edges = IndexMap::new();
    if let Some(map) = obj.get("edges").and_then(Value::as_object) {
        for (id, val) in map {
            if let Some(s) = val.as_str() {
                edges.insert(id.clone(), s.to_string());
            }
        }
    }
    let mut revisions = IndexMap::new();
    if let Some(map) = obj.get("revisions").and_then(Value::as_object) {
        for (id, val) in map {
            revisions.insert(id.clone(), val.as_i64().unwrap_or(0));
        }
    }
    let state = obj
        .get("state")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let tokens_obj = obj.get("tokens");
    let tokens = Tokens {
        input: tokens_obj
            .and_then(|t| t.get("input"))
            .and_then(Value::as_i64)
            .unwrap_or(0),
        output: tokens_obj
            .and_then(|t| t.get("output"))
            .and_then(Value::as_i64)
            .unwrap_or(0),
    };
    Some(RunSnapshot {
        nodes,
        edges,
        state,
        tokens,
        steps: obj.get("steps").and_then(Value::as_i64).unwrap_or(0),
        revisions,
    })
}
