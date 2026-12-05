use std::io::{BufRead, BufReader, Read, Write};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use switchyard_engine::{
    CodeEvent, CodeFailure, CodeLog, CodeRequest, CodeResult, CodeRunner, CodeSecret,
};
use switchyard_worker::sandbox::{CodeSecrets, HttpRunner, SecretValue};

type Seen = Arc<Mutex<Vec<(String, Value)>>>;

fn runner_server(status: u16, lines: Vec<Value>) -> (String, Seen) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen: Seen = Arc::new(Mutex::new(Vec::new()));
    let record = seen.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut length = 0usize;
            let mut authorization = String::new();
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                    break;
                }
                let lower = line.to_ascii_lowercase();
                if let Some(value) = lower.strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap_or(0);
                }
                if lower.starts_with("authorization:") {
                    authorization = line["authorization:".len()..].trim().to_string();
                }
            }
            let mut body = vec![0u8; length];
            reader.read_exact(&mut body).unwrap();
            record.lock().unwrap().push((
                authorization,
                serde_json::from_slice(&body).unwrap_or(Value::Null),
            ));
            let text: String = lines.iter().map(|line| format!("{line}\n")).collect();
            let _ = write!(
                stream,
                "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
                text.len()
            );
        }
    });
    (format!("http://127.0.0.1:{port}"), seen)
}

fn request() -> CodeRequest {
    CodeRequest {
        node_id: "work".into(),
        language: "python".into(),
        code: "def main(ctx):\n    return 1\n".into(),
        packages: vec!["langchain".into()],
        secrets: vec![],
        context: json!({ "input": { "text": "hi" } }),
        timeout_ms: 5000,
        memory_mb: 256,
    }
}

fn go(
    runner: &HttpRunner,
    request: &CodeRequest,
) -> (Result<CodeResult, CodeFailure>, Vec<CodeEvent>) {
    let mut events = Vec::new();
    let result = runner.run(request, &mut |event| events.push(event));
    (result, events)
}

fn runner(url: &str) -> HttpRunner {
    HttpRunner::new(
        url,
        "token-0123456789abcdef",
        CodeSecrets::new(),
        Arc::new(AtomicBool::new(false)),
    )
}

#[test]
fn the_worker_sends_the_code_to_the_runner_with_its_token() {
    let (url, seen) = runner_server(
        200,
        vec![
            json!({ "type": "log", "stream": "stdout", "text": "hello" }),
            json!({ "type": "ping" }),
            json!({ "type": "text", "text": "Hi" }),
            json!({ "type": "usage", "inputTokens": 9, "outputTokens": 2 }),
            json!({ "type": "result", "ok": true, "output": { "n": 1 }, "retryable": false, "ms": 3 }),
        ],
    );
    let (result, events) = go(&runner(&format!("{url}/")), &request());
    assert_eq!(result.ok().unwrap().output, json!({ "n": 1 }));
    assert_eq!(
        events,
        vec![
            CodeEvent::Log(CodeLog {
                stream: "stdout".into(),
                text: "hello".into()
            }),
            CodeEvent::Text("Hi".into()),
            CodeEvent::Usage {
                input_tokens: 9,
                output_tokens: 2
            },
        ]
    );

    let seen = seen.lock().unwrap();
    assert_eq!(seen[0].0, "Bearer token-0123456789abcdef");
    assert_eq!(seen[0].1["language"], json!("python"));
    assert_eq!(seen[0].1["packages"], json!(["langchain"]));
    assert_eq!(seen[0].1["context"], json!({ "input": { "text": "hi" } }));
    assert_eq!(seen[0].1["timeoutMs"], json!(5000));
    assert_eq!(seen[0].1["memoryMb"], json!(256));
}

#[test]
fn an_error_in_the_code_is_a_failure_that_the_worker_does_not_try_again() {
    let (url, _) = runner_server(
        200,
        vec![
            json!({ "type": "log", "stream": "stderr", "text": "Traceback (most recent call last):" }),
            json!({ "type": "result", "ok": false, "error": "ZeroDivisionError: division by zero", "retryable": false }),
        ],
    );
    let (result, events) = go(&runner(&url), &request());
    let failure = result.err().unwrap();
    assert_eq!(failure.message, "ZeroDivisionError: division by zero");
    assert!(!failure.retryable);
    assert_eq!(events.len(), 1);
}

#[test]
fn a_stream_that_ends_with_no_result_can_be_tried_again_and_a_cancel_stops_the_wait() {
    let (url, _) = runner_server(
        200,
        vec![json!({ "type": "log", "stream": "stdout", "text": "started" })],
    );
    let failure = go(&runner(&url), &request()).0.err().unwrap();
    assert_eq!(
        failure.message,
        "The code runner stopped before it gave a result."
    );
    assert!(failure.retryable);

    let (url, _) = runner_server(
        200,
        vec![
            json!({ "type": "log", "stream": "stdout", "text": "started" }),
            json!({ "type": "ping" }),
            json!({ "type": "result", "ok": true, "output": 1 }),
        ],
    );
    let cancel = Arc::new(AtomicBool::new(false));
    let runner = HttpRunner::new(
        &url,
        "token-0123456789abcdef",
        CodeSecrets::new(),
        cancel.clone(),
    );
    let stopped = runner
        .run(&request(), &mut |_| {
            cancel.store(true, std::sync::atomic::Ordering::Relaxed)
        })
        .err()
        .unwrap();
    assert_eq!(stopped.message, "The run was cancelled.");
    assert!(!stopped.retryable);
}

#[test]
fn a_busy_runner_and_a_runner_that_does_not_answer_can_be_tried_again() {
    let (url, _) = runner_server(429, vec![json!({ "error": "The code runner is busy." })]);
    let busy = runner(&url).run(&request(), &mut |_| {}).err().unwrap();
    assert_eq!(busy.message, "The code runner is busy.");
    assert!(busy.retryable);

    let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = closed.local_addr().unwrap().port();
    drop(closed);
    let gone = runner(&format!("http://127.0.0.1:{port}"))
        .run(&request(), &mut |_| {})
        .err()
        .unwrap();
    assert!(gone.message.starts_with("The code runner did not answer."));
    assert!(gone.retryable);
}

#[test]
fn a_wrong_token_and_a_cancelled_run_are_failures() {
    let (url, seen) = runner_server(401, vec![json!({ "error": "The token is not correct." })]);
    let refused = runner(&url).run(&request(), &mut |_| {}).err().unwrap();
    assert!(refused
        .message
        .starts_with("The code runner refused the token of the worker."));
    assert!(!refused.retryable);

    let cancelled = HttpRunner::new(
        &url,
        "token",
        CodeSecrets::new(),
        Arc::new(AtomicBool::new(true)),
    )
    .run(&request(), &mut |_| {})
    .err()
    .unwrap();
    assert_eq!(cancelled.message, "The run was cancelled.");
    assert_eq!(seen.lock().unwrap().len(), 1);
}

#[test]
fn the_worker_sends_only_the_secrets_that_the_node_names() {
    let (url, seen) = runner_server(
        200,
        vec![json!({ "type": "result", "ok": true, "output": 1, "retryable": false, "ms": 3 })],
    );
    let mut secrets = CodeSecrets::new();
    secrets.insert(
        ("connection".into(), "c1".into()),
        SecretValue {
            value: "crm-token".into(),
            ..SecretValue::default()
        },
    );
    secrets.insert(
        ("model".into(), "m1".into()),
        SecretValue {
            value: "model-key".into(),
            base_url: Some("http://models.internal/v1".into()),
            model: Some("local-model".into()),
        },
    );
    secrets.insert(
        ("connection".into(), "c2".into()),
        SecretValue {
            value: "not-for-this-node".into(),
            ..SecretValue::default()
        },
    );
    let runner = HttpRunner::new(
        &url,
        "token-0123456789abcdef",
        secrets,
        Arc::new(AtomicBool::new(false)),
    );
    let secret = |name: &str, kind: &str, id: &str| CodeSecret {
        name: name.into(),
        kind: kind.into(),
        id: id.into(),
    };
    let mut with_secrets = request();
    with_secrets.secrets = vec![
        secret("CRM_TOKEN", "connection", "c1"),
        secret("LLM_KEY", "model", "m1"),
    ];
    assert!(runner.run(&with_secrets, &mut |_| {}).is_ok());
    assert_eq!(
        seen.lock().unwrap()[0].1["env"],
        json!({
            "CRM_TOKEN": "crm-token",
            "LLM_KEY": "model-key",
            "LLM_KEY_BASE_URL": "http://models.internal/v1",
            "LLM_KEY_MODEL": "local-model"
        })
    );

    let mut missing = request();
    missing.secrets = vec![secret("OTHER", "connection", "c9")];
    let failure = runner.run(&missing, &mut |_| {}).err().unwrap();
    assert!(!failure.retryable);
    assert_eq!(
        failure.message,
        "The secret OTHER is not available. Select its connection again in the node."
    );
    assert_eq!(seen.lock().unwrap().len(), 1);
}
