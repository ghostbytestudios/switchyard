use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use std::thread;

use serde_json::{json, Value};
use switchyard_worker::net::NetPolicy;
use switchyard_worker::tools::http::Connection;
use switchyard_worker::tools::mcp::{encode_header_value, header_params, McpClient};

const LOCAL: NetPolicy = NetPolicy {
    allow_private: true,
    demo_external: false,
};

struct Seen {
    method: String,
    head: String,
    body: Value,
}

struct Reply {
    status: u16,
    kind: &'static str,
    session: Option<&'static str>,
    body: String,
}

fn json_reply(status: u16, body: Value) -> Reply {
    Reply {
        status,
        kind: "application/json",
        session: None,
        body: body.to_string(),
    }
}

fn sse_reply(messages: &[Value]) -> Reply {
    let mut body = String::from(": keep-alive\n\n");
    for message in messages {
        body.push_str(&format!("event: message\ndata: {message}\n\n"));
    }
    Reply {
        status: 200,
        kind: "text/event-stream",
        session: None,
        body,
    }
}

struct Server {
    url: String,
    host: String,
    seen: Arc<Mutex<Vec<Seen>>>,
}

fn serve(handler: impl Fn(&Seen) -> Reply + Send + 'static) -> Server {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let host = listener.local_addr().unwrap().to_string();
    let seen: Arc<Mutex<Vec<Seen>>> = Arc::new(Mutex::new(Vec::new()));
    let record = seen.clone();
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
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
            let _ = reader.read_exact(&mut raw);
            let request = Seen {
                method: head.split(' ').next().unwrap_or("").to_string(),
                head: head.to_lowercase(),
                body: serde_json::from_slice(&raw).unwrap_or(Value::Null),
            };
            let reply = handler(&request);
            record.lock().unwrap().push(request);
            let session = reply
                .session
                .map(|s| format!("mcp-session-id: {s}\r\n"))
                .unwrap_or_default();
            let mut out = stream;
            let _ = write!(
                out,
                "HTTP/1.1 {} X\r\ncontent-type: {}\r\ncontent-length: {}\r\n{}connection: close\r\n\r\n{}",
                reply.status,
                reply.kind,
                reply.body.len(),
                session,
                reply.body
            );
        }
    });
    Server {
        url: format!("http://{host}/mcp"),
        host,
        seen,
    }
}

fn rpc_method(seen: &Seen) -> String {
    seen.body["method"].as_str().unwrap_or("").to_string()
}

fn modern_server() -> Server {
    serve(|seen| {
        let id = seen.body["id"].clone();
        if !seen.head.contains("mcp-protocol-version: 2026-07-28") {
            return json_reply(
                400,
                json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32020, "message": "Header mismatch" } }),
            );
        }
        match rpc_method(seen).as_str() {
            "tools/list" if seen.body["params"]["cursor"].is_null() => json_reply(
                200,
                json!({ "jsonrpc": "2.0", "id": id, "result": {
                    "resultType": "complete",
                    "tools": [
                        { "name": "execute_sql", "description": "Run SQL.", "inputSchema": {
                            "type": "object",
                            "properties": {
                                "region": { "type": "string", "x-mcp-header": "Region" },
                                "query": { "type": "string" }
                            } } },
                        { "name": "broken", "description": "An incorrect tool.", "inputSchema": {
                            "type": "object",
                            "properties": { "list": { "type": "array", "items": { "type": "string", "x-mcp-header": "Item" } } } } }
                    ],
                    "nextCursor": "page-2" } }),
            ),
            "tools/list" => json_reply(
                200,
                json!({ "jsonrpc": "2.0", "id": id, "result": {
                    "tools": [{ "name": "get_time", "title": "Time", "inputSchema": { "type": "object" } }] } }),
            ),
            "tools/call" => match seen.body["params"]["name"].as_str() {
                Some("execute_sql") => json_reply(
                    200,
                    json!({ "jsonrpc": "2.0", "id": id, "result": {
                        "resultType": "complete",
                        "content": [{ "type": "text", "text": "{\"rows\":2}" }],
                        "structuredContent": { "rows": 2 } } }),
                ),
                Some("get_time") => json_reply(
                    200,
                    json!({ "jsonrpc": "2.0", "id": id, "result": {
                        "content": [{ "type": "text", "text": "The date is not valid." }], "isError": true } }),
                ),
                Some("ask") => json_reply(
                    200,
                    json!({ "jsonrpc": "2.0", "id": id, "result": {
                        "resultType": "input_required", "inputRequests": { "a": { "method": "elicitation/create" } } } }),
                ),
                _ => json_reply(
                    400,
                    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32602, "message": "Unknown tool" } }),
                ),
            },
            _ => json_reply(
                400,
                json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32022, "message": "Unsupported protocol version",
                    "data": { "supported": ["2026-07-28"] } } }),
            ),
        }
    })
}

#[test]
fn a_modern_server_gets_the_metadata_on_each_request() {
    let server = modern_server();
    let client = McpClient::new(LOCAL, &server.url, None, None);
    let tools = client.list_tools().ok().unwrap();
    let names: Vec<&str> = tools.iter().map(|t| t.name.as_str()).collect();
    assert_eq!(names, vec!["execute_sql", "get_time"]);
    assert_eq!(tools[1].description, "Time");
    assert_eq!(client.protocol(), Some("modern"));

    let args = json!({ "region": "us west", "query": "select 1" });
    let result = client
        .call_tool("execute_sql", &args, &tools[0].input_schema)
        .ok()
        .unwrap();
    assert_eq!(result, json!({ "rows": 2 }));

    let seen = server.seen.lock().unwrap();
    assert_eq!(seen.len(), 3);
    assert!(seen.iter().all(|s| s.method == "POST"));
    assert!(seen[0].head.contains("mcp-method: tools/list"));
    assert!(seen[0]
        .head
        .contains("accept: application/json, text/event-stream"));
    assert_eq!(seen[1].body["params"]["cursor"], "page-2");
    let call = &seen[2];
    assert!(call.head.contains("mcp-method: tools/call"));
    assert!(call.head.contains("mcp-name: execute_sql"));
    assert!(call.head.contains("mcp-param-region: us west"));
    let meta = &call.body["params"]["_meta"];
    assert_eq!(
        meta["io.modelcontextprotocol/protocolVersion"],
        "2026-07-28"
    );
    assert_eq!(
        meta["io.modelcontextprotocol/clientInfo"]["name"],
        "switchyard"
    );
    assert!(meta["io.modelcontextprotocol/clientCapabilities"].is_object());
    assert_eq!(call.body["params"]["arguments"], args);
}

#[test]
fn a_tool_error_goes_back_as_a_result_and_a_request_for_input_fails() {
    let server = modern_server();
    let client = McpClient::new(LOCAL, &server.url, None, Some("modern"));
    let schema = json!({ "type": "object" });
    let failed = client
        .call_tool("get_time", &json!({}), &schema)
        .ok()
        .unwrap();
    assert_eq!(
        failed,
        json!({ "isError": true, "text": "The date is not valid." })
    );
    let input = client.call_tool("ask", &json!({}), &schema).err().unwrap();
    assert!(input.message.contains("input from a person"));
    let unknown = client.call_tool("nope", &json!({}), &schema).err().unwrap();
    assert!(unknown.message.contains("error -32602"));
    assert!(server
        .seen
        .lock()
        .unwrap()
        .iter()
        .all(|s| rpc_method(s) != "initialize"));
}

fn legacy_server() -> Server {
    serve(|seen| {
        let id = seen.body["id"].clone();
        if seen.method == "DELETE" {
            return json_reply(200, json!({}));
        }
        let has_session = seen.head.contains("mcp-session-id: session-1");
        match rpc_method(seen).as_str() {
            "initialize" => Reply {
                session: Some("session-1"),
                ..sse_reply(&[json!({ "jsonrpc": "2.0", "id": id, "result": {
                    "protocolVersion": "2025-06-18", "capabilities": { "tools": {} },
                    "serverInfo": { "name": "old", "version": "1" } } })])
            },
            "notifications/initialized" if has_session => Reply {
                status: 202,
                kind: "text/plain",
                session: None,
                body: String::new(),
            },
            "tools/list" if has_session => sse_reply(&[
                json!({ "jsonrpc": "2.0", "method": "notifications/progress", "params": { "progress": 1 } }),
                json!({ "jsonrpc": "2.0", "id": id, "result": {
                    "tools": [{ "name": "search-docs", "description": "Search the docs.", "inputSchema": { "type": "object" } }] } }),
            ]),
            "tools/call" if has_session => json_reply(
                200,
                json!({ "jsonrpc": "2.0", "id": id, "result": {
                    "content": [{ "type": "text", "text": "first" }, { "type": "text", "text": "second" }] } }),
            ),
            _ => json_reply(
                400,
                json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32000, "message": "Bad Request: Server not initialized" } }),
            ),
        }
    })
}

#[test]
fn an_older_server_gets_the_initialize_handshake_and_a_session() {
    let server = legacy_server();
    let connection = Connection {
        name: "docs".into(),
        kind: "bearer".into(),
        host: server.host.clone(),
        param: None,
        secret: "mcp_token_123456".into(),
    };
    {
        let client = McpClient::new(LOCAL, &server.url, Some(connection), None);
        let tools = client.list_tools().ok().unwrap();
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].name, "search-docs");
        assert_eq!(client.protocol(), Some("legacy"));
        let result = client
            .call_tool("search-docs", &json!({ "q": "x" }), &tools[0].input_schema)
            .ok()
            .unwrap();
        assert_eq!(result, json!({ "text": "first\nsecond" }));
    }
    let seen = server.seen.lock().unwrap();
    let methods: Vec<String> = seen
        .iter()
        .map(|s| {
            if s.method == "DELETE" {
                "DELETE".into()
            } else {
                rpc_method(s)
            }
        })
        .collect();
    assert_eq!(
        methods,
        vec![
            "tools/list",
            "initialize",
            "notifications/initialized",
            "tools/list",
            "tools/call",
            "DELETE"
        ]
    );
    assert!(seen
        .iter()
        .all(|s| s.head.contains("authorization: bearer mcp_token_123456")));
    assert_eq!(seen[1].body["params"]["protocolVersion"], "2025-11-25");
    assert!(seen[3].head.contains("mcp-protocol-version: 2025-06-18"));
    assert!(seen[4].body["params"].get("_meta").is_none());
    assert!(seen[5].head.contains("mcp-session-id: session-1"));
}

#[test]
fn a_refused_sign_in_does_not_start_the_older_handshake() {
    let server = serve(|_| Reply {
        status: 401,
        kind: "text/plain",
        session: None,
        body: "no".into(),
    });
    let client = McpClient::new(LOCAL, &server.url, None, None);
    let err = client.list_tools().err().unwrap();
    assert!(err.message.contains("refused the sign-in (HTTP 401)"));
    assert!(!err.retryable);
    assert_eq!(server.seen.lock().unwrap().len(), 1);
}

#[test]
fn the_default_policy_refuses_a_private_mcp_server() {
    let server = serve(|_| json_reply(200, json!({})));
    let client = McpClient::new(NetPolicy::default(), &server.url, None, None);
    let err = client.list_tools().err().unwrap();
    assert!(err.message.contains("is not a public address"));
    assert!(server.seen.lock().unwrap().is_empty());
}

#[test]
fn header_values_use_the_base64_form_when_plain_text_is_not_safe() {
    assert_eq!(encode_header_value("us-west1"), "us-west1");
    assert_eq!(
        encode_header_value("Hello, 世界"),
        "=?base64?SGVsbG8sIOS4lueVjA==?="
    );
    assert_eq!(encode_header_value(" padded "), "=?base64?IHBhZGRlZCA=?=");
    assert_eq!(
        encode_header_value("line1\nline2"),
        "=?base64?bGluZTEKbGluZTI=?="
    );
    assert_eq!(
        encode_header_value("=?base64?literal?="),
        "=?base64?PT9iYXNlNjQ/bGl0ZXJhbD89?="
    );
}

#[test]
fn header_annotations_follow_the_rules_of_the_specification() {
    let nested = json!({ "type": "object", "properties": {
        "a": { "type": "object", "properties": { "b": { "type": "integer", "x-mcp-header": "Level" } } },
        "items": { "type": "boolean", "x-mcp-header": "Flag" } } });
    let found = header_params(&nested).unwrap();
    assert_eq!(found.len(), 2);
    assert_eq!(
        found[0],
        (vec!["a".to_string(), "b".to_string()], "Level".to_string())
    );
    for bad in [
        json!({ "type": "object", "properties": { "a": { "type": "number", "x-mcp-header": "A" } } }),
        json!({ "type": "object", "properties": { "a": { "type": "string", "x-mcp-header": "" } } }),
        json!({ "type": "object", "properties": { "a": { "type": "string", "x-mcp-header": "bad name" } } }),
        json!({ "type": "object", "properties": {
            "a": { "type": "string", "x-mcp-header": "Same" }, "b": { "type": "string", "x-mcp-header": "same" } } }),
        json!({ "type": "object", "oneOf": [{ "properties": { "a": { "type": "string", "x-mcp-header": "A" } } }] }),
        json!({ "type": "string", "x-mcp-header": "Root" }),
    ] {
        assert!(header_params(&bad).is_err(), "{bad}");
    }
}
