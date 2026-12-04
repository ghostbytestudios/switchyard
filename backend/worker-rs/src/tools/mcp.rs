use std::io::{BufRead, BufReader, Read};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine as _;
use serde_json::{json, Map, Value};
use switchyard_engine::ToolFailure;

use super::http::{prepare, refuse, snippet, transport_failure, Connection, HttpCall, Prepared};
use crate::net::NetPolicy;

pub const MODERN_VERSION: &str = "2026-07-28";
pub const LEGACY_VERSIONS: [&str; 3] = ["2025-11-25", "2025-06-18", "2025-03-26"];
const MAX_REPLY_BYTES: u64 = 4 * 1024 * 1024;
const MAX_TOOLS: usize = 200;
const MODERN_ERRORS: [i64; 3] = [-32020, -32021, -32022];

#[derive(Clone, Debug, PartialEq)]
enum Era {
    Unknown,
    Modern,
    LegacyPending,
    Legacy {
        version: String,
        session: Option<String>,
    },
}

pub struct McpClient {
    net: NetPolicy,
    url: String,
    connection: Option<Connection>,
    era: Mutex<Era>,
    next_id: AtomicU64,
    timeout: Duration,
}

#[derive(Clone, Debug, PartialEq)]
pub struct McpTool {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

struct Reply {
    status: u16,
    session: Option<String>,
    message: Option<Value>,
    text: String,
}

fn is_token(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+.^_`|~-".contains(&b))
}

fn has_annotation(node: &Value) -> bool {
    match node {
        Value::Object(map) => map.contains_key("x-mcp-header") || map.values().any(has_annotation),
        Value::Array(items) => items.iter().any(has_annotation),
        _ => false,
    }
}

type HeaderParam = (Vec<String>, String);

fn scan_schema(
    node: &Value,
    path: &mut Vec<String>,
    out: &mut Vec<HeaderParam>,
) -> Result<(), String> {
    let Value::Object(map) = node else {
        return Ok(());
    };
    if let Some(header) = map.get("x-mcp-header") {
        let name = header.as_str().unwrap_or("");
        if path.is_empty() || !is_token(name) {
            return Err(format!("the x-mcp-header value \"{name}\" is not valid"));
        }
        let kind = map.get("type").and_then(Value::as_str).unwrap_or("");
        if !matches!(kind, "string" | "integer" | "boolean") {
            return Err(format!(
                "the x-mcp-header \"{name}\" is on a parameter that is not a string, an integer or a boolean"
            ));
        }
        if out.iter().any(|(_, n)| n.eq_ignore_ascii_case(name)) {
            return Err(format!("the x-mcp-header \"{name}\" occurs two times"));
        }
        out.push((path.clone(), name.to_string()));
    }
    for (key, value) in map {
        if key == "x-mcp-header" {
            continue;
        }
        if key == "properties" {
            if let Value::Object(properties) = value {
                for (property, schema) in properties {
                    path.push(property.clone());
                    scan_schema(schema, path, out)?;
                    path.pop();
                }
                continue;
            }
        }
        if has_annotation(value) {
            return Err(format!(
                "an x-mcp-header is below \"{key}\", where the client cannot read it"
            ));
        }
    }
    Ok(())
}

pub fn header_params(schema: &Value) -> Result<Vec<HeaderParam>, String> {
    let mut out = Vec::new();
    scan_schema(schema, &mut Vec::new(), &mut out)?;
    Ok(out)
}

pub fn encode_header_value(value: &str) -> String {
    let plain = value
        .bytes()
        .all(|b| (0x21..=0x7e).contains(&b) || b == b' ' || b == b'\t');
    let padded = value.starts_with([' ', '\t']) || value.ends_with([' ', '\t']);
    let sentinel = value.starts_with("=?base64?") && value.ends_with("?=");
    if plain && !padded && !sentinel && !value.is_empty() {
        value.to_string()
    } else {
        format!(
            "=?base64?{}?=",
            base64::engine::general_purpose::STANDARD.encode(value)
        )
    }
}

fn param_headers(schema: &Value, args: &Value) -> Vec<(String, String)> {
    let Ok(params) = header_params(schema) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (path, name) in params {
        let mut current = args;
        let mut found = true;
        for key in &path {
            match current.get(key) {
                Some(next) => current = next,
                None => {
                    found = false;
                    break;
                }
            }
        }
        if !found {
            continue;
        }
        let text = match current {
            Value::String(s) => s.clone(),
            Value::Bool(b) => b.to_string(),
            Value::Number(n) => match (n.as_i64(), n.as_f64()) {
                (Some(i), _) => i.to_string(),
                (None, Some(f)) if f.fract() == 0.0 => format!("{f:.0}"),
                _ => continue,
            },
            _ => continue,
        };
        out.push((format!("Mcp-Param-{name}"), encode_header_value(&text)));
    }
    out
}

fn parse_sse(reader: impl Read, id: u64) -> Option<Value> {
    let mut data = String::new();
    let mut lines = BufReader::new(reader.take(MAX_REPLY_BYTES)).lines();
    loop {
        let line = lines.next()?.ok()?;
        if line.is_empty() {
            if !data.is_empty() {
                if let Ok(message) = serde_json::from_str::<Value>(&data) {
                    let answers = message.get("id").and_then(Value::as_u64) == Some(id)
                        && (message.get("result").is_some() || message.get("error").is_some());
                    if answers {
                        return Some(message);
                    }
                }
                data.clear();
            }
            continue;
        }
        if let Some(rest) = line.strip_prefix("data:") {
            if !data.is_empty() {
                data.push('\n');
            }
            data.push_str(rest.strip_prefix(' ').unwrap_or(rest));
        }
    }
}

fn rpc_error(message: &Value) -> Option<(i64, String)> {
    let error = message.get("error")?;
    Some((
        error.get("code").and_then(Value::as_i64).unwrap_or(0),
        error
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("no message")
            .to_string(),
    ))
}

impl McpClient {
    pub fn new(
        net: NetPolicy,
        url: &str,
        connection: Option<Connection>,
        protocol: Option<&str>,
    ) -> McpClient {
        let era = match protocol {
            Some("modern") => Era::Modern,
            Some("legacy") => Era::LegacyPending,
            _ => Era::Unknown,
        };
        McpClient {
            net,
            url: url.to_string(),
            connection,
            era: Mutex::new(era),
            next_id: AtomicU64::new(1),
            timeout: Duration::from_secs(60),
        }
    }

    pub fn protocol(&self) -> Option<&'static str> {
        match *self.era.lock().unwrap() {
            Era::Modern => Some("modern"),
            Era::Legacy { .. } | Era::LegacyPending => Some("legacy"),
            Era::Unknown => None,
        }
    }

    fn post(
        &self,
        body: &Value,
        mut headers: Vec<(String, String)>,
        id: Option<u64>,
    ) -> Result<Reply, ToolFailure> {
        headers.push((
            "Accept".into(),
            "application/json, text/event-stream".into(),
        ));
        let Prepared {
            request,
            payload,
            host,
        } = prepare(
            self.net,
            HttpCall {
                method: "POST",
                url: &self.url,
                headers,
                body: Some(body),
                timeout: self.timeout,
                connection: self.connection.as_ref(),
            },
        )?;
        let response = match request.send_string(&payload.unwrap_or_default()) {
            Ok(response) | Err(ureq::Error::Status(_, response)) => response,
            Err(ureq::Error::Transport(transport)) => {
                return Err(transport_failure(&host, &transport))
            }
        };
        let status = response.status();
        let session = response.header("mcp-session-id").map(str::to_string);
        let stream = response
            .content_type()
            .eq_ignore_ascii_case("text/event-stream");
        if stream {
            let message = id.and_then(|id| parse_sse(response.into_reader(), id));
            return Ok(Reply {
                status,
                session,
                message,
                text: String::new(),
            });
        }
        let mut raw = Vec::new();
        response
            .into_reader()
            .take(MAX_REPLY_BYTES + 1)
            .read_to_end(&mut raw)
            .map_err(|e| ToolFailure {
                message: format!("The reply of the MCP server did not arrive completely: {e}"),
                retryable: true,
            })?;
        if raw.len() as u64 > MAX_REPLY_BYTES {
            return Err(refuse("The reply of the MCP server is larger than 4 MB."));
        }
        let text = String::from_utf8_lossy(&raw).into_owned();
        Ok(Reply {
            status,
            session,
            message: serde_json::from_str(&text).ok(),
            text,
        })
    }

    fn finish(&self, reply: Reply, method: &str) -> Result<Value, ToolFailure> {
        if let Some(message) = &reply.message {
            if let Some(result) = message.get("result") {
                return Ok(result.clone());
            }
            if let Some((code, text)) = rpc_error(message) {
                return Err(refuse(format!(
                    "The MCP server refused {method} (error {code}): {}",
                    snippet(&text)
                )));
            }
        }
        let detail = snippet(&reply.text);
        Err(ToolFailure {
            message: match (reply.status, detail.is_empty()) {
                (401 | 403, _) => format!(
                    "The MCP server refused the sign-in (HTTP {}). Make sure that the connection is correct.",
                    reply.status
                ),
                (status, true) => format!("The MCP server gave HTTP {status} for {method}."),
                (status, false) => {
                    format!("The MCP server gave HTTP {status} for {method}: {detail}")
                }
            },
            retryable: matches!(reply.status, 408 | 429) || reply.status >= 500,
        })
    }

    fn modern(
        &self,
        method: &str,
        mut params: Map<String, Value>,
        name: Option<&str>,
        extra: &[(String, String)],
    ) -> Result<Reply, ToolFailure> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        params.insert(
            "_meta".into(),
            json!({
                "io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
                "io.modelcontextprotocol/clientInfo": { "name": "switchyard", "version": env!("CARGO_PKG_VERSION") },
                "io.modelcontextprotocol/clientCapabilities": {},
            }),
        );
        let body = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        let mut headers = vec![
            (
                "MCP-Protocol-Version".to_string(),
                MODERN_VERSION.to_string(),
            ),
            ("Mcp-Method".to_string(), method.to_string()),
        ];
        if let Some(name) = name {
            headers.push(("Mcp-Name".to_string(), encode_header_value(name)));
        }
        headers.extend(extra.iter().cloned());
        self.post(&body, headers, Some(id))
    }

    fn initialize(&self) -> Result<(String, Option<String>), ToolFailure> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let body = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "initialize",
            "params": {
                "protocolVersion": LEGACY_VERSIONS[0],
                "capabilities": {},
                "clientInfo": { "name": "switchyard", "version": env!("CARGO_PKG_VERSION") },
            },
        });
        let reply = self.post(&body, Vec::new(), Some(id))?;
        let session = reply.session.clone();
        let result = self.finish(reply, "initialize")?;
        let version = result
            .get("protocolVersion")
            .and_then(Value::as_str)
            .unwrap_or(LEGACY_VERSIONS[0])
            .to_string();
        if !LEGACY_VERSIONS.contains(&version.as_str()) {
            return Err(refuse(format!(
                "The MCP server uses protocol version {version}, which the worker does not support."
            )));
        }
        let mut headers = vec![("MCP-Protocol-Version".to_string(), version.clone())];
        if let Some(session) = &session {
            headers.push(("Mcp-Session-Id".to_string(), session.clone()));
        }
        let note = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
        self.post(&note, headers, None)?;
        Ok((version, session))
    }

    fn legacy(&self, method: &str, params: &Map<String, Value>) -> Result<Value, ToolFailure> {
        for attempt in 0..2 {
            let known = self.era.lock().unwrap().clone();
            let (version, session) = match known {
                Era::Legacy { version, session } => (version, session),
                _ => {
                    let (version, session) = self.initialize()?;
                    *self.era.lock().unwrap() = Era::Legacy {
                        version: version.clone(),
                        session: session.clone(),
                    };
                    (version, session)
                }
            };
            let id = self.next_id.fetch_add(1, Ordering::Relaxed);
            let body = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
            let mut headers = vec![("MCP-Protocol-Version".to_string(), version)];
            if let Some(session) = &session {
                headers.push(("Mcp-Session-Id".to_string(), session.clone()));
            }
            let reply = self.post(&body, headers, Some(id))?;
            if reply.status == 404 && session.is_some() && attempt == 0 {
                *self.era.lock().unwrap() = Era::LegacyPending;
                continue;
            }
            return self.finish(reply, method);
        }
        Err(refuse("The MCP server did not keep a session."))
    }

    fn rpc(
        &self,
        method: &str,
        params: Map<String, Value>,
        name: Option<&str>,
        extra: &[(String, String)],
    ) -> Result<Value, ToolFailure> {
        let era = self.era.lock().unwrap().clone();
        if matches!(era, Era::Unknown | Era::Modern) {
            let reply = self.modern(method, params.clone(), name, extra)?;
            let answered = reply
                .message
                .as_ref()
                .is_some_and(|m| m.get("result").is_some());
            if answered {
                *self.era.lock().unwrap() = Era::Modern;
            }
            if answered || reply.status >= 500 {
                return self.finish(reply, method);
            }
            let code = reply.message.as_ref().and_then(rpc_error).map(|(c, _)| c);
            let offers_legacy = reply
                .message
                .as_ref()
                .and_then(|m| m.pointer("/error/data/supported"))
                .and_then(Value::as_array)
                .is_some_and(|list| {
                    list.iter()
                        .filter_map(Value::as_str)
                        .any(|v| LEGACY_VERSIONS.contains(&v))
                });
            let modern_error = code.is_some_and(|c| MODERN_ERRORS.contains(&c));
            let refused_sign_in = matches!(reply.status, 401 | 403);
            if refused_sign_in || (modern_error && !offers_legacy) || era == Era::Modern {
                return self.finish(reply, method);
            }
            match self.initialize() {
                Ok((version, session)) => {
                    *self.era.lock().unwrap() = Era::Legacy { version, session };
                }
                Err(_) => return self.finish(reply, method),
            }
        }
        self.legacy(method, &params)
    }

    pub fn list_tools(&self) -> Result<Vec<McpTool>, ToolFailure> {
        let mut tools = Vec::new();
        let mut cursor: Option<String> = None;
        for _ in 0..20 {
            let mut params = Map::new();
            if let Some(cursor) = &cursor {
                params.insert("cursor".into(), json!(cursor));
            }
            let result = self.rpc("tools/list", params, None, &[])?;
            for tool in result
                .get("tools")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                let Some(name) = tool.get("name").and_then(Value::as_str) else {
                    continue;
                };
                let input_schema = tool
                    .get("inputSchema")
                    .filter(|s| s.is_object())
                    .cloned()
                    .unwrap_or_else(|| json!({ "type": "object" }));
                if let Err(reason) = header_params(&input_schema) {
                    eprintln!("the MCP tool {name} is not used: {reason}");
                    continue;
                }
                let description = tool
                    .get("description")
                    .or_else(|| tool.get("title"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if tools.len() < MAX_TOOLS && !name.is_empty() && name.len() <= 128 {
                    tools.push(McpTool {
                        name: name.to_string(),
                        description: description.chars().take(1000).collect(),
                        input_schema,
                    });
                }
            }
            cursor = result
                .get("nextCursor")
                .and_then(Value::as_str)
                .filter(|c| !c.is_empty())
                .map(str::to_string);
            if cursor.is_none() {
                break;
            }
        }
        Ok(tools)
    }

    pub fn call_tool(
        &self,
        name: &str,
        args: &Value,
        input_schema: &Value,
    ) -> Result<Value, ToolFailure> {
        let arguments = if args.is_object() {
            args.clone()
        } else {
            json!({})
        };
        let mut params = Map::new();
        params.insert("name".into(), json!(name));
        params.insert("arguments".into(), arguments.clone());
        let extra = param_headers(input_schema, &arguments);
        let result = self.rpc("tools/call", params, Some(name), &extra)?;
        if result.get("resultType").and_then(Value::as_str) == Some("input_required")
            || result.get("inputRequests").is_some()
        {
            return Err(refuse(
                "The MCP tool asks for input from a person. The worker cannot give that input.",
            ));
        }
        let mut texts: Vec<String> = Vec::new();
        for block in result
            .get("content")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            match block.get("type").and_then(Value::as_str) {
                Some("text") => texts.push(
                    block
                        .get("text")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                ),
                Some("resource") => {
                    if let Some(text) = block.pointer("/resource/text").and_then(Value::as_str) {
                        texts.push(text.to_string());
                    }
                }
                Some("resource_link") => {
                    if let Some(uri) = block.get("uri").and_then(Value::as_str) {
                        texts.push(uri.to_string());
                    }
                }
                Some(other) => texts.push(format!("[{other} content]")),
                None => {}
            }
        }
        let text = texts.join("\n");
        if result.get("isError").and_then(Value::as_bool) == Some(true) {
            return Ok(json!({ "isError": true, "text": text }));
        }
        match result.get("structuredContent") {
            Some(structured) if !structured.is_null() => Ok(structured.clone()),
            _ => Ok(json!({ "text": text })),
        }
    }
}

impl Drop for McpClient {
    fn drop(&mut self) {
        let era = self.era.lock().map(|e| e.clone()).unwrap_or(Era::Unknown);
        let Era::Legacy {
            version,
            session: Some(session),
        } = era
        else {
            return;
        };
        let prepared = prepare(
            self.net,
            HttpCall {
                method: "DELETE",
                url: &self.url,
                headers: vec![
                    ("MCP-Protocol-Version".into(), version),
                    ("Mcp-Session-Id".into(), session),
                ],
                body: None,
                timeout: Duration::from_secs(5),
                connection: self.connection.as_ref(),
            },
        );
        if let Ok(prepared) = prepared {
            let _ = prepared.request.call();
        }
    }
}
