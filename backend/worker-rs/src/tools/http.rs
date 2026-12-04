use std::io::Read;
use std::time::Duration;

use base64::Engine as _;
use serde_json::{json, Map, Value};
use switchyard_engine::ToolFailure;
use url::Url;

use crate::net::NetPolicy;

pub const MAX_RESPONSE_BYTES: u64 = 1024 * 1024;
const METHODS: [&str; 5] = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const BLOCKED_HEADERS: [&str; 4] = ["host", "content-length", "transfer-encoding", "connection"];

#[derive(Clone, Debug)]
pub struct Connection {
    pub name: String,
    pub kind: String,
    pub host: String,
    pub param: Option<String>,
    pub secret: String,
}

pub struct HttpCall<'a> {
    pub method: &'a str,
    pub url: &'a str,
    pub headers: Vec<(String, String)>,
    pub body: Option<&'a Value>,
    pub timeout: Duration,
    pub connection: Option<&'a Connection>,
}

pub fn refuse(message: impl Into<String>) -> ToolFailure {
    ToolFailure {
        message: message.into(),
        retryable: false,
    }
}

fn netloc(url: &Url) -> String {
    let host = url.host_str().unwrap_or("").to_lowercase();
    match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host,
    }
}

fn header_name_ok(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 80
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+.^_`|~-".contains(&b))
}

fn header_value_ok(value: &str) -> bool {
    value.len() <= 8192 && !value.bytes().any(|b| b == b'\r' || b == b'\n' || b == 0)
}

pub fn snippet(text: &str) -> String {
    let flat: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() > 300 {
        let cut: String = flat.chars().take(300).collect();
        format!("{cut}…")
    } else {
        flat
    }
}

fn read_body(response: ureq::Response) -> Result<(Map<String, Value>, Value), ToolFailure> {
    let mut headers = Map::new();
    for name in response.headers_names() {
        if name == "set-cookie" {
            continue;
        }
        if let Some(value) = response.header(&name) {
            headers.insert(name, Value::String(value.to_string()));
        }
    }
    let is_json = response.content_type().to_lowercase().contains("json");
    let mut raw = Vec::new();
    response
        .into_reader()
        .take(MAX_RESPONSE_BYTES + 1)
        .read_to_end(&mut raw)
        .map_err(|e| ToolFailure {
            message: format!("The response did not arrive completely: {e}"),
            retryable: true,
        })?;
    if raw.len() as u64 > MAX_RESPONSE_BYTES {
        return Err(refuse("The response is larger than 1 MB."));
    }
    let text = String::from_utf8_lossy(&raw).into_owned();
    let body = if text.is_empty() {
        Value::Null
    } else if is_json {
        serde_json::from_str(&text).unwrap_or(Value::String(text))
    } else {
        Value::String(text)
    };
    Ok((headers, body))
}

fn apply_connection(
    connection: &Connection,
    url: &mut Url,
    headers: &mut Vec<(String, String)>,
    net: NetPolicy,
) -> Result<(), ToolFailure> {
    let target = netloc(url);
    if target != connection.host {
        return Err(refuse(format!(
            "The connection {} is for {}. This request goes to {}.",
            connection.name, connection.host, target
        )));
    }
    if url.scheme() != "https" && !net.allow_private {
        return Err(refuse(format!(
            "The connection {} sends its secret only on HTTPS.",
            connection.name
        )));
    }
    let param = connection.param.clone().unwrap_or_default();
    let (name, value) = match connection.kind.as_str() {
        "bearer" => (
            "authorization".to_string(),
            format!("Bearer {}", connection.secret),
        ),
        "basic" => {
            let pair = format!("{}:{}", param, connection.secret);
            let encoded = base64::engine::general_purpose::STANDARD.encode(pair);
            ("authorization".to_string(), format!("Basic {encoded}"))
        }
        "header" => (param, connection.secret.clone()),
        "query" => {
            url.query_pairs_mut()
                .append_pair(&param, &connection.secret);
            return Ok(());
        }
        other => {
            return Err(refuse(format!(
                "The connection {} has an unknown type \"{other}\".",
                connection.name
            )))
        }
    };
    if !header_name_ok(&name) || !header_value_ok(&value) {
        return Err(refuse(format!(
            "The connection {} does not make a valid header.",
            connection.name
        )));
    }
    headers.retain(|(k, _)| !k.eq_ignore_ascii_case(&name));
    headers.push((name, value));
    Ok(())
}

pub struct Prepared {
    pub request: ureq::Request,
    pub payload: Option<String>,
    pub host: String,
}

pub fn prepare(net: NetPolicy, call: HttpCall) -> Result<Prepared, ToolFailure> {
    let method = call.method.to_uppercase();
    if !METHODS.contains(&method.as_str()) {
        return Err(refuse(format!(
            "The method \"{}\" is not available.",
            call.method
        )));
    }
    let mut url = Url::parse(call.url.trim())
        .map_err(|_| refuse(format!("\"{}\" is not a valid URL.", snippet(call.url))))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(refuse("The URL must start with http:// or https://."));
    }
    if url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() {
        return Err(refuse(
            "The URL must have a host and no user name or password.",
        ));
    }
    let host = netloc(&url);

    let mut headers: Vec<(String, String)> = Vec::new();
    for (name, value) in call.headers {
        if !header_name_ok(&name) || !header_value_ok(&value) {
            return Err(refuse(format!(
                "The header \"{}\" is not valid.",
                snippet(&name)
            )));
        }
        if BLOCKED_HEADERS.contains(&name.to_lowercase().as_str()) {
            return Err(refuse(format!("A request cannot set the {name} header.")));
        }
        headers.push((name, value));
    }
    if let Some(connection) = call.connection {
        apply_connection(connection, &mut url, &mut headers, net)?;
    }

    let payload = match call.body {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) => Some((text.clone(), "text/plain; charset=utf-8")),
        Some(other) => Some((other.to_string(), "application/json")),
    };
    if let Some((_, kind)) = &payload {
        if !headers
            .iter()
            .any(|(k, _)| k.eq_ignore_ascii_case("content-type"))
        {
            headers.push(("content-type".to_string(), kind.to_string()));
        }
    }

    let redirects = if call.connection.is_some() { 0 } else { 3 };
    let mut request = net
        .agent(redirects)
        .request(&method, url.as_str())
        .timeout(call.timeout);
    for (name, value) in &headers {
        request = request.set(name, value);
    }
    Ok(Prepared {
        request,
        payload: payload.map(|(text, _)| text),
        host,
    })
}

pub fn transport_failure(host: &str, transport: &ureq::Transport) -> ToolFailure {
    let mut parts: Vec<String> = transport
        .message()
        .map(str::to_string)
        .into_iter()
        .collect();
    let mut source = std::error::Error::source(transport);
    while let Some(inner) = source {
        parts.push(inner.to_string());
        source = inner.source();
    }
    if let Some(reason) = parts.iter().find(|p| p.contains("is not a public address")) {
        return refuse(reason.clone());
    }
    let detail = if parts.is_empty() {
        "no details".to_string()
    } else {
        parts.join(": ")
    };
    ToolFailure {
        message: format!(
            "The request to {host} did not complete ({}): {detail}",
            transport.kind()
        ),
        retryable: matches!(
            transport.kind(),
            ureq::ErrorKind::Dns | ureq::ErrorKind::ConnectionFailed | ureq::ErrorKind::Io
        ),
    }
}

pub fn perform(net: NetPolicy, call: HttpCall) -> Result<Value, ToolFailure> {
    let Prepared {
        request,
        payload,
        host,
    } = prepare(net, call)?;
    let sent = match &payload {
        Some(text) => request.send_string(text),
        None => request.call(),
    };

    match sent {
        Ok(response) => {
            let status = response.status();
            if (300..400).contains(&status) {
                return Err(refuse(format!(
                    "HTTP {status} from {host}: the worker does not follow a redirect for this request."
                )));
            }
            let (headers, body) = read_body(response)?;
            Ok(json!({ "status": status, "headers": headers, "body": body }))
        }
        Err(ureq::Error::Status(status, response)) => {
            let detail = read_body(response)
                .map(|(_, body)| match body {
                    Value::Null => String::new(),
                    Value::String(text) => snippet(&text),
                    other => snippet(&other.to_string()),
                })
                .unwrap_or_default();
            let retryable = matches!(status, 408 | 425 | 429) || status >= 500;
            let message = if detail.is_empty() {
                format!("HTTP {status} from {host}")
            } else {
                format!("HTTP {status} from {host}: {detail}")
            };
            Err(ToolFailure { message, retryable })
        }
        Err(ureq::Error::Transport(transport)) => Err(transport_failure(&host, &transport)),
    }
}
