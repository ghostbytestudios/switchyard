use serde_json::{json, Value};
use switchyard_engine::conditions::{conditions_of, test_group};
use switchyard_engine::executor::{execute_run, ExecuteOptions, Limits, RunResult};
use switchyard_engine::schema::WorkflowGraph;

fn at() -> Value {
    json!({ "x": 0, "y": 0 })
}

fn trigger() -> Value {
    json!({ "type": "trigger", "id": "start", "name": "Start", "position": at(), "config": { "kind": "manual" } })
}

fn output(id: &str, template: &str) -> Value {
    json!({ "type": "output", "id": id, "name": id, "position": at(), "config": { "template": template } })
}

fn edge(id: &str, source: &str, target: &str) -> Value {
    json!({ "id": id, "source": source, "target": target })
}

fn route_edge(id: &str, source: &str, target: &str, route: &str) -> Value {
    json!({ "id": id, "source": source, "target": target, "route": route })
}

fn graph(nodes: Vec<Value>, edges: Vec<Value>) -> WorkflowGraph {
    serde_json::from_value(json!({ "nodes": nodes, "edges": edges, "state": {} })).unwrap()
}

fn run(graph: &WorkflowGraph, input: Value) -> RunResult {
    execute_run(ExecuteOptions {
        graph,
        input,
        vars: json!({}),
        snapshot: None,
        approvals: Default::default(),
        seed: 7,
        chaos: serde_json::from_value(
            json!({ "failureRate": 0, "malformedRate": 0, "latencyMs": [0, 0] }),
        )
        .unwrap(),
        limits: Limits::default(),
    })
    .unwrap()
}

fn status(result: &RunResult, id: &str) -> String {
    result.snapshot.nodes[id].status.clone()
}

fn check(any: bool, conditions: Value, scope: Value) -> Result<bool, String> {
    let items: Vec<Value> = conditions.as_array().unwrap().clone();
    test_group(any, &conditions_of(&items), Some("{{ v }}"), &scope)
}

#[test]
fn text_operators_compare_the_value() {
    let scope = json!({ "v": "Refund for order 4411", "list": ["a", "b"] });
    let yes = |c: Value| check(false, json!([c]), scope.clone()).unwrap();
    assert!(yes(json!({ "op": "contains", "compare": "order" })));
    assert!(!yes(json!({ "op": "contains", "compare": "ORDER" })));
    assert!(yes(
        json!({ "op": "contains", "compare": "ORDER", "ignoreCase": true })
    ));
    assert!(yes(json!({ "op": "not_contains", "compare": "invoice" })));
    assert!(yes(json!({ "op": "starts_with", "compare": "Refund" })));
    assert!(yes(json!({ "op": "ends_with", "compare": "4411" })));
    assert!(yes(
        json!({ "op": "equals", "compare": "refund for order 4411", "ignoreCase": true })
    ));
    assert!(yes(json!({ "op": "not_equals", "compare": "x" })));
    assert!(yes(
        json!({ "value": "{{ list }}", "op": "contains", "compare": "b" })
    ));
    assert!(!yes(
        json!({ "value": "{{ list }}", "op": "contains", "compare": "c" })
    ));
}

#[test]
fn a_regular_expression_matches_and_a_bad_one_is_an_error() {
    let scope = json!({ "v": "Order 4411 is late" });
    assert!(check(
        false,
        json!([{ "op": "matches", "compare": "^order \\d{4}", "ignoreCase": true }]),
        scope.clone()
    )
    .unwrap());
    assert!(!check(
        false,
        json!([{ "op": "matches", "compare": "^order" }]),
        scope.clone()
    )
    .unwrap());
    let err = check(false, json!([{ "op": "matches", "compare": "(" }]), scope).unwrap_err();
    assert_eq!(err, "The regular expression \"(\" is not valid.");
}

#[test]
fn number_operators_need_two_numbers() {
    let scope = json!({ "v": 12.5, "text": "40", "word": "many" });
    let yes = |c: Value| check(false, json!([c]), scope.clone()).unwrap();
    assert!(yes(json!({ "op": "gt", "compare": "12" })));
    assert!(yes(json!({ "op": "gte", "compare": "12.5" })));
    assert!(yes(json!({ "op": "lt", "compare": "{{ text }}" })));
    assert!(yes(json!({ "op": "lte", "compare": "12.5" })));
    assert!(yes(
        json!({ "value": "{{ text }}", "op": "gt", "compare": "9" })
    ));
    assert!(!yes(
        json!({ "value": "{{ word }}", "op": "gt", "compare": "1" })
    ));
    assert!(!yes(json!({ "op": "gt", "compare": "" })));
}

#[test]
fn empty_operators_know_null_blank_text_and_empty_lists() {
    let scope = json!({ "v": "  ", "none": null, "list": [], "full": [1], "zero": 0 });
    let yes = |c: Value| check(false, json!([c]), scope.clone()).unwrap();
    assert!(yes(json!({ "op": "is_empty" })));
    assert!(yes(json!({ "value": "{{ none }}", "op": "is_empty" })));
    assert!(yes(json!({ "value": "{{ missing }}", "op": "is_empty" })));
    assert!(yes(json!({ "value": "{{ list }}", "op": "is_empty" })));
    assert!(yes(json!({ "value": "{{ full }}", "op": "is_not_empty" })));
    assert!(yes(json!({ "value": "{{ zero }}", "op": "is_not_empty" })));
}

#[test]
fn a_group_uses_all_or_any() {
    let scope = json!({ "v": "billing", "amount": 300 });
    let both = json!([
        { "op": "equals", "compare": "billing" },
        { "value": "{{ amount }}", "op": "gt", "compare": "500" }
    ]);
    assert!(!check(false, both.clone(), scope.clone()).unwrap());
    assert!(check(true, both, scope.clone()).unwrap());
    assert!(!check(true, json!([]), scope).unwrap());
}

fn router_graph() -> WorkflowGraph {
    graph(
        vec![
            trigger(),
            json!({ "type": "router", "id": "route", "name": "Route", "position": at(), "config": {
                "value": "{{ $input.text }}",
                "defaultRoute": "other",
                "routes": [
                    { "route": "vip", "equals": "", "match": "all", "conditions": [
                        { "op": "contains", "compare": "refund", "ignoreCase": true },
                        { "value": "{{ $input.amount }}", "op": "gte", "compare": "500" }
                    ] },
                    { "route": "refund", "equals": "", "match": "any", "conditions": [
                        { "op": "matches", "compare": "(?i)refund|charge" },
                        { "op": "starts_with", "compare": "Money back" }
                    ] },
                    { "route": "exact", "equals": "status" }
                ]
            } }),
            output("vip", "vip"),
            output("refund", "refund"),
            output("exact", "exact"),
            output("other", "other"),
        ],
        vec![
            edge("e0", "start", "route"),
            route_edge("e1", "route", "vip", "vip"),
            route_edge("e2", "route", "refund", "refund"),
            route_edge("e3", "route", "exact", "exact"),
            route_edge("e4", "route", "other", "other"),
        ],
    )
}

#[test]
fn a_router_takes_the_first_route_whose_conditions_are_true() {
    let g = router_graph();
    let vip = run(&g, json!({ "text": "Refund my order", "amount": 900 }));
    assert_eq!(vip.output, Some(json!("vip")));
    assert_eq!(status(&vip, "refund"), "skipped");

    let refund = run(&g, json!({ "text": "A double charge", "amount": 20 }));
    assert_eq!(refund.output, Some(json!("refund")));

    let exact = run(&g, json!({ "text": "status" }));
    assert_eq!(exact.output, Some(json!("exact")));

    let other = run(&g, json!({ "text": "Hello" }));
    assert_eq!(other.output, Some(json!("other")));
    assert_eq!(
        other.snapshot.nodes["route"].output,
        Some(json!({ "value": "Hello", "route": "other" }))
    );
}

#[test]
fn a_router_with_a_bad_regular_expression_fails_the_run() {
    let g = graph(
        vec![
            trigger(),
            json!({ "type": "router", "id": "route", "name": "Route", "position": at(), "config": {
                "value": "{{ $input.text }}", "defaultRoute": "other",
                "routes": [{ "route": "a", "equals": "", "conditions": [{ "op": "matches", "compare": "[" }] }]
            } }),
            output("other", "other"),
        ],
        vec![
            edge("e0", "start", "route"),
            route_edge("e1", "route", "other", "other"),
        ],
    );
    let result = run(&g, json!({ "text": "x" }));
    assert_eq!(result.status, "failed");
    assert_eq!(
        result.error.as_deref(),
        Some("Route: The regular expression \"[\" is not valid.")
    );
}
