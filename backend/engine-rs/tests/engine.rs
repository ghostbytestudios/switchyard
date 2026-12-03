use serde_json::{json, Value};
use switchyard_engine::executor::{execute_run, ExecuteOptions, Limits};
use switchyard_engine::schema::WorkflowGraph;
use switchyard_engine::template::resolve_template;
use switchyard_engine::{validate_graph, GraphError};

fn trigger(id: &str) -> Value {
    json!({ "type": "trigger", "id": id, "name": "T", "position": { "x": 0, "y": 0 }, "config": { "kind": "manual" } })
}

fn schedule(id: &str) -> Value {
    json!({ "type": "schedule", "id": id, "name": "S", "position": { "x": 0, "y": 0 },
        "config": { "cron": "* * * * *", "timezone": "UTC", "input": { "text": "tick" } } })
}

fn output(id: &str) -> Value {
    json!({ "type": "output", "id": id, "name": "O", "position": { "x": 0, "y": 0 }, "config": { "template": "" } })
}

fn agent(id: &str) -> Value {
    json!({ "type": "agent", "id": id, "name": "W", "position": { "x": 0, "y": 0 },
        "config": { "persona": "writer", "instructions": "", "prompt": "", "tools": [], "model": "simulated",
                    "retries": 0, "timeoutMs": 1000, "writeState": {} } })
}

fn approval(id: &str) -> Value {
    json!({ "type": "approval", "id": id, "name": "A", "position": { "x": 0, "y": 0 },
        "config": { "message": "ok?", "role": "approver", "maxRevisions": 1 } })
}

fn graph(nodes: Vec<Value>, edges: Value) -> WorkflowGraph {
    serde_json::from_value(json!({ "nodes": nodes, "edges": edges, "state": {} })).unwrap()
}

fn run_err(g: &WorkflowGraph) -> Result<Vec<String>, GraphError> {
    validate_graph(g)
}

#[test]
fn template_whole_reference_returns_raw_value() {
    let scope = json!({ "$input": { "text": "hi" }, "$state": { "n": 2 },
        "$vars": { "co": "Acme" }, "nodes": { "x": { "output": { "a": [1] } } } });
    assert_eq!(
        resolve_template("{{ nodes.x.output }}", &scope),
        Some(json!({ "a": [1] }))
    );
}

#[test]
fn template_interpolates_mixed_strings() {
    let scope = json!({ "$input": { "text": "hi" }, "$state": { "n": 2 },
        "$vars": { "co": "Acme" }, "nodes": { "x": { "output": { "a": [1] } } } });
    assert_eq!(
        resolve_template(
            "{{ $vars.co }} says {{ $input.text }} {{ $state.n }} {{ nodes.missing.output }}!",
            &scope
        ),
        Some(json!("Acme says hi 2 !"))
    );
}

#[test]
fn rejects_a_forward_cycle() {
    let g = graph(
        vec![trigger("a"), output("b"), output("c")],
        json!([
            { "id": "1", "source": "a", "target": "b" },
            { "id": "2", "source": "b", "target": "c" },
            { "id": "3", "source": "c", "target": "b" }
        ]),
    );
    let err = execute_run(ExecuteOptions {
        graph: &g,
        input: json!({ "text": "x" }),
        vars: json!({}),
        snapshot: None,
        approvals: Default::default(),
        seed: 1,
        chaos: serde_json::from_value(
            json!({ "failureRate": 0, "malformedRate": 0, "latencyMs": [0, 0] }),
        )
        .unwrap(),
        limits: Limits::default(),
    });
    assert!(matches!(err, Err(GraphError(_))));
}

#[test]
fn needs_exactly_one_entry_node() {
    let none = graph(vec![output("out")], json!([]));
    assert!(run_err(&none).is_err());

    let two = graph(
        vec![schedule("tick"), trigger("go"), output("out")],
        json!([
            { "id": "1", "source": "tick", "target": "out" },
            { "id": "2", "source": "go", "target": "out" }
        ]),
    );
    let msg = run_err(&two).unwrap_err().0;
    assert!(msg.contains("exactly one trigger or schedule"), "{msg}");
}

#[test]
fn rejects_an_edge_into_the_entry_node() {
    let g = graph(
        vec![schedule("tick"), output("out")],
        json!([{ "id": "1", "source": "out", "target": "tick" }]),
    );
    let msg = run_err(&g).unwrap_err().0;
    assert!(msg.contains("points into the schedule node"), "{msg}");
}

fn loop_graph(loop_edge: Value) -> WorkflowGraph {
    let mut edges = vec![
        json!({ "id": "e1", "source": "go", "target": "writer" }),
        json!({ "id": "e2", "source": "writer", "target": "approve" }),
        json!({ "id": "e3", "source": "approve", "target": "out", "when": "approved" }),
    ];
    edges.push(loop_edge);
    graph(
        vec![
            trigger("go"),
            agent("writer"),
            approval("approve"),
            output("out"),
        ],
        Value::Array(edges),
    )
}

#[test]
fn accepts_a_loop_edge_back_to_an_earlier_node() {
    let g = loop_graph(
        json!({ "id": "loop", "source": "approve", "target": "writer", "when": "rejected", "loop": true }),
    );
    let order = validate_graph(&g).unwrap();
    assert!(order.contains(&"writer".to_string()));
}

#[test]
fn rejects_loop_edge_not_from_approval() {
    let g = loop_graph(
        json!({ "id": "loop", "source": "out", "target": "writer", "when": "rejected", "loop": true }),
    );
    let msg = run_err(&g).unwrap_err().0;
    assert!(msg.contains("must start at an approval node"), "{msg}");
}

#[test]
fn rejects_loop_edge_not_on_rejected_branch() {
    let g = loop_graph(
        json!({ "id": "loop", "source": "approve", "target": "writer", "when": "approved", "loop": true }),
    );
    let msg = run_err(&g).unwrap_err().0;
    assert!(msg.contains("rejected branch"), "{msg}");
}

#[test]
fn rejects_loop_edge_not_pointing_back() {
    let g = loop_graph(
        json!({ "id": "loop", "source": "approve", "target": "out", "when": "rejected", "loop": true }),
    );
    let msg = run_err(&g).unwrap_err().0;
    assert!(
        msg.contains("point back to a node before the approval"),
        "{msg}"
    );
}

#[test]
fn still_rejects_a_forward_cycle_with_loop_graph() {
    let g = loop_graph(json!({ "id": "bad", "source": "out", "target": "writer" }));
    let msg = run_err(&g).unwrap_err().0;
    assert!(msg.contains("cycle"), "{msg}");
}
