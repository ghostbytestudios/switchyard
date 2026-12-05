use std::sync::Mutex;

use serde_json::{json, Value};
use switchyard_engine::code::{MAX_LOG_LINES, MAX_TEXT_CHARS};
use switchyard_engine::executor::{execute_run_with, ExecuteOptions, Hooks, Limits, RunResult};
use switchyard_engine::schema::{ChaosSettings, WorkflowGraph};
use switchyard_engine::{
    ChatMessage, CodeEvent, CodeFailure, CodeLog, CodeRequest, CodeResult, CodeRunner,
    GenerateRequest, Provider, ProviderMap, RetryableErr, StreamEvent, ToolCall,
};

fn at() -> Value {
    json!({ "x": 0, "y": 0 })
}

fn code_graph(retries: u64, error_branch: bool) -> WorkflowGraph {
    let mut edges = vec![
        json!({ "id": "e0", "source": "start", "target": "work" }),
        json!({ "id": "e1", "source": "work", "target": "end" }),
    ];
    if error_branch {
        edges.push(json!({ "id": "e2", "source": "work", "target": "rescue", "when": "error" }));
    }
    serde_json::from_value(json!({
        "nodes": [
            { "type": "trigger", "id": "start", "name": "Start", "position": at(), "config": { "kind": "manual" } },
            { "type": "code", "id": "work", "name": "Work", "position": at(), "config": {
                "language": "python", "code": "def main(ctx):\n    return ctx", "packages": ["langchain==0.3.1"],
                "secrets": [{ "name": "CRM_TOKEN", "kind": "connection", "id": "c1" }, { "name": "LLM_KEY", "kind": "model", "id": "m1" }],
                "retries": retries, "timeoutMs": 30000, "memoryMb": 256, "writeState": { "answer": "{{ output.text }}" } } },
            { "type": "output", "id": "end", "name": "End", "position": at(), "config": { "template": "{{ nodes.work.output.text }} / {{ $state.answer }}" } },
            { "type": "output", "id": "rescue", "name": "Rescue", "position": at(), "config": { "template": "Problem: {{ nodes.work.output.error }}" } }
        ],
        "edges": edges,
        "state": { "answer": null }
    }))
    .unwrap()
}

struct Fake {
    replies: Mutex<Vec<Result<CodeResult, CodeFailure>>>,
    live: Mutex<Vec<CodeEvent>>,
    seen: Mutex<Vec<CodeRequest>>,
}

impl Fake {
    fn new(mut replies: Vec<Result<CodeResult, CodeFailure>>) -> &'static Fake {
        replies.reverse();
        Box::leak(Box::new(Fake {
            replies: Mutex::new(replies),
            live: Mutex::new(Vec::new()),
            seen: Mutex::new(Vec::new()),
        }))
    }

    fn live(
        mut replies: Vec<Result<CodeResult, CodeFailure>>,
        live: Vec<CodeEvent>,
    ) -> &'static Fake {
        replies.reverse();
        Box::leak(Box::new(Fake {
            replies: Mutex::new(replies),
            live: Mutex::new(live),
            seen: Mutex::new(Vec::new()),
        }))
    }
}

impl CodeRunner for &'static Fake {
    fn run(
        &self,
        request: &CodeRequest,
        on_event: &mut dyn FnMut(CodeEvent),
    ) -> Result<CodeResult, CodeFailure> {
        self.seen.lock().unwrap().push(request.clone());
        for event in self.live.lock().unwrap().drain(..) {
            on_event(event);
        }
        self.replies.lock().unwrap().pop().expect("a reply")
    }
}

fn log(stream: &str, text: &str) -> CodeLog {
    CodeLog {
        stream: stream.into(),
        text: text.into(),
    }
}

fn run(graph: &WorkflowGraph, runner: Option<&'static Fake>) -> RunResult {
    execute_run_with(
        ExecuteOptions {
            graph,
            input: json!({ "text": "hello" }),
            vars: json!({ "company_name": "Acme" }),
            snapshot: None,
            approvals: Default::default(),
            seed: 7,
            chaos: serde_json::from_value(
                json!({ "failureRate": 0, "malformedRate": 0, "latencyMs": [0, 0] }),
            )
            .unwrap(),
            limits: Limits::default(),
        },
        Hooks {
            code: runner.map(|r| Box::new(r) as Box<dyn CodeRunner>),
            ..Hooks::default()
        },
    )
    .unwrap()
}

#[test]
fn a_code_node_sends_the_code_and_the_context_to_the_runner() {
    let fake = Fake::new(vec![Ok(CodeResult {
        output: json!({ "text": "HELLO" }),
        logs: vec![log("stdout", "started"), log("stderr", "a warning")],
    })]);
    let result = run(&code_graph(0, false), Some(fake));
    assert_eq!(result.status, "succeeded");
    assert_eq!(result.output, Some(json!("HELLO / HELLO")));

    let seen = fake.seen.lock().unwrap();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].node_id, "work");
    assert_eq!(seen[0].language, "python");
    assert_eq!(seen[0].packages, vec!["langchain==0.3.1".to_string()]);
    assert_eq!(
        seen[0]
            .secrets
            .iter()
            .map(|s| (s.name.as_str(), s.kind.as_str(), s.id.as_str()))
            .collect::<Vec<_>>(),
        vec![
            ("CRM_TOKEN", "connection", "c1"),
            ("LLM_KEY", "model", "m1")
        ]
    );
    assert_eq!(seen[0].timeout_ms, 30000);
    assert_eq!(seen[0].memory_mb, 256);
    assert_eq!(seen[0].context["input"], json!({ "text": "hello" }));
    assert_eq!(seen[0].context["vars"], json!({ "company_name": "Acme" }));
    assert_eq!(seen[0].context["state"], json!({ "answer": null }));
    assert_eq!(
        seen[0].context["nodes"]["start"]["output"],
        json!({ "text": "hello" })
    );
    assert_eq!(seen[0].context.get("$input"), None);

    let logs: Vec<(&str, &str)> = result
        .events
        .iter()
        .filter(|e| e["type"] == "node.log")
        .map(|e| (e["stream"].as_str().unwrap(), e["text"].as_str().unwrap()))
        .collect();
    assert_eq!(logs, vec![("stdout", "started"), ("stderr", "a warning")]);
}

#[test]
fn a_code_node_fails_without_a_runner() {
    let result = run(&code_graph(0, false), None);
    assert_eq!(result.status, "failed");
    assert_eq!(
        result.error.as_deref(),
        Some("Work: Code nodes are not available. The worker has no sandbox service.")
    );
}

#[test]
fn a_code_node_tries_again_only_after_a_failure_that_can_be_tried_again() {
    let fake = Fake::new(vec![
        Err(CodeFailure {
            message: "The sandbox did not start.".into(),
            retryable: true,
            logs: vec![],
        }),
        Ok(CodeResult {
            output: json!({ "text": "ok" }),
            logs: vec![],
        }),
    ]);
    let result = run(&code_graph(1, false), Some(fake));
    assert_eq!(result.status, "succeeded");
    assert_eq!(fake.seen.lock().unwrap().len(), 2);

    let fake = Fake::new(vec![Err(CodeFailure {
        message: "NameError: name 'x' is not defined".into(),
        retryable: false,
        logs: vec![log("stderr", "Traceback (most recent call last):")],
    })]);
    let result = run(&code_graph(3, false), Some(fake));
    assert_eq!(result.status, "failed");
    assert_eq!(
        result.error.as_deref(),
        Some("Work: NameError: name 'x' is not defined")
    );
    assert_eq!(fake.seen.lock().unwrap().len(), 1);
    assert!(result
        .events
        .iter()
        .any(|e| e["type"] == "node.log" && e["text"] == "Traceback (most recent call last):"));
}

#[test]
fn a_failed_code_node_can_take_an_error_branch() {
    let fake = Fake::new(vec![Err(CodeFailure {
        message: "The code ran longer than 30 seconds.".into(),
        retryable: false,
        logs: vec![],
    })]);
    let result = run(&code_graph(0, true), Some(fake));
    assert_eq!(result.status, "succeeded");
    assert_eq!(
        result.output,
        Some(json!("Problem: The code ran longer than 30 seconds."))
    );
}

#[test]
fn long_logs_and_long_streams_are_cut() {
    let mut live: Vec<CodeEvent> = (0..MAX_LOG_LINES + 50)
        .map(|i| CodeEvent::Log(log("stdout", &format!("line {i}"))))
        .collect();
    live.insert(0, CodeEvent::Log(log("stdout", &"x".repeat(5000))));
    live.push(CodeEvent::Text("a".repeat(MAX_TEXT_CHARS - 1)));
    live.push(CodeEvent::Text("bcd".into()));
    live.push(CodeEvent::Text("e".into()));
    let fake = Fake::live(
        vec![Ok(CodeResult {
            output: json!({ "text": "ok" }),
            logs: vec![log("stderr", "a late line")],
        })],
        live,
    );
    let result = run(&code_graph(0, false), Some(fake));
    assert_eq!(result.status, "succeeded");
    let logs: Vec<&str> = result
        .events
        .iter()
        .filter(|e| e["type"] == "node.log")
        .map(|e| e["text"].as_str().unwrap())
        .collect();
    assert_eq!(logs.len(), MAX_LOG_LINES + 1);
    assert_eq!(logs[0].chars().count(), 2001);
    assert_eq!(
        *logs.last().unwrap(),
        "Only the first 200 lines of the log are shown."
    );
    let text: String = result
        .events
        .iter()
        .filter(|e| e["type"] == "node.token")
        .map(|e| e["text"].as_str().unwrap())
        .collect();
    assert_eq!(text.chars().count(), MAX_TEXT_CHARS);
    assert!(text.ends_with("ab"));
}

#[test]
fn code_can_stream_text_and_add_to_the_token_count_of_the_run() {
    let events = || {
        vec![
            CodeEvent::Log(log("stdout", "calling the model")),
            CodeEvent::Text("Hel".into()),
            CodeEvent::Text("lo".into()),
            CodeEvent::Usage {
                input_tokens: 120,
                output_tokens: 30,
            },
            CodeEvent::Usage {
                input_tokens: -5,
                output_tokens: 10,
            },
        ]
    };
    let reply = || {
        vec![Ok(CodeResult {
            output: json!({ "text": "Hello" }),
            logs: vec![],
        })]
    };
    let result = run(&code_graph(0, false), Some(Fake::live(reply(), events())));
    assert_eq!(result.status, "succeeded");
    assert_eq!(result.snapshot.tokens.input, 120);
    assert_eq!(result.snapshot.tokens.output, 40);
    let kinds: Vec<&str> = result
        .events
        .iter()
        .filter(|e| e["nodeId"] == "work")
        .map(|e| e["type"].as_str().unwrap())
        .collect();
    assert_eq!(
        kinds,
        vec![
            "node.started",
            "node.log",
            "node.token",
            "node.token",
            "node.completed"
        ]
    );
    let done = result
        .events
        .iter()
        .find(|e| e["type"] == "run.completed")
        .unwrap();
    assert_eq!(done["tokens"], json!(160));

    let small = execute_run_with(
        ExecuteOptions {
            graph: &code_graph(3, false),
            input: json!({ "text": "hello" }),
            vars: json!({}),
            snapshot: None,
            approvals: Default::default(),
            seed: 7,
            chaos: serde_json::from_value(
                json!({ "failureRate": 0, "malformedRate": 0, "latencyMs": [0, 0] }),
            )
            .unwrap(),
            limits: Limits {
                max_tokens: 100,
                ..Limits::default()
            },
        },
        Hooks {
            code: Some(Box::new(Fake::live(reply(), events())) as Box<dyn CodeRunner>),
            ..Hooks::default()
        },
    )
    .unwrap();
    assert_eq!(small.status, "failed");
    assert_eq!(
        small.error.as_deref(),
        Some("Work: Token budget of 100 exceeded.")
    );
}

#[test]
fn a_code_node_names_the_language_of_its_code() {
    for language in ["javascript", "typescript"] {
        let mut graph = serde_json::to_value(code_graph(0, false)).unwrap();
        graph["nodes"][1]["config"]["language"] = json!(language);
        graph["nodes"][1]["config"]["packages"] = json!(["@langchain/core@^0.3.0"]);
        let graph: WorkflowGraph = serde_json::from_value(graph).unwrap();
        let fake = Fake::new(vec![Ok(CodeResult {
            output: json!({ "text": "ok" }),
            logs: vec![],
        })]);
        assert_eq!(run(&graph, Some(fake)).status, "succeeded");
        let seen = fake.seen.lock().unwrap();
        assert_eq!(seen[0].language, language);
        assert_eq!(seen[0].packages, vec!["@langchain/core@^0.3.0".to_string()]);
    }
}

type SeenTool = (String, String, Option<Value>);

struct Caller {
    tools: Mutex<Vec<Vec<SeenTool>>>,
}

impl Provider for &'static Caller {
    fn generate(
        &self,
        req: &GenerateRequest,
        _chaos: &ChaosSettings,
    ) -> Result<Vec<StreamEvent>, RetryableErr> {
        self.tools.lock().unwrap().push(
            req.tools
                .iter()
                .map(|t| (t.name.clone(), t.description.clone(), t.parameters.clone()))
                .collect(),
        );
        let result = req.messages.iter().rev().find_map(|m| match m {
            ChatMessage::Tool { content, .. } => Some(content.clone()),
            _ => None,
        });
        Ok(match result {
            None => vec![
                StreamEvent::ToolCall(ToolCall {
                    id: "call_1".into(),
                    name: "word_count".into(),
                    args: json!({ "text": "one two three" }),
                }),
                StreamEvent::Done,
            ],
            Some(content) => vec![
                StreamEvent::Text(format!("The tool gave {content}")),
                StreamEvent::Done,
            ],
        })
    }
}

fn tool_graph(edge_to_tool: bool, second_tool: bool) -> Value {
    let tool = |id: &str| {
        json!({ "type": "code", "id": id, "name": "Count words", "position": at(), "config": {
            "language": "python", "code": "def main(ctx):\n    return {'words': len(ctx['input']['text'].split())}",
            "packages": [], "secrets": [{ "name": "CRM_TOKEN", "kind": "connection", "id": "c1" }],
            "tool": { "name": "word_count", "description": "Count the words in a text.",
                      "parameters": { "type": "object", "required": ["text"], "properties": { "text": { "type": "string" } } } },
            "retries": 0, "timeoutMs": 30000, "memoryMb": 256, "writeState": {} } })
    };
    let mut nodes = vec![
        json!({ "type": "trigger", "id": "start", "name": "Start", "position": at(), "config": { "kind": "manual" } }),
        json!({ "type": "agent", "id": "writer", "name": "Writer", "position": at(), "config": {
            "persona": "writer", "instructions": "", "prompt": "{{ $input.text }}", "tools": ["word_count"],
            "model": "fake", "retries": 0, "timeoutMs": 20000, "writeState": {} } }),
        json!({ "type": "output", "id": "end", "name": "End", "position": at(), "config": { "template": "{{ nodes.writer.output.text }}" } }),
        tool("counter"),
    ];
    if second_tool {
        nodes.push(tool("counter_2"));
    }
    let mut edges = vec![
        json!({ "id": "e0", "source": "start", "target": "writer" }),
        json!({ "id": "e1", "source": "writer", "target": "end" }),
    ];
    if edge_to_tool {
        edges.push(json!({ "id": "e2", "source": "start", "target": "counter" }));
    }
    json!({ "nodes": nodes, "edges": edges, "state": {} })
}

fn run_tool_graph(
    graph: Value,
    runner: &'static Fake,
) -> Result<(RunResult, &'static Caller), String> {
    let graph: WorkflowGraph = serde_json::from_value(graph).unwrap();
    let caller: &'static Caller = Box::leak(Box::new(Caller {
        tools: Mutex::new(Vec::new()),
    }));
    let mut providers = ProviderMap::new();
    providers.insert("fake".into(), Box::new(caller) as Box<dyn Provider>);
    execute_run_with(
        ExecuteOptions {
            graph: &graph,
            input: json!({ "text": "hello" }),
            vars: json!({}),
            snapshot: None,
            approvals: Default::default(),
            seed: 7,
            chaos: serde_json::from_value(
                json!({ "failureRate": 0, "malformedRate": 0, "latencyMs": [0, 0] }),
            )
            .unwrap(),
            limits: Limits::default(),
        },
        Hooks {
            providers,
            code: Some(Box::new(runner) as Box<dyn CodeRunner>),
            ..Hooks::default()
        },
    )
    .map(|result| (result, caller))
    .map_err(|error| error.to_string())
}

#[test]
fn an_agent_can_call_a_code_node_as_a_tool() {
    let fake = Fake::live(
        vec![Ok(CodeResult {
            output: json!({ "words": 3 }),
            logs: vec![],
        })],
        vec![
            CodeEvent::Log(log("stdout", "counting")),
            CodeEvent::Text("not shown".into()),
            CodeEvent::Usage {
                input_tokens: 7,
                output_tokens: 1,
            },
        ],
    );
    let (result, caller) = run_tool_graph(tool_graph(false, false), fake).unwrap();
    assert_eq!(result.status, "succeeded", "{:?}", result.error);
    assert_eq!(result.output, Some(json!("The tool gave {\"words\":3}")));

    let seen = fake.seen.lock().unwrap();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].node_id, "counter");
    assert_eq!(seen[0].context["input"], json!({ "text": "one two three" }));
    assert_eq!(seen[0].secrets.len(), 1);
    let tools = caller.tools.lock().unwrap();
    assert_eq!(
        tools[0],
        vec![(
            "word_count".to_string(),
            "Count the words in a text.".to_string(),
            Some(
                json!({ "type": "object", "required": ["text"], "properties": { "text": { "type": "string" } } })
            )
        )]
    );

    let kinds: Vec<(&str, &str)> = result
        .events
        .iter()
        .filter(|e| e.get("nodeId").is_some())
        .map(|e| (e["nodeId"].as_str().unwrap(), e["type"].as_str().unwrap()))
        .collect();
    assert!(kinds.contains(&("writer", "node.tool_call")));
    assert!(kinds.contains(&("writer", "node.log")));
    assert!(kinds.contains(&("writer", "node.tool_result")));
    assert!(kinds.iter().all(|(node, _)| *node != "counter"));
    assert!(!result
        .events
        .iter()
        .any(|e| e["type"] == "node.token" && e["text"] == "not shown"));
    assert_eq!(result.snapshot.tokens.input, 7);
    assert!(result.snapshot.nodes.get("counter").is_none());
}

#[test]
fn a_code_node_that_is_a_tool_has_no_connections_and_a_name_of_its_own() {
    let fake = || Fake::new(vec![]);
    assert_eq!(
        run_tool_graph(tool_graph(true, false), fake())
            .err()
            .unwrap(),
        "The node \"Count words\" is a tool for agents. A tool cannot have connections."
    );
    assert_eq!(
        run_tool_graph(tool_graph(false, true), fake())
            .err()
            .unwrap(),
        "Two code nodes are tools with the same name."
    );
}
