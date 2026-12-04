use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use std::collections::HashMap;
use std::sync::atomic::AtomicBool;

use serde_json::{json, Value};
use switchyard_engine::ToolHost;
use switchyard_worker::net::NetPolicy;
use switchyard_worker::tools::http::{perform, Connection, HttpCall, MAX_RESPONSE_BYTES};
use switchyard_worker::tools::{CustomTool, ToolSet, WorkerTools};

const LOCAL: NetPolicy = NetPolicy {
    allow_private: true,
    demo_external: false,
};

struct Reply {
    status: u16,
    kind: &'static str,
    extra: &'static str,
    body: String,
}

fn reply(status: u16, kind: &'static str, body: &str) -> Reply {
    Reply {
        status,
        kind,
        extra: "",
        body: body.to_string(),
    }
}

struct Server {
    host: String,
    url: String,
    seen: Arc<Mutex<Vec<(String, String)>>>,
}

fn serve(replies: Vec<Reply>) -> Server {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let host = listener.local_addr().unwrap().to_string();
    let seen: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
    let record = seen.clone();
    thread::spawn(move || {
        for r in replies {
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
            record
                .lock()
                .unwrap()
                .push((head, String::from_utf8_lossy(&raw).into_owned()));
            let mut out = stream;
            let _ = write!(
                out,
                "HTTP/1.1 {} X\r\ncontent-type: {}\r\ncontent-length: {}\r\n{}connection: close\r\n\r\n{}",
                r.status,
                r.kind,
                r.body.len(),
                r.extra,
                r.body
            );
        }
    });
    Server {
        url: format!("http://{host}"),
        host,
        seen,
    }
}

fn connection(server: &Server, kind: &str, param: Option<&str>) -> Connection {
    Connection {
        name: "billing_api".into(),
        kind: kind.into(),
        host: server.host.clone(),
        param: param.map(str::to_string),
        secret: "tok_secret_value_123".into(),
    }
}

fn call<'a>(method: &'a str, url: &'a str) -> HttpCall<'a> {
    HttpCall {
        method,
        url,
        headers: Vec::new(),
        body: None,
        timeout: Duration::from_secs(5),
        connection: None,
    }
}

#[test]
fn a_json_post_carries_the_connection_secret_and_parses_the_reply() {
    let server = serve(vec![reply(
        200,
        "application/json",
        r#"{"ok":true,"id":7}"#,
    )]);
    let conn = connection(&server, "bearer", None);
    let url = format!("{}/v1/items?page=2", server.url);
    let body = json!({ "text": "hello" });
    let result = perform(
        LOCAL,
        HttpCall {
            headers: vec![
                ("X-Source".into(), "test".into()),
                ("Authorization".into(), "Bearer from-the-node".into()),
            ],
            body: Some(&body),
            connection: Some(&conn),
            ..call("post", &url)
        },
    )
    .ok()
    .unwrap();
    assert_eq!(result["status"], 200);
    assert_eq!(result["body"], json!({ "ok": true, "id": 7 }));
    assert_eq!(result["headers"]["content-type"], "application/json");
    let seen = server.seen.lock().unwrap();
    let head = seen[0].0.to_lowercase();
    assert!(head.starts_with("post /v1/items?page=2 "));
    assert!(head.contains("authorization: bearer tok_secret_value_123"));
    assert!(!head.contains("from-the-node"));
    assert!(head.contains("x-source: test"));
    assert!(head.contains("content-type: application/json"));
    assert_eq!(serde_json::from_str::<Value>(&seen[0].1).unwrap(), body);
}

#[test]
fn each_connection_type_puts_the_secret_in_its_place() {
    let server = serve(vec![
        reply(200, "text/plain", "one"),
        reply(200, "text/plain", "two"),
        reply(200, "text/plain", "three"),
    ]);
    let url = format!("{}/x?a=1", server.url);
    for (kind, param) in [
        ("header", Some("X-API-Key")),
        ("basic", Some("user")),
        ("query", Some("api_key")),
    ] {
        let conn = connection(&server, kind, param);
        let result = perform(
            LOCAL,
            HttpCall {
                connection: Some(&conn),
                ..call("GET", &url)
            },
        )
        .ok()
        .unwrap();
        assert!(result["body"].is_string());
    }
    let seen = server.seen.lock().unwrap();
    assert!(seen[0]
        .0
        .to_lowercase()
        .contains("x-api-key: tok_secret_value_123"));
    assert!(seen[1]
        .0
        .contains("Basic dXNlcjp0b2tfc2VjcmV0X3ZhbHVlXzEyMw=="));
    assert!(seen[2]
        .0
        .starts_with("GET /x?a=1&api_key=tok_secret_value_123 "));
}

#[test]
fn a_connection_for_one_host_does_not_go_to_a_different_host() {
    let server = serve(vec![]);
    let mut conn = connection(&server, "bearer", None);
    conn.host = "api.example.com".into();
    let url = format!("{}/x", server.url);
    let err = perform(
        LOCAL,
        HttpCall {
            connection: Some(&conn),
            ..call("GET", &url)
        },
    )
    .err()
    .unwrap();
    assert!(err.message.contains("is for api.example.com"));
    assert!(!err.retryable);
    assert!(server.seen.lock().unwrap().is_empty());
}

#[test]
fn a_connection_secret_goes_only_on_https_and_never_through_a_redirect() {
    let server = serve(vec![Reply {
        extra: "location: http://example.com/\r\n",
        ..reply(302, "text/plain", "")
    }]);
    let conn = connection(&server, "bearer", None);
    let url = format!("{}/x", server.url);
    let strict = perform(
        NetPolicy::default(),
        HttpCall {
            connection: Some(&conn),
            ..call("GET", &url)
        },
    )
    .err()
    .unwrap();
    assert!(strict.message.contains("only on HTTPS"));
    let redirected = perform(
        LOCAL,
        HttpCall {
            connection: Some(&conn),
            ..call("GET", &url)
        },
    )
    .err()
    .unwrap();
    assert!(redirected.message.starts_with("HTTP 302"));
    assert_eq!(server.seen.lock().unwrap().len(), 1);
}

#[test]
fn the_default_policy_refuses_a_private_address() {
    let server = serve(vec![]);
    let url = format!("{}/x", server.url);
    let err = perform(NetPolicy::default(), call("GET", &url))
        .err()
        .unwrap();
    assert!(err.message.contains("is not a public address"));
    assert!(!err.retryable);
    let metadata = perform(
        NetPolicy::default(),
        call("GET", "http://169.254.169.254/latest/meta-data/"),
    )
    .err()
    .unwrap();
    assert!(metadata.message.contains("is not a public address"));
    assert!(server.seen.lock().unwrap().is_empty());
}

#[test]
fn an_error_status_fails_the_request_and_only_some_are_retryable() {
    let server = serve(vec![
        reply(404, "application/json", r#"{"error":"no such item"}"#),
        reply(503, "text/plain", "busy"),
        reply(429, "text/plain", ""),
    ]);
    let url = format!("{}/x", server.url);
    let missing = perform(LOCAL, call("GET", &url)).err().unwrap();
    assert_eq!(
        missing.message,
        format!(
            "HTTP 404 from {}: {{\"error\":\"no such item\"}}",
            server.host
        )
    );
    assert!(!missing.retryable);
    let busy = perform(LOCAL, call("GET", &url)).err().unwrap();
    assert!(busy.message.ends_with(": busy"));
    assert!(busy.retryable);
    let limited = perform(LOCAL, call("GET", &url)).err().unwrap();
    assert_eq!(limited.message, format!("HTTP 429 from {}", server.host));
    assert!(limited.retryable);
}

#[test]
fn a_response_that_is_too_large_fails_the_request() {
    let big = "x".repeat(MAX_RESPONSE_BYTES as usize + 10);
    let server = serve(vec![reply(200, "text/plain", &big)]);
    let url = format!("{}/x", server.url);
    let err = perform(LOCAL, call("GET", &url)).err().unwrap();
    assert_eq!(err.message, "The response is larger than 1 MB.");
}

#[test]
fn incorrect_requests_do_not_leave_the_worker() {
    let server = serve(vec![]);
    let url = format!("{}/x", server.url);
    for (method, target, headers) in [
        ("TRACE", url.as_str(), vec![]),
        ("GET", "ftp://example.com/x", vec![]),
        ("GET", "not a url", vec![]),
        ("GET", "https://user:pw@example.com/", vec![]),
        (
            "GET",
            url.as_str(),
            vec![("Host".to_string(), "x".to_string())],
        ),
        (
            "GET",
            url.as_str(),
            vec![("X-A".to_string(), "a\r\nb: c".to_string())],
        ),
    ] {
        let err = perform(
            LOCAL,
            HttpCall {
                headers,
                ..call(method, target)
            },
        )
        .err()
        .unwrap();
        assert!(!err.retryable, "{method} {target}");
    }
    assert!(server.seen.lock().unwrap().is_empty());
}

fn ticket_tool(server: &Server) -> CustomTool {
    CustomTool {
        name: "tickets.create".into(),
        description: "Create a ticket.".into(),
        parameters: json!({ "type": "object", "required": ["title"], "properties": { "title": { "type": "string" } } }),
        method: "POST".into(),
        url: format!(
            "{}/{{{{ $vars.area }}}}/tickets/{{{{ args.queue }}}}?tag={{{{ args.tag }}}}",
            server.url
        ),
        headers: vec![("X-Team".into(), "{{ $vars.team }}".into())],
        body: r#"{"title":"{{ args.title }}","priority":"{{ args.priority }}"}"#.into(),
        connection_id: Some("conn-1".into()),
    }
}

fn tool_host(server: &Server, external: bool) -> WorkerTools {
    let tool = ticket_tool(server);
    WorkerTools::new(
        LOCAL,
        external,
        ToolSet {
            connections: HashMap::from([(
                "conn-1".to_string(),
                connection(server, "bearer", None),
            )]),
            custom: HashMap::from([(tool.name.clone(), tool)]),
            mcp: HashMap::new(),
            vars: json!({ "area": "v2", "team": "support" }),
        },
        Arc::new(AtomicBool::new(false)),
    )
}

#[test]
fn a_custom_tool_fills_its_request_from_the_arguments_of_the_model() {
    let server = serve(vec![reply(201, "application/json", r#"{"id":"T-1"}"#)]);
    let host = tool_host(&server, true);
    let spec = host.spec("tickets.create").unwrap();
    assert_eq!(spec.description, "Create a ticket.");
    assert_eq!(spec.parameters.unwrap()["required"], json!(["title"]));
    assert!(host.spec("tickets.delete").is_none());
    assert!(host.run("tickets.delete", &json!({})).is_none());

    let args = json!({ "title": "A \"quoted\" title", "priority": 2, "queue": "../admin?x=1", "tag": "a b&c" });
    let result = host.run("tickets.create", &args).unwrap().ok().unwrap();
    assert_eq!(result, json!({ "status": 201, "body": { "id": "T-1" } }));
    let dots = host
        .run("tickets.create", &json!({ "title": "x", "queue": ".." }))
        .unwrap()
        .err()
        .unwrap();
    assert!(dots.message.contains("cannot be"));
    let seen = server.seen.lock().unwrap();
    assert_eq!(seen.len(), 1);
    assert!(seen[0]
        .0
        .starts_with("POST /v2/tickets/..%2Fadmin%3Fx%3D1?tag=a%20b%26c "));
    let head = seen[0].0.to_lowercase();
    assert!(head.contains("x-team: support"));
    assert!(head.contains("authorization: bearer tok_secret_value_123"));
    assert_eq!(
        serde_json::from_str::<Value>(&seen[0].1).unwrap(),
        json!({ "title": "A \"quoted\" title", "priority": 2 })
    );
}

#[test]
fn a_workspace_without_external_access_runs_no_custom_tool() {
    let server = serve(vec![]);
    let host = tool_host(&server, false);
    let err = host
        .run("tickets.create", &json!({ "title": "x" }))
        .unwrap()
        .err()
        .unwrap();
    assert!(err.message.contains("External requests are off"));
    assert!(server.seen.lock().unwrap().is_empty());
}
