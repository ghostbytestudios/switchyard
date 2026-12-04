use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::thread;

use serde_json::{json, Value};
use switchyard_engine::{
    ChaosSettings, ChatMessage, GenerateRequest, Provider, StreamEvent, ToolSpec,
};
use switchyard_worker::net::NetPolicy;
use switchyard_worker::providers::{build, ByokOptions};

const LOCAL: NetPolicy = NetPolicy {
    allow_private: true,
    demo_external: false,
};

struct Seen {
    head: String,
    body: Value,
}

struct FakeServer {
    url: String,
    seen: Arc<Mutex<Vec<Seen>>>,
}

fn serve(replies: Vec<(u16, String)>) -> FakeServer {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let seen: Arc<Mutex<Vec<Seen>>> = Arc::new(Mutex::new(Vec::new()));
    let record = seen.clone();
    thread::spawn(move || {
        for (status, reply) in replies {
            let Ok((stream, _)) = listener.accept() else {
                return;
            };
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut head = String::new();
            let mut length = 0usize;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                    break;
                }
                if let Some(value) = line.to_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap_or(0);
                }
                head.push_str(&line);
            }
            let mut raw = vec![0u8; length];
            reader.read_exact(&mut raw).unwrap();
            record.lock().unwrap().push(Seen {
                head,
                body: serde_json::from_slice(&raw).unwrap_or(Value::Null),
            });
            let kind = if status == 200 {
                "text/event-stream"
            } else {
                "application/json"
            };
            let mut stream = stream;
            let _ = write!(
                stream,
                "HTTP/1.1 {status} X\r\ncontent-type: {kind}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{reply}",
                reply.len()
            );
        }
    });
    FakeServer { url, seen }
}

fn sse(chunks: &[Value]) -> String {
    let mut out = String::new();
    for chunk in chunks {
        out.push_str(&format!("data: {chunk}\n\n"));
    }
    out
}

fn chaos() -> ChaosSettings {
    serde_json::from_str(r#"{"failureRate":0,"malformedRate":0,"latencyMs":[0,0]}"#).unwrap()
}

fn generate(provider: &dyn Provider, tools: &[ToolSpec]) -> Vec<StreamEvent> {
    let messages = vec![ChatMessage::User {
        content: "hello".into(),
    }];
    generate_with(provider, &messages, tools)
}

fn generate_with(
    provider: &dyn Provider,
    messages: &[ChatMessage],
    tools: &[ToolSpec],
) -> Vec<StreamEvent> {
    provider
        .generate(
            &GenerateRequest {
                persona: "generic",
                system: "be short".into(),
                messages,
                tools,
                model: "",
                temperature: None,
                max_output_tokens: None,
                output_schema: None,
                seed: 1,
            },
            &chaos(),
        )
        .map_err(|e| e.message)
        .unwrap()
}

fn text_of(events: &[StreamEvent]) -> String {
    events
        .iter()
        .filter_map(|e| match e {
            StreamEvent::Text(t) => Some(t.as_str()),
            _ => None,
        })
        .collect()
}

fn usage_of(events: &[StreamEvent]) -> Option<(i64, i64)> {
    events.iter().find_map(|e| match e {
        StreamEvent::Usage {
            input_tokens,
            output_tokens,
        } => Some((*input_tokens, *output_tokens)),
        _ => None,
    })
}

fn openai_stream() -> String {
    let mut body = sse(&[
        json!({ "choices": [{ "delta": { "content": "Hel" } }] }),
        json!({ "choices": [{ "delta": { "content": "lo" } }] }),
        json!({ "choices": [{ "delta": { "tool_calls": [{ "index": 0, "id": "call_1", "function": { "name": "kb_search", "arguments": "{\"query\":" } }] } }] }),
        json!({ "choices": [{ "delta": { "tool_calls": [{ "index": 0, "function": { "arguments": "\"login\"}" } }] } }] }),
        json!({ "choices": [], "usage": { "prompt_tokens": 12, "completion_tokens": 5 } }),
    ]);
    body.push_str("data: [DONE]\n\n");
    body
}

#[test]
fn a_compatible_provider_sends_the_openai_wire_format() {
    let server = serve(vec![(200, openai_stream())]);
    let provider = build(
        "groq",
        "gsk_test_key".into(),
        "llama-3.3-70b-versatile",
        ByokOptions {
            base_url: Some(format!("{}/openai/v1/", server.url)),
            net: LOCAL,
        },
        Arc::new(AtomicBool::new(false)),
    )
    .unwrap();
    let tools = vec![ToolSpec {
        name: "kb.search".into(),
        description: "Search".into(),
        parameters: Some(json!({ "type": "object", "required": ["query"] })),
    }];
    let events = generate(provider.as_ref(), &tools);

    assert_eq!(text_of(&events), "Hello");
    assert_eq!(usage_of(&events), Some((12, 5)));
    let call = events
        .iter()
        .find_map(|e| match e {
            StreamEvent::ToolCall(c) => Some(c.clone()),
            _ => None,
        })
        .unwrap();
    assert_eq!(call.name, "kb.search");
    assert_eq!(call.args, json!({ "query": "login" }));

    let seen = server.seen.lock().unwrap();
    assert!(seen[0]
        .head
        .starts_with("POST /openai/v1/chat/completions "));
    assert!(seen[0]
        .head
        .to_lowercase()
        .contains("authorization: bearer gsk_test_key"));
    assert_eq!(seen[0].body["model"], "llama-3.3-70b-versatile");
    assert_eq!(seen[0].body["messages"][0]["role"], "system");
    assert_eq!(seen[0].body["tools"][0]["function"]["name"], "kb_search");
    assert_eq!(
        seen[0].body["tools"][0]["function"]["parameters"]["required"][0],
        "query"
    );
}

#[test]
fn a_server_that_refuses_stream_options_gets_a_second_request_without_it() {
    let refusal = json!({ "detail": "extra field stream_options is not permitted" }).to_string();
    let server = serve(vec![(422, refusal), (200, openai_stream())]);
    let provider = build(
        "custom",
        "any".into(),
        "local-model",
        ByokOptions {
            base_url: Some(server.url.clone()),
            net: LOCAL,
        },
        Arc::new(AtomicBool::new(false)),
    )
    .unwrap();
    let events = generate(provider.as_ref(), &[]);

    assert_eq!(text_of(&events), "Hello");
    let seen = server.seen.lock().unwrap();
    assert_eq!(seen.len(), 2);
    assert!(seen[0].body.get("stream_options").is_some());
    assert!(seen[1].body.get("stream_options").is_none());
}

#[test]
fn a_compatible_provider_needs_a_base_url_and_a_model() {
    let cancel = Arc::new(AtomicBool::new(false));
    let no_url = build(
        "mistral",
        "k".into(),
        "mistral-large-latest",
        ByokOptions {
            base_url: None,
            net: LOCAL,
        },
        cancel.clone(),
    );
    assert!(no_url.err().unwrap().to_string().contains("no base URL"));
    let no_model = build(
        "mistral",
        "k".into(),
        " ",
        ByokOptions {
            base_url: Some("https://api.mistral.ai/v1".into()),
            net: LOCAL,
        },
        cancel,
    );
    assert!(no_model
        .err()
        .unwrap()
        .to_string()
        .contains("no model name"));
}

fn anthropic_stream() -> String {
    sse(&[
        json!({ "type": "message_start", "message": { "usage": { "input_tokens": 9 } } }),
        json!({ "type": "content_block_start", "index": 0, "content_block": { "type": "text" } }),
        json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "Hi" } }),
        json!({ "type": "content_block_stop", "index": 0 }),
        json!({ "type": "content_block_start", "index": 1, "content_block": { "type": "tool_use", "id": "toolu_1", "name": "kb_search" } }),
        json!({ "type": "content_block_delta", "index": 1, "delta": { "type": "input_json_delta", "partial_json": "{\"query\":\"2fa\"}" } }),
        json!({ "type": "content_block_stop", "index": 1 }),
        json!({ "type": "message_delta", "usage": { "output_tokens": 4 } }),
    ])
}

#[test]
fn the_anthropic_adapter_sends_safe_tool_names_and_returns_the_real_names() {
    let server = serve(vec![(200, anthropic_stream())]);
    let provider = build(
        "anthropic",
        "sk-ant-test".into(),
        "",
        ByokOptions {
            base_url: Some(server.url.clone()),
            net: LOCAL,
        },
        Arc::new(AtomicBool::new(false)),
    )
    .unwrap();
    let tools = vec![ToolSpec {
        name: "kb.search".into(),
        description: "Search".into(),
        parameters: Some(json!({ "type": "object", "required": ["query"] })),
    }];
    let events = generate(provider.as_ref(), &tools);

    assert_eq!(text_of(&events), "Hi");
    assert_eq!(usage_of(&events), Some((9, 4)));
    let call = events
        .iter()
        .find_map(|e| match e {
            StreamEvent::ToolCall(c) => Some(c.clone()),
            _ => None,
        })
        .unwrap();
    assert_eq!(call.name, "kb.search");
    assert_eq!(call.args, json!({ "query": "2fa" }));

    let seen = server.seen.lock().unwrap();
    assert!(seen[0].head.starts_with("POST /v1/messages "));
    assert_eq!(seen[0].body["tools"][0]["name"], "kb_search");
    assert_eq!(
        seen[0].body["tools"][0]["input_schema"]["required"][0],
        "query"
    );
    assert_eq!(seen[0].body["system"], "be short");
}

#[test]
fn the_gemini_adapter_calls_a_tool_and_returns_the_thought_signature() {
    let first = sse(&[
        json!({ "candidates": [{ "content": { "role": "model", "parts": [{ "text": "plan", "thought": true }, { "text": "Look" }] } }] }),
        json!({
            "candidates": [{ "content": { "role": "model", "parts": [{ "functionCall": { "name": "kb_search", "args": { "query": "2fa" } }, "thoughtSignature": "sig-1" }] }, "finishReason": "STOP" }],
            "usageMetadata": { "promptTokenCount": 20, "candidatesTokenCount": 6, "thoughtsTokenCount": 3 },
        }),
    ]);
    let second = sse(&[json!({
        "candidates": [{ "content": { "role": "model", "parts": [{ "text": "Done" }] }, "finishReason": "STOP" }],
        "usageMetadata": { "promptTokenCount": 30, "candidatesTokenCount": 2 },
    })]);
    let server = serve(vec![(200, first), (200, second)]);
    let provider = build(
        "gemini",
        "AIza-test".into(),
        "gemini-3.8-flash",
        ByokOptions {
            base_url: Some(server.url.clone()),
            net: LOCAL,
        },
        Arc::new(AtomicBool::new(false)),
    )
    .unwrap();
    let tools = vec![ToolSpec {
        name: "kb.search".into(),
        description: "Search".into(),
        parameters: Some(json!({ "type": "object", "required": ["query"] })),
    }];

    let events = generate(provider.as_ref(), &tools);
    assert_eq!(text_of(&events), "Look");
    assert_eq!(usage_of(&events), Some((20, 9)));
    let call = events
        .iter()
        .find_map(|e| match e {
            StreamEvent::ToolCall(c) => Some(c.clone()),
            _ => None,
        })
        .unwrap();
    assert_eq!(call.name, "kb.search");

    let messages = vec![
        ChatMessage::User {
            content: "hello".into(),
        },
        ChatMessage::Assistant {
            content: "Look".into(),
            tool_calls: vec![call.clone()],
        },
        ChatMessage::Tool {
            content: json!({ "results": [] }).to_string(),
            tool_call_id: call.id.clone(),
        },
    ];
    let events = generate_with(provider.as_ref(), &messages, &tools);
    assert_eq!(text_of(&events), "Done");

    let seen = server.seen.lock().unwrap();
    assert!(seen[0]
        .head
        .starts_with("POST /v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse "));
    assert!(seen[0]
        .head
        .to_lowercase()
        .contains("x-goog-api-key: aiza-test"));
    assert_eq!(
        seen[0].body["systemInstruction"]["parts"][0]["text"],
        "be short"
    );
    assert_eq!(
        seen[0].body["tools"][0]["functionDeclarations"][0]["name"],
        "kb_search"
    );
    assert_eq!(
        seen[0].body["tools"][0]["functionDeclarations"][0]["parametersJsonSchema"]["required"][0],
        "query"
    );
    let model_turn = &seen[1].body["contents"][1];
    assert_eq!(model_turn["role"], "model");
    assert_eq!(model_turn["parts"][1]["functionCall"]["name"], "kb_search");
    assert_eq!(model_turn["parts"][1]["thoughtSignature"], "sig-1");
    let tool_turn = &seen[1].body["contents"][2];
    assert_eq!(tool_turn["role"], "user");
    assert_eq!(
        tool_turn["parts"][0]["functionResponse"]["name"],
        "kb_search"
    );
    assert_eq!(
        tool_turn["parts"][0]["functionResponse"]["response"],
        json!({ "results": [] })
    );
}

#[test]
fn the_model_name_of_the_request_replaces_the_model_of_the_key() {
    let server = serve(vec![(200, openai_stream())]);
    let provider = build(
        "openrouter",
        "sk-or-test".into(),
        "key-model",
        ByokOptions {
            base_url: Some(server.url.clone()),
            net: LOCAL,
        },
        Arc::new(AtomicBool::new(false)),
    )
    .unwrap();
    let messages = vec![ChatMessage::User {
        content: "hello".into(),
    }];
    provider
        .generate(
            &GenerateRequest {
                persona: "generic",
                system: String::new(),
                messages: &messages,
                tools: &[],
                model: " node-model ",
                temperature: None,
                max_output_tokens: None,
                output_schema: None,
                seed: 1,
            },
            &chaos(),
        )
        .map_err(|e| e.message)
        .unwrap();
    let seen = server.seen.lock().unwrap();
    assert_eq!(seen[0].body["model"], "node-model");
}

fn settings_body(provider: &str, key_model: &str, reply: String) -> Value {
    let server = serve(vec![(200, reply)]);
    let provider = build(
        provider,
        "key-for-test".into(),
        key_model,
        ByokOptions {
            base_url: Some(server.url.clone()),
            net: LOCAL,
        },
        Arc::new(AtomicBool::new(false)),
    )
    .unwrap();
    let messages = vec![ChatMessage::User {
        content: "hello".into(),
    }];
    provider
        .generate(
            &GenerateRequest {
                persona: "generic",
                system: String::new(),
                messages: &messages,
                tools: &[],
                model: "",
                temperature: Some(1.5),
                max_output_tokens: Some(256),
                output_schema: None,
                seed: 1,
            },
            &chaos(),
        )
        .map_err(|e| e.message)
        .unwrap();
    let seen = server.seen.lock().unwrap();
    seen[0].body.clone()
}

#[test]
fn each_adapter_sends_the_temperature_and_the_output_token_limit() {
    let openai = settings_body("openai", "", openai_stream());
    assert_eq!(openai["temperature"], 1.5);
    assert_eq!(openai["max_completion_tokens"], 256);
    assert!(openai.get("max_tokens").is_none());

    let compatible = settings_body("groq", "llama", openai_stream());
    assert_eq!(compatible["temperature"], 1.5);
    assert_eq!(compatible["max_tokens"], 256);

    let anthropic = settings_body("anthropic", "", anthropic_stream());
    assert_eq!(anthropic["temperature"], 1.0);
    assert_eq!(anthropic["max_tokens"], 256);

    let gemini = settings_body("gemini", "gemini-3.8-flash", String::new());
    assert_eq!(gemini["generationConfig"]["temperature"], 1.5);
    assert_eq!(gemini["generationConfig"]["maxOutputTokens"], 256);
}

#[test]
fn an_adapter_sends_no_setting_that_the_node_does_not_have() {
    let server = serve(vec![(200, openai_stream())]);
    let provider = build(
        "openai",
        "sk-test".into(),
        "",
        ByokOptions {
            base_url: Some(server.url.clone()),
            net: LOCAL,
        },
        Arc::new(AtomicBool::new(false)),
    )
    .unwrap();
    generate(provider.as_ref(), &[]);
    let seen = server.seen.lock().unwrap();
    assert!(seen[0].body.get("temperature").is_none());
    assert!(seen[0].body.get("max_completion_tokens").is_none());
    assert_eq!(seen[0].body["model"], "gpt-4o");
}

fn schema_bodies(provider: &str, key_model: &str, replies: Vec<(u16, String)>) -> Vec<Value> {
    let server = serve(replies);
    let provider = build(
        provider,
        "key-for-test".into(),
        key_model,
        ByokOptions {
            base_url: Some(server.url.clone()),
            net: LOCAL,
        },
        Arc::new(AtomicBool::new(false)),
    )
    .unwrap();
    let messages = vec![ChatMessage::User {
        content: "hello".into(),
    }];
    let schema = json!({ "type": "object", "required": ["category"] });
    provider
        .generate(
            &GenerateRequest {
                persona: "generic",
                system: String::new(),
                messages: &messages,
                tools: &[],
                model: "",
                temperature: None,
                max_output_tokens: None,
                output_schema: Some(&schema),
                seed: 1,
            },
            &chaos(),
        )
        .map_err(|e| e.message)
        .unwrap();
    let seen = server.seen.lock().unwrap();
    seen.iter().map(|s| s.body.clone()).collect()
}

#[test]
fn an_output_schema_goes_to_the_provider_in_its_format() {
    let openai = schema_bodies("openai", "", vec![(200, openai_stream())]);
    assert_eq!(openai[0]["response_format"]["type"], "json_schema");
    assert_eq!(
        openai[0]["response_format"]["json_schema"]["schema"]["required"][0],
        "category"
    );

    let gemini = schema_bodies("gemini", "gemini-3.8-flash", vec![(200, String::new())]);
    assert_eq!(
        gemini[0]["generationConfig"]["responseMimeType"],
        "application/json"
    );
}

#[test]
fn a_server_that_refuses_response_format_gets_a_request_without_it() {
    let refusal = json!({ "error": { "message": "response_format json_schema is not supported" } })
        .to_string();
    let bodies = schema_bodies(
        "custom",
        "local-model",
        vec![(400, refusal), (200, openai_stream())],
    );
    assert_eq!(bodies.len(), 2);
    assert!(bodies[0].get("response_format").is_some());
    assert!(bodies[1].get("response_format").is_none());
    assert!(bodies[1].get("stream_options").is_some());
}
