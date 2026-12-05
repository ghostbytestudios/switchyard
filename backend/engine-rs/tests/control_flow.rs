use serde_json::{json, Value};
use std::sync::Mutex;
use switchyard_engine::conditions::{conditions_of, test_group};

use switchyard_engine::executor::{
    execute_run, execute_run_with, ExecuteOptions, Hooks, Limits, RunResult,
};
use switchyard_engine::schema::{ChaosSettings, WorkflowGraph};
use switchyard_engine::{GenerateRequest, Provider, ProviderMap, RetryableErr, StreamEvent};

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

fn options(graph: &WorkflowGraph, input: Value) -> ExecuteOptions<'_> {
    ExecuteOptions {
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
    }
}

fn run(graph: &WorkflowGraph, input: Value) -> RunResult {
    execute_run(options(graph, input)).unwrap()
}

struct Scripted {
    replies: Mutex<Vec<Result<String, RetryableErr>>>,
    seen: Mutex<Vec<String>>,
}

impl Scripted {
    fn new(replies: Vec<Result<&str, &str>>) -> Scripted {
        Scripted {
            replies: Mutex::new(
                replies
                    .into_iter()
                    .rev()
                    .map(|r| {
                        r.map(str::to_string).map_err(|message| RetryableErr {
                            message: message.to_string(),
                            code: "unavailable".into(),
                            retryable: true,
                        })
                    })
                    .collect(),
            ),
            seen: Mutex::new(Vec::new()),
        }
    }
}

impl Provider for &'static Scripted {
    fn generate(
        &self,
        req: &GenerateRequest,
        _chaos: &ChaosSettings,
    ) -> Result<Vec<StreamEvent>, RetryableErr> {
        self.seen.lock().unwrap().push(req.system.clone());
        let reply = self
            .replies
            .lock()
            .unwrap()
            .pop()
            .expect("a scripted reply");
        reply.map(|text| {
            vec![
                StreamEvent::Text(text),
                StreamEvent::Usage {
                    input_tokens: 10,
                    output_tokens: 5,
                },
                StreamEvent::Done,
            ]
        })
    }
}

fn run_with_model(graph: &WorkflowGraph, input: Value, model: &'static Scripted) -> RunResult {
    let mut providers = ProviderMap::new();
    providers.insert("key-1".to_string(), Box::new(model));
    execute_run_with(
        options(graph, input),
        Hooks {
            providers,
            ..Hooks::default()
        },
    )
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

fn model_router_graph(model: &str) -> WorkflowGraph {
    graph(
        vec![
            trigger(),
            json!({ "type": "model_router", "id": "pick", "name": "Pick a team", "position": at(), "config": {
                "model": model, "instructions": "You sort support tickets.", "input": "{{ $input.text }}",
                "routes": [
                    { "route": "billing", "description": "Invoices, refunds and charges" },
                    { "route": "technical", "description": "Errors, outages and login problems" }
                ],
                "defaultRoute": "general", "retries": 1, "timeoutMs": 1000,
                "writeState": { "team": "{{ output.route }}" }
            } }),
            output("billing", "billing"),
            output("technical", "technical"),
            output("general", "general"),
        ],
        vec![
            edge("e0", "start", "pick"),
            route_edge("e1", "pick", "billing", "billing"),
            route_edge("e2", "pick", "technical", "technical"),
            route_edge("e3", "pick", "general", "general"),
        ],
    )
}

#[test]
fn the_simulated_model_router_selects_a_route_from_the_words_of_the_input() {
    let g = model_router_graph("simulated");
    let billing = run(&g, json!({ "text": "Two charges on one of my invoices" }));
    assert_eq!(billing.output, Some(json!("billing")));
    assert_eq!(billing.snapshot.state["team"], json!("billing"));
    assert_eq!(status(&billing, "technical"), "skipped");
    assert!(billing.tokens > 0);

    let technical = run(&g, json!({ "text": "The login page shows errors" }));
    assert_eq!(technical.output, Some(json!("technical")));

    let general = run(&g, json!({ "text": "Hello" }));
    assert_eq!(general.output, Some(json!("general")));
}

#[test]
fn a_model_router_reads_the_route_from_the_answer_of_the_model() {
    let g = model_router_graph("key-1");
    let model: &'static Scripted = Box::leak(Box::new(Scripted::new(vec![Ok(
        "```json\n{\"route\":\"technical\",\"reason\":\"The text names an outage.\"}\n```",
    )])));
    let result = run_with_model(&g, json!({ "text": "Is the service down?" }), model);
    assert_eq!(result.output, Some(json!("technical")));
    assert_eq!(
        result.snapshot.nodes["pick"].output,
        Some(json!({ "route": "technical", "reason": "The text names an outage." }))
    );
    assert_eq!(result.tokens, 15);
    let system = model.seen.lock().unwrap()[0].clone();
    assert!(system.starts_with("You sort support tickets."));
    assert!(system.contains("- billing: Invoices, refunds and charges"));
    assert!(system.contains("- general: Use this route when no other route applies."));
}

#[test]
fn a_model_router_takes_the_default_route_for_an_answer_that_is_not_a_route() {
    let g = model_router_graph("key-1");
    let model: &'static Scripted =
        Box::leak(Box::new(Scripted::new(vec![Ok("I think it is sales.")])));
    let result = run_with_model(&g, json!({ "text": "Price list?" }), model);
    assert_eq!(result.output, Some(json!("general")));
    assert_eq!(
        result.snapshot.nodes["pick"].output,
        Some(json!({ "route": "general", "fallback": true }))
    );
}

#[test]
fn a_model_router_tries_again_after_a_provider_error() {
    let g = model_router_graph("key-1");
    let model: &'static Scripted = Box::leak(Box::new(Scripted::new(vec![
        Err("HTTP 503 from the provider"),
        Ok("billing"),
    ])));
    let result = run_with_model(&g, json!({ "text": "Refund" }), model);
    assert_eq!(result.output, Some(json!("billing")));
    assert_eq!(result.snapshot.nodes["pick"].attempts, 2);

    let failing: &'static Scripted = Box::leak(Box::new(Scripted::new(vec![
        Err("HTTP 503 from the provider"),
        Err("HTTP 503 from the provider"),
    ])));
    let failed = run_with_model(&g, json!({ "text": "Refund" }), failing);
    assert_eq!(failed.status, "failed");
    assert_eq!(
        failed.error.as_deref(),
        Some("Pick a team: HTTP 503 from the provider")
    );
}

fn tool(id: &str, name: &str) -> Value {
    json!({ "type": "tool", "id": id, "name": id, "position": at(), "config": {
        "tool": name, "args": { "query": "{{ $input.text }}" }, "retries": 0, "timeoutMs": 1000, "writeState": {} } })
}

fn error_edge(id: &str, source: &str, target: &str) -> Value {
    json!({ "id": id, "source": source, "target": target, "when": "error" })
}

fn error_graph(tool_name: &str) -> WorkflowGraph {
    graph(
        vec![
            trigger(),
            tool("call", tool_name),
            output("fine", "fine"),
            output("rescue", "Problem: {{ nodes.call.output.error }}"),
        ],
        vec![
            edge("e0", "start", "call"),
            edge("e1", "call", "fine"),
            error_edge("e2", "call", "rescue"),
        ],
    )
}

#[test]
fn a_failed_node_with_an_error_branch_does_not_fail_the_run() {
    let result = run(&error_graph("missing.tool"), json!({ "text": "x" }));
    assert_eq!(result.status, "succeeded");
    assert_eq!(
        result.output,
        Some(json!("Problem: Unknown tool \"missing.tool\"."))
    );
    assert_eq!(status(&result, "call"), "failed");
    assert_eq!(status(&result, "fine"), "skipped");
    assert_eq!(status(&result, "rescue"), "done");
    let failed = result
        .events
        .iter()
        .find(|e| e["type"] == "node.failed")
        .unwrap();
    assert_eq!(failed["handled"], json!(true));
}

#[test]
fn a_node_that_succeeds_does_not_take_its_error_branch() {
    let result = run(&error_graph("kb.search"), json!({ "text": "login" }));
    assert_eq!(result.status, "succeeded");
    assert_eq!(result.output, Some(json!("fine")));
    assert_eq!(status(&result, "rescue"), "skipped");
}

#[test]
fn a_failed_node_without_an_error_branch_fails_the_run() {
    let g = graph(
        vec![
            trigger(),
            tool("call", "missing.tool"),
            output("fine", "fine"),
        ],
        vec![edge("e0", "start", "call"), edge("e1", "call", "fine")],
    );
    let result = run(&g, json!({ "text": "x" }));
    assert_eq!(result.status, "failed");
}

#[test]
fn an_error_branch_must_start_at_a_node_that_can_fail() {
    let g = graph(
        vec![trigger(), output("a", "a"), output("b", "b")],
        vec![edge("e0", "start", "a"), error_edge("e1", "start", "b")],
    );
    let err = switchyard_engine::validate_graph(&g).unwrap_err();
    assert_eq!(
        err.0,
        "Edge e1 is an error branch, but its source node has no error output."
    );
}

fn foreach(id: &str, items: &str, max_items: u64) -> Value {
    json!({ "type": "foreach", "id": id, "name": id, "position": at(), "config": { "items": items, "maxItems": max_items } })
}

fn lookup(id: &str, query: &str) -> Value {
    json!({ "type": "tool", "id": id, "name": id, "position": at(), "config": {
        "tool": "kb.search", "args": { "query": query }, "retries": 0, "timeoutMs": 1000, "writeState": {} } })
}

fn back_edge(id: &str, source: &str, target: &str) -> Value {
    json!({ "id": id, "source": source, "target": target, "loop": true })
}

fn foreach_graph(max_items: u64) -> WorkflowGraph {
    graph(
        vec![
            trigger(),
            foreach("each", "{{ $input.items }}", max_items),
            lookup("search", "{{ nodes.each.output.item }}"),
            output(
                "item_done",
                "{{ nodes.each.output.index }}: {{ nodes.search.output.query }}",
            ),
            output("all_done", "{{ nodes.each.output }}"),
        ],
        vec![
            edge("e0", "start", "each"),
            route_edge("e1", "each", "search", "each"),
            edge("e2", "search", "item_done"),
            back_edge("e3", "item_done", "each"),
            route_edge("e4", "each", "all_done", "done"),
        ],
    )
}

fn count_events(result: &RunResult, kind: &str, node: &str) -> usize {
    result
        .events
        .iter()
        .filter(|e| e["type"] == kind && e["nodeId"] == node)
        .count()
}

#[test]
fn a_for_each_node_runs_its_body_one_time_for_each_item() {
    let result = run(
        &foreach_graph(50),
        json!({ "text": "x", "items": ["login", "export", "webhook"] }),
    );
    assert_eq!(result.status, "succeeded");
    assert_eq!(
        result.output,
        Some(json!({ "count": 3, "results": ["0: login", "1: export", "2: webhook"] }))
    );
    assert_eq!(count_events(&result, "node.started", "search"), 3);
    assert_eq!(count_events(&result, "loop.iteration", "each"), 3);
    assert_eq!(count_events(&result, "node.started", "all_done"), 1);
    assert!(result.snapshot.loops.is_empty());
    assert_eq!(
        result.snapshot.nodes["search"].output.as_ref().unwrap()["query"],
        json!("webhook")
    );
}

#[test]
fn a_for_each_node_reads_a_list_from_json_text() {
    let result = run(
        &foreach_graph(50),
        json!({ "text": "x", "items": "[\"a\", \"b\"]" }),
    );
    assert_eq!(
        result.output,
        Some(json!({ "count": 2, "results": ["0: a", "1: b"] }))
    );
}

#[test]
fn a_for_each_node_with_an_empty_list_skips_its_body() {
    let result = run(&foreach_graph(50), json!({ "text": "x", "items": [] }));
    assert_eq!(result.status, "succeeded");
    assert_eq!(result.output, Some(json!({ "count": 0, "results": [] })));
    assert_eq!(status(&result, "search"), "skipped");
    assert_eq!(status(&result, "item_done"), "skipped");
}

#[test]
fn a_for_each_node_fails_for_a_value_that_is_not_a_list_and_for_a_long_list() {
    let not_a_list = run(&foreach_graph(50), json!({ "text": "x", "items": "one" }));
    assert_eq!(not_a_list.status, "failed");
    assert_eq!(
        not_a_list.error.as_deref(),
        Some("each: {{ $input.items }} did not give a list.")
    );

    let too_long = run(
        &foreach_graph(2),
        json!({ "text": "x", "items": [1, 2, 3] }),
    );
    assert_eq!(
        too_long.error.as_deref(),
        Some("each: The list has 3 items. The limit of this node is 2.")
    );
}

#[test]
fn a_long_list_does_not_use_up_the_step_budget() {
    let items: Vec<String> = (0..60).map(|i| format!("item {i}")).collect();
    let result = run(&foreach_graph(100), json!({ "text": "x", "items": items }));
    assert_eq!(result.status, "succeeded");
    assert_eq!(result.output.unwrap()["count"], json!(60));
}

#[test]
fn a_for_each_node_can_be_in_the_body_of_a_for_each_node() {
    let g = graph(
        vec![
            trigger(),
            foreach("groups", "{{ $input.groups }}", 50),
            foreach("members", "{{ nodes.groups.output.item }}", 50),
            output(
                "member",
                "{{ nodes.groups.output.index }}-{{ nodes.members.output.item }}",
            ),
            output("group", "{{ nodes.members.output.results }}"),
            output("end", "{{ nodes.groups.output.results }}"),
        ],
        vec![
            edge("e0", "start", "groups"),
            route_edge("e1", "groups", "members", "each"),
            route_edge("e2", "members", "member", "each"),
            back_edge("e3", "member", "members"),
            route_edge("e4", "members", "group", "done"),
            back_edge("e5", "group", "groups"),
            route_edge("e6", "groups", "end", "done"),
        ],
    );
    let result = run(&g, json!({ "text": "x", "groups": [["a", "b"], ["c"]] }));
    assert_eq!(result.status, "succeeded");
    assert_eq!(result.output, Some(json!([["0-a", "0-b"], ["1-c"]])));
}

#[test]
fn an_error_branch_in_the_body_lets_the_subsequent_items_run() {
    let g = graph(
        vec![
            trigger(),
            foreach("each", "{{ $input.items }}", 50),
            json!({ "type": "tool", "id": "call", "name": "call", "position": at(), "config": {
                "tool": "{{ nodes.each.output.item }}", "args": {}, "retries": 0, "timeoutMs": 1000, "writeState": {} } }),
            output("rescue", "failed"),
            output("end", "{{ nodes.each.output.count }}"),
        ],
        vec![
            edge("e0", "start", "each"),
            route_edge("e1", "each", "call", "each"),
            error_edge("e2", "call", "rescue"),
            back_edge("e3", "rescue", "each"),
            route_edge("e4", "each", "end", "done"),
        ],
    );
    let result = run(&g, json!({ "text": "x", "items": ["a", "b"] }));
    assert_eq!(result.status, "succeeded");
    assert_eq!(result.output, Some(json!(2)));
    assert_eq!(count_events(&result, "node.failed", "call"), 2);
}

#[test]
fn a_rejected_approval_runs_a_for_each_node_again() {
    let g = graph(
        vec![
            trigger(),
            foreach("each", "{{ $input.items }}", 50),
            output("item", "{{ nodes.each.output.item }}"),
            json!({ "type": "approval", "id": "gate", "name": "gate", "position": at(),
                "config": { "message": "ok?", "role": "approver", "maxRevisions": 1 } }),
            output("end", "{{ nodes.each.output.results }}"),
        ],
        vec![
            edge("e0", "start", "each"),
            route_edge("e1", "each", "item", "each"),
            back_edge("e2", "item", "each"),
            route_edge("e3", "each", "gate", "done"),
            json!({ "id": "e4", "source": "gate", "target": "end", "when": "approved" }),
            json!({ "id": "e5", "source": "gate", "target": "each", "when": "rejected", "loop": true }),
        ],
    );
    let first = run(&g, json!({ "text": "x", "items": ["a", "b"] }));
    assert_eq!(first.status, "waiting");
    let mut opts = options(&g, json!({ "text": "x", "items": ["a", "b"] }));
    opts.snapshot = Some(first.snapshot);
    opts.approvals.insert(
        "gate".to_string(),
        switchyard_engine::executor::ApprovalDecision {
            decision: "rejected".into(),
            comment: None,
            by: None,
            iteration: Some(0),
        },
    );
    let second = execute_run(opts).unwrap();
    assert_eq!(second.status, "waiting");
    assert_eq!(count_events(&second, "node.started", "item"), 2);
    assert_eq!(
        second.snapshot.nodes["each"].output,
        Some(json!({ "count": 2, "results": ["a", "b"] }))
    );
}

fn graph_error(nodes: Vec<Value>, edges: Vec<Value>) -> String {
    switchyard_engine::validate_graph(&graph(nodes, edges))
        .unwrap_err()
        .0
}

#[test]
fn a_for_each_node_needs_a_correct_body() {
    let nodes = || {
        vec![
            trigger(),
            foreach("each", "{{ $input.items }}", 50),
            output("a", "a"),
            output("b", "b"),
        ]
    };
    assert_eq!(
        graph_error(
            nodes(),
            vec![edge("e0", "start", "each"), edge("e1", "each", "a")]
        ),
        "Edge e1 must start at the each output or the done output of \"each\"."
    );
    assert_eq!(
        graph_error(
            nodes(),
            vec![
                edge("e0", "start", "each"),
                route_edge("e1", "each", "a", "done")
            ]
        ),
        "\"each\" needs a connection from its each output to the first node of its body."
    );
    assert_eq!(
        graph_error(
            nodes(),
            vec![
                edge("e0", "start", "each"),
                route_edge("e1", "each", "a", "each")
            ]
        ),
        "\"each\" needs one loop edge from the last node of its body back to \"each\"."
    );
    assert_eq!(
        graph_error(
            nodes(),
            vec![
                edge("e0", "start", "each"),
                route_edge("e1", "each", "a", "each"),
                route_edge("e2", "each", "b", "done"),
                back_edge("e3", "b", "each"),
            ]
        ),
        "Loop edge e3 must start at a node in the body of \"each\"."
    );
    assert_eq!(
        graph_error(
            nodes(),
            vec![
                edge("e0", "start", "each"),
                route_edge("e1", "each", "a", "each"),
                route_edge("e2", "each", "a", "done"),
                back_edge("e3", "a", "each"),
            ]
        ),
        "The done output of \"each\" connects to \"a\", but that node is in the body of \"each\"."
    );
    assert_eq!(
        graph_error(
            nodes(),
            vec![
                edge("e0", "start", "each"),
                route_edge("e1", "each", "a", "each"),
                edge("e2", "start", "a"),
                back_edge("e3", "a", "each"),
            ]
        ),
        "Edge e2 goes into the body of \"each\" from outside. Connect it to \"each\" instead."
    );
    let with_approval = vec![
        trigger(),
        foreach("each", "{{ $input.items }}", 50),
        json!({ "type": "approval", "id": "gate", "name": "Gate", "position": at(),
            "config": { "message": "ok?", "role": "approver", "maxRevisions": 0 } }),
    ];
    assert_eq!(
        graph_error(
            with_approval,
            vec![
                edge("e0", "start", "each"),
                route_edge("e1", "each", "gate", "each"),
                back_edge("e2", "gate", "each"),
            ]
        ),
        "The approval node \"Gate\" cannot be in the body of \"each\"."
    );
}

fn loop_graph(until: Value, max_iterations: u64) -> WorkflowGraph {
    graph(
        vec![
            trigger(),
            json!({ "type": "loop", "id": "again", "name": "again", "position": at(), "config": {
                "match": "all", "until": until, "maxIterations": max_iterations } }),
            output("round", "{{ nodes.again.output.index }}"),
            output("end", "{{ nodes.again.output }}"),
        ],
        vec![
            edge("e0", "start", "again"),
            route_edge("e1", "again", "round", "each"),
            back_edge("e2", "round", "again"),
            route_edge("e3", "again", "end", "done"),
        ],
    )
}

#[test]
fn a_loop_node_repeats_its_body_until_the_condition_is_true() {
    let until = json!([{ "value": "{{ nodes.round.output }}", "op": "gte", "compare": "2" }]);
    let result = run(&loop_graph(until, 10), json!({ "text": "x" }));
    assert_eq!(result.status, "succeeded");
    assert_eq!(
        result.output,
        Some(json!({ "rounds": 3, "results": [0, 1, 2], "stopped": "condition" }))
    );
    assert_eq!(count_events(&result, "node.started", "round"), 3);
    assert_eq!(count_events(&result, "loop.iteration", "again"), 3);
}

#[test]
fn a_loop_node_stops_at_its_maximum_number_of_rounds() {
    let until = json!([{ "value": "{{ nodes.round.output }}", "op": "gte", "compare": "99" }]);
    let result = run(&loop_graph(until, 4), json!({ "text": "x" }));
    assert_eq!(
        result.output,
        Some(json!({ "rounds": 4, "results": [0, 1, 2, 3], "stopped": "limit" }))
    );
}

#[test]
fn a_loop_node_with_a_bad_condition_fails_the_run() {
    let until = json!([{ "value": "{{ nodes.round.output }}", "op": "matches", "compare": "(" }]);
    let result = run(&loop_graph(until, 4), json!({ "text": "x" }));
    assert_eq!(result.status, "failed");
    assert_eq!(
        result.error.as_deref(),
        Some("again: The regular expression \"(\" is not valid.")
    );
}

fn subworkflow(id: &str, workflow: &str, extra: Value) -> Value {
    let mut config = json!({ "workflowId": workflow, "input": "{{ $input }}", "maxItems": 50, "concurrency": 1, "writeState": {} });
    for (key, value) in extra.as_object().unwrap() {
        config[key] = value.clone();
    }
    json!({ "type": "subworkflow", "id": id, "name": id, "position": at(), "config": config })
}

fn parent_graph(extra: Value) -> WorkflowGraph {
    graph(
        vec![
            trigger(),
            subworkflow("child", "wf-child", extra),
            output("end", "{{ nodes.child.output }}"),
        ],
        vec![edge("e0", "start", "child"), edge("e1", "child", "end")],
    )
}

fn greeting_graph() -> WorkflowGraph {
    graph(
        vec![trigger(), output("hello", "Hello {{ $input.text }}")],
        vec![edge("e0", "start", "hello")],
    )
}

fn run_with_workflows(
    graph: &WorkflowGraph,
    input: Value,
    workflows: Vec<(&str, WorkflowGraph)>,
) -> RunResult {
    execute_run_with(
        options(graph, input),
        Hooks {
            workflows: workflows
                .into_iter()
                .map(|(id, child)| (id.to_string(), child))
                .collect(),
            ..Hooks::default()
        },
    )
    .unwrap()
}

#[test]
fn a_sub_workflow_node_runs_another_workflow_as_one_step() {
    let result = run_with_workflows(
        &parent_graph(json!({})),
        json!({ "text": "Dana" }),
        vec![("wf-child", greeting_graph())],
    );
    assert_eq!(result.status, "succeeded");
    assert_eq!(result.output, Some(json!("Hello Dana")));
    assert_eq!(count_events(&result, "node.started", "child"), 1);
    let steps: Vec<&Value> = result
        .events
        .iter()
        .filter(|e| e["type"] == "subworkflow.node")
        .collect();
    assert_eq!(steps.len(), 2);
    assert_eq!(steps[1]["name"], json!("hello"));
    assert_eq!(steps[1]["status"], json!("done"));
    assert_eq!(steps[1].get("index"), None);
}

#[test]
fn a_sub_workflow_node_makes_its_input_from_a_template() {
    let result = run_with_workflows(
        &parent_graph(json!({ "input": "team {{ $input.text }}" })),
        json!({ "text": "blue" }),
        vec![("wf-child", greeting_graph())],
    );
    assert_eq!(result.output, Some(json!("Hello team blue")));
}

#[test]
fn a_sub_workflow_node_runs_one_time_for_each_item_and_keeps_the_sequence() {
    let extra = json!({ "items": "{{ $input.names }}", "input": "{{ $item }}", "concurrency": 3 });
    let input = json!({ "names": ["a", "b", "c", "d", "e"] });
    let workflows = || vec![("wf-child", greeting_graph())];
    let first = run_with_workflows(&parent_graph(extra.clone()), input.clone(), workflows());
    let second = run_with_workflows(&parent_graph(extra), input, workflows());
    assert_eq!(first.status, "succeeded");
    assert_eq!(
        first.output,
        Some(
            json!({ "count": 5, "results": ["Hello a", "Hello b", "Hello c", "Hello d", "Hello e"] })
        )
    );
    assert_eq!(first.events, second.events);
    let indexes: Vec<i64> = first
        .events
        .iter()
        .filter(|e| e["type"] == "subworkflow.node" && e["name"] == "hello")
        .map(|e| e["index"].as_i64().unwrap())
        .collect();
    assert_eq!(indexes, vec![0, 1, 2, 3, 4]);
}

struct SlowTool {
    active: std::sync::atomic::AtomicUsize,
    peak: std::sync::atomic::AtomicUsize,
}

impl switchyard_engine::ToolHost for &'static SlowTool {
    fn spec(&self, name: &str) -> Option<switchyard_engine::ToolSpec> {
        (name == "slow.echo").then(|| switchyard_engine::ToolSpec {
            name: name.to_string(),
            description: "Waits and gives the arguments back.".into(),
            parameters: None,
        })
    }

    fn run(
        &self,
        name: &str,
        args: &Value,
    ) -> Option<Result<Value, switchyard_engine::ToolFailure>> {
        use std::sync::atomic::Ordering;
        if name != "slow.echo" {
            return None;
        }
        let now = self.active.fetch_add(1, Ordering::SeqCst) + 1;
        self.peak.fetch_max(now, Ordering::SeqCst);
        std::thread::sleep(std::time::Duration::from_millis(40));
        self.active.fetch_sub(1, Ordering::SeqCst);
        Some(Ok(args.clone()))
    }
}

fn peak_for(concurrency: u64) -> (RunResult, usize) {
    let slow: &'static SlowTool = Box::leak(Box::new(SlowTool {
        active: Default::default(),
        peak: Default::default(),
    }));
    let child = graph(
        vec![
            trigger(),
            tool("wait", "slow.echo"),
            output("end", "{{ nodes.wait.output.query }}"),
        ],
        vec![edge("e0", "start", "wait"), edge("e1", "wait", "end")],
    );
    let parent = parent_graph(
        json!({ "items": "{{ $input.names }}", "input": "{{ $item }}", "concurrency": concurrency }),
    );
    let result = execute_run_with(
        options(&parent, json!({ "names": ["a", "b", "c", "d", "e", "f"] })),
        Hooks {
            tools: Some(Box::new(slow)),
            workflows: [("wf-child".to_string(), child)].into_iter().collect(),
            ..Hooks::default()
        },
    )
    .unwrap();
    (result, slow.peak.load(std::sync::atomic::Ordering::SeqCst))
}

#[test]
fn the_parallel_limit_of_a_sub_workflow_node_controls_how_many_items_run_together() {
    let (one, peak_one) = peak_for(1);
    assert_eq!(one.status, "succeeded");
    assert_eq!(peak_one, 1);
    let (three, peak_three) = peak_for(3);
    assert_eq!(
        three.output,
        Some(json!({ "count": 6, "results": ["a", "b", "c", "d", "e", "f"] }))
    );
    assert!(peak_three > 1 && peak_three <= 3, "peak was {peak_three}");
}

#[test]
fn a_sub_workflow_node_fails_when_the_other_workflow_fails() {
    let child = graph(
        vec![trigger(), tool("call", "missing.tool"), output("end", "ok")],
        vec![edge("e0", "start", "call"), edge("e1", "call", "end")],
    );
    let result = run_with_workflows(
        &parent_graph(json!({})),
        json!({ "text": "x" }),
        vec![("wf-child", child.clone())],
    );
    assert_eq!(result.status, "failed");
    assert_eq!(
        result.error.as_deref(),
        Some("child: call: Unknown tool \"missing.tool\".")
    );

    let parent = parent_graph(
        json!({ "items": "{{ $input.names }}", "input": "{{ $item }}", "concurrency": 2 }),
    );
    let result = run_with_workflows(
        &parent,
        json!({ "names": ["a", "b"] }),
        vec![("wf-child", child.clone())],
    );
    assert_eq!(
        result.error.as_deref(),
        Some("child: Item 0: call: Unknown tool \"missing.tool\".")
    );

    let rescued = graph(
        vec![
            trigger(),
            subworkflow("child", "wf-child", json!({})),
            output("end", "fine"),
            output("rescue", "Problem: {{ nodes.child.output.error }}"),
        ],
        vec![
            edge("e0", "start", "child"),
            edge("e1", "child", "end"),
            error_edge("e2", "child", "rescue"),
        ],
    );
    let result = run_with_workflows(&rescued, json!({ "text": "x" }), vec![("wf-child", child)]);
    assert_eq!(result.status, "succeeded");
    assert_eq!(
        result.output,
        Some(json!("Problem: call: Unknown tool \"missing.tool\"."))
    );
}

#[test]
fn a_sub_workflow_node_fails_for_a_workflow_that_is_not_available() {
    let result = run_with_workflows(&parent_graph(json!({})), json!({ "text": "x" }), vec![]);
    assert_eq!(
        result.error.as_deref(),
        Some("child: The workflow of this node was not found. Select a workflow again.")
    );
}

#[test]
fn a_sub_workflow_cannot_wait_for_an_approval() {
    let child = graph(
        vec![
            trigger(),
            json!({ "type": "approval", "id": "gate", "name": "Gate", "position": at(), "config": {
                "message": "Check", "role": "approver", "maxRevisions": 0 } }),
            output("end", "ok"),
        ],
        vec![
            edge("e0", "start", "gate"),
            json!({ "id": "e1", "source": "gate", "target": "end", "when": "approved" }),
        ],
    );
    let result = run_with_workflows(
        &parent_graph(json!({})),
        json!({ "text": "x" }),
        vec![("wf-child", child)],
    );
    assert_eq!(
        result.error.as_deref(),
        Some("child: The sub-workflow stopped at an approval node. A sub-workflow cannot wait for an approval.")
    );
}

#[test]
fn a_workflow_that_calls_itself_stops_at_the_depth_limit() {
    let parent = parent_graph(json!({}));
    let result = run_with_workflows(
        &parent,
        json!({ "text": "x" }),
        vec![("wf-child", parent.clone())],
    );
    assert_eq!(result.status, "failed");
    assert!(
        result
            .error
            .as_deref()
            .unwrap()
            .ends_with("A sub-workflow can be at most 3 levels deep."),
        "{:?}",
        result.error
    );
}

#[test]
fn the_tokens_of_a_sub_workflow_count_for_the_parent_run() {
    static MODEL: std::sync::OnceLock<Scripted> = std::sync::OnceLock::new();
    let model = MODEL.get_or_init(|| Scripted::new(vec![Ok("One"), Ok("Two")]));
    let child = graph(
        vec![
            trigger(),
            json!({ "type": "agent", "id": "writer", "name": "Writer", "position": at(), "config": {
                "persona": "generic", "model": "key-1", "instructions": "", "prompt": "{{ $input.text }}",
                "tools": [], "retries": 0, "timeoutMs": 1000, "outputSchema": {}, "fallbacks": [], "writeState": {} } }),
            output("end", "{{ nodes.writer.output.text }}"),
        ],
        vec![edge("e0", "start", "writer"), edge("e1", "writer", "end")],
    );
    let parent = parent_graph(json!({ "items": "{{ $input.names }}", "input": "{{ $item }}" }));
    let mut providers = ProviderMap::new();
    providers.insert("key-1".to_string(), Box::new(model));
    let result = execute_run_with(
        options(&parent, json!({ "names": ["a", "b"] })),
        Hooks {
            providers,
            workflows: [("wf-child".to_string(), child)].into_iter().collect(),
            ..Hooks::default()
        },
    )
    .unwrap();
    assert_eq!(result.error, None);
    assert_eq!(
        result.output,
        Some(json!({ "count": 2, "results": ["One", "Two"] }))
    );
    assert_eq!(result.tokens, 30);
}
