use indexmap::IndexMap;
use serde_json::{json, Map, Value};
use switchyard_engine::executor::Tokens;
use switchyard_engine::{LoopState, NodeRecord, RunSnapshot};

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
    let mut loops = Map::new();
    for (id, state) in &snap.loops {
        loops.insert(
            id.clone(),
            json!({
                "index": state.index,
                "items": state.items,
                "results": state.results,
                "finished": state.finished,
                "stopped": state.stopped,
            }),
        );
    }
    json!({
        "loops": Value::Object(loops),
        "extraSteps": snap.extra_steps,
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
    let mut loops = IndexMap::new();
    if let Some(map) = obj.get("loops").and_then(Value::as_object) {
        for (id, state) in map {
            let list = |key: &str| {
                state
                    .get(key)
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default()
            };
            loops.insert(
                id.clone(),
                LoopState {
                    index: state.get("index").and_then(Value::as_i64).unwrap_or(0),
                    items: list("items"),
                    results: list("results"),
                    finished: state
                        .get("finished")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                    stopped: state
                        .get("stopped")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                },
            );
        }
    }
    Some(RunSnapshot {
        loops,
        extra_steps: obj.get("extraSteps").and_then(Value::as_i64).unwrap_or(0),
        nodes,
        edges,
        state,
        tokens,
        steps: obj.get("steps").and_then(Value::as_i64).unwrap_or(0),
        revisions,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_snapshot_keeps_the_state_of_a_loop() {
        let value = json!({
            "nodes": { "each": { "status": "done", "output": { "index": 1 }, "attempts": 1, "error": null } },
            "edges": { "e1": "taken" },
            "state": {},
            "tokens": { "input": 3, "output": 4 },
            "steps": 9,
            "revisions": {},
            "loops": { "each": { "index": 1, "items": ["a", "b", "c"], "results": ["A"], "finished": false, "stopped": null } },
            "extraSteps": 6,
        });
        let snap = from_json(&value).unwrap();
        assert_eq!(snap.loops["each"].index, 1);
        assert_eq!(snap.loops["each"].items.len(), 3);
        assert_eq!(snap.extra_steps, 6);
        let again = to_json(&snap);
        assert_eq!(again["loops"], value["loops"]);
        assert_eq!(again["extraSteps"], json!(6));
    }

    #[test]
    fn an_old_snapshot_has_no_loops() {
        let snap = from_json(&json!({ "nodes": {}, "edges": {}, "state": {} })).unwrap();
        assert!(snap.loops.is_empty());
        assert_eq!(snap.extra_steps, 0);
    }
}
