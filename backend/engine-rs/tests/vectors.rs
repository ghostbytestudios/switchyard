use std::collections::BTreeMap;

use indexmap::IndexMap;
use serde_json::{json, Map, Value};
use switchyard_engine::executor::{
    execute_run_with, ApprovalDecision, ExecuteOptions, Hooks, Limits, NodeRecord, RunResult,
    RunSnapshot,
};
use switchyard_engine::schema::{ChaosSettings, WorkflowGraph};
use switchyard_engine::{ToolFailure, ToolHost, ToolSpec, HTTP_TOOL};

struct HttpStub;

impl ToolHost for HttpStub {
    fn spec(&self, name: &str) -> Option<ToolSpec> {
        match name {
            HTTP_TOOL => Some(ToolSpec {
                name: name.to_string(),
                description: "A stub for the HTTP request host tool.".into(),
                parameters: None,
            }),
            "tickets.create" => Some(ToolSpec {
                name: name.to_string(),
                description: "Create a ticket.".into(),
                parameters: Some(
                    json!({ "type": "object", "properties": { "title": { "type": "string" } } }),
                ),
            }),
            _ => None,
        }
    }

    fn run(&self, name: &str, args: &Value) -> Option<Result<Value, ToolFailure>> {
        if name == "tickets.create" {
            return Some(Ok(
                json!({ "status": 201, "body": { "id": "T-1", "args": args } }),
            ));
        }
        if name != HTTP_TOOL {
            return None;
        }
        let url = args.get("url").and_then(Value::as_str).unwrap_or("");
        if url.contains("/missing") {
            return Some(Err(ToolFailure {
                message: "HTTP 404 from api.example.com".into(),
                retryable: false,
            }));
        }
        if url.contains("/busy") {
            return Some(Err(ToolFailure {
                message: "HTTP 503 from api.example.com".into(),
                retryable: true,
            }));
        }
        Some(Ok(json!({
            "status": 200,
            "headers": { "content-type": "application/json" },
            "body": { "echo": args },
        })))
    }
}

fn node_id(e: &Value) -> Option<String> {
    e.get("nodeId").and_then(Value::as_str).map(str::to_string)
}

fn partition(events: &[Value]) -> (BTreeMap<String, Vec<Value>>, Vec<Value>) {
    let mut per_node: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    let mut non_node: Vec<Value> = Vec::new();
    for e in events {
        match node_id(e) {
            Some(id) => per_node.entry(id).or_default().push(e.clone()),
            None => non_node.push(e.clone()),
        }
    }
    (per_node, non_node)
}

fn normalize(events: &[Value], parallel: bool) -> Vec<Value> {
    if !parallel {
        return events.to_vec();
    }
    events
        .iter()
        .map(|e| {
            let mut e = e.clone();
            if e.get("type").and_then(Value::as_str) == Some("node.completed") {
                if let Value::Object(map) = &mut e {
                    map.remove("tokens");
                }
            }
            e
        })
        .collect()
}

fn compare_events(name: &str, got: &[Value], expected: &[Value], parallel: bool) {
    let got = normalize(got, parallel);
    let expected = normalize(expected, parallel);
    let (g_nodes, g_non) = partition(&got);
    let (e_nodes, e_non) = partition(&expected);
    assert_eq!(g_non, e_non, "[{name}] non-node event stream differs");
    let g_keys: Vec<&String> = g_nodes.keys().collect();
    let e_keys: Vec<&String> = e_nodes.keys().collect();
    assert_eq!(g_keys, e_keys, "[{name}] node set differs");
    for (id, e_events) in &e_nodes {
        assert_eq!(
            g_nodes.get(id),
            Some(e_events),
            "[{name}] event subsequence for node '{id}' differs"
        );
    }
}

fn record_to_value(rec: &NodeRecord) -> Value {
    let mut m = Map::new();
    m.insert("status".into(), json!(rec.status));
    if let Some(o) = &rec.output {
        m.insert("output".into(), o.clone());
    }
    m.insert("attempts".into(), json!(rec.attempts));
    if let Some(e) = &rec.error {
        m.insert("error".into(), json!(e));
    }
    Value::Object(m)
}

fn snapshot_to_value(snap: &RunSnapshot) -> Value {
    let mut nodes = Map::new();
    for (id, rec) in &snap.nodes {
        nodes.insert(id.clone(), record_to_value(rec));
    }
    let mut edges = Map::new();
    for (id, v) in &snap.edges {
        edges.insert(id.clone(), json!(v));
    }
    let mut revisions = Map::new();
    for (id, v) in &snap.revisions {
        revisions.insert(id.clone(), json!(v));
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

fn approvals_from(value: &Value) -> IndexMap<String, ApprovalDecision> {
    let mut out = IndexMap::new();
    if let Value::Object(map) = value {
        for (id, d) in map {
            out.insert(
                id.clone(),
                ApprovalDecision {
                    decision: d["decision"].as_str().unwrap().to_string(),
                    comment: d.get("comment").and_then(Value::as_str).map(str::to_string),
                    by: d.get("by").and_then(Value::as_str).map(str::to_string),
                    iteration: d.get("iteration").and_then(Value::as_i64),
                },
            );
        }
    }
    out
}

fn limits_from(value: &Value) -> Limits {
    let mut limits = Limits::default();
    if let Some(ms) = value.get("maxSteps").and_then(Value::as_i64) {
        limits.max_steps = ms;
    }
    if let Some(mt) = value.get("maxTokens").and_then(Value::as_i64) {
        limits.max_tokens = mt;
    }
    limits
}

#[test]
fn cross_language_vectors() {
    let data = include_str!("vectors/engine.json");
    let doc: Value = serde_json::from_str(data).unwrap();
    let scenarios = doc["scenarios"].as_array().unwrap();
    assert!(!scenarios.is_empty());

    for sc in scenarios {
        let name = sc["name"].as_str().unwrap();
        let graph: WorkflowGraph = serde_json::from_value(sc["graph"].clone())
            .unwrap_or_else(|e| panic!("[{name}] graph parse failed: {e}"));
        let input = sc["input"].clone();
        let seed = sc["seed"].as_i64().unwrap();
        let chaos: ChaosSettings = serde_json::from_value(sc["chaos"].clone()).unwrap();

        let parallel = sc["parallel"].as_bool().unwrap_or(false);
        let mut snapshot: Option<RunSnapshot> = None;
        for (i, step) in sc["steps"].as_array().unwrap().iter().enumerate() {
            let limits = limits_from(&sc["limits"]);
            let approvals = approvals_from(&step["approvals"]);
            let result: RunResult = execute_run_with(
                ExecuteOptions {
                    graph: &graph,
                    input: input.clone(),
                    vars: json!({}),
                    snapshot: snapshot.clone(),
                    approvals,
                    seed,
                    chaos: chaos.clone(),
                    limits,
                },
                Hooks {
                    tools: Some(Box::new(HttpStub)),
                    ..Hooks::default()
                },
            )
            .unwrap_or_else(|e| panic!("[{name}] step {i} graph error: {e}"));

            let expected = &step["expected"];
            let label = format!("{name}#{i}");
            compare_events(
                &label,
                &result.events,
                expected["events"].as_array().unwrap(),
                parallel,
            );
            assert_eq!(
                json!(result.status),
                expected["status"],
                "[{label}] status differs"
            );
            assert_eq!(
                result.output.clone().unwrap_or(Value::Null),
                expected["output"],
                "[{label}] output differs"
            );
            assert_eq!(
                result
                    .error
                    .clone()
                    .map(Value::String)
                    .unwrap_or(Value::Null),
                expected["error"],
                "[{label}] error differs"
            );
            assert_eq!(json!(result.tokens), expected["tokens"], "[{label}] tokens");
            assert_eq!(
                switchyard_engine::executor::js_number(result.cost_usd),
                expected["costUsd"],
                "[{label}] costUsd differs"
            );
            assert_eq!(
                snapshot_to_value(&result.snapshot),
                expected["snapshot"],
                "[{label}] snapshot differs"
            );

            snapshot = Some(result.snapshot);
        }
    }
}
