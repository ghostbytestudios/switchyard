pub mod http;
pub mod mcp;

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{anyhow, Result};
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use serde_json::{json, Value};
use switchyard_engine::template::{lookup, render, resolve_body, resolve_string};
use switchyard_engine::tools::is_builtin;
use switchyard_engine::{ToolFailure, ToolHost, ToolSpec, WorkflowGraph, WorkflowNode, HTTP_TOOL};
use switchyard_keyvault::{load_private_key, open, SealedSecret};

use crate::db::{begin_tenant, Db};
use crate::net::NetPolicy;
use http::{perform, Connection, HttpCall};
use mcp::{McpClient, McpTool};

const EXTERNAL_OFF: &str =
    "External requests are off in the demo workspace. Use your own workspace for this node.";

const URL_VALUE: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');

#[derive(Clone, Debug)]
pub struct CustomTool {
    pub name: String,
    pub description: String,
    pub parameters: Value,
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: String,
    pub connection_id: Option<String>,
}

#[derive(Clone, Debug)]
pub struct McpServer {
    pub url: String,
    pub connection_id: Option<String>,
    pub protocol: Option<String>,
    pub tools: Vec<McpTool>,
}

pub fn mcp_tools_from(stored: &Value) -> Vec<McpTool> {
    stored
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|tool| {
            Some(McpTool {
                name: tool.get("name")?.as_str()?.to_string(),
                description: tool
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                input_schema: tool
                    .get("inputSchema")
                    .cloned()
                    .unwrap_or_else(|| json!({ "type": "object" })),
            })
        })
        .collect()
}

#[derive(Default)]
pub struct ToolSet {
    pub connections: HashMap<String, Connection>,
    pub custom: HashMap<String, CustomTool>,
    pub mcp: HashMap<String, McpServer>,
    pub vars: Value,
}

pub struct WorkerTools {
    net: NetPolicy,
    external: bool,
    connections: HashMap<String, Connection>,
    custom: HashMap<String, CustomTool>,
    mcp: HashMap<String, McpServer>,
    clients: Mutex<HashMap<String, Arc<McpClient>>>,
    vars: Value,
    cancel: Arc<AtomicBool>,
}

fn text_of(value: Option<Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s,
        Some(other) => other.to_string(),
    }
}

fn refuse(message: impl Into<String>) -> ToolFailure {
    ToolFailure {
        message: message.into(),
        retryable: false,
    }
}

impl WorkerTools {
    pub fn new(
        net: NetPolicy,
        external: bool,
        set: ToolSet,
        cancel: Arc<AtomicBool>,
    ) -> WorkerTools {
        WorkerTools {
            net,
            external,
            connections: set.connections,
            custom: set.custom,
            mcp: set.mcp,
            clients: Mutex::new(HashMap::new()),
            vars: set.vars,
            cancel,
        }
    }

    pub fn external(&self) -> bool {
        self.external
    }

    fn mcp_tool(&self, name: &str) -> Option<(&str, &McpServer, &McpTool)> {
        let (server_name, tool_name) = name.split_once('.')?;
        let (key, server) = self.mcp.get_key_value(server_name)?;
        let tool = server.tools.iter().find(|t| t.name == tool_name)?;
        Some((key.as_str(), server, tool))
    }

    fn mcp_request(
        &self,
        key: &str,
        server: &McpServer,
        tool: &McpTool,
        args: &Value,
    ) -> Result<Value, ToolFailure> {
        self.check()?;
        let known = self.clients.lock().unwrap().get(key).cloned();
        let client = match known {
            Some(client) => client,
            None => {
                let connection = self.connection(server.connection_id.as_deref())?.cloned();
                let client = Arc::new(McpClient::new(
                    self.net,
                    &server.url,
                    connection,
                    server.protocol.as_deref(),
                ));
                self.clients
                    .lock()
                    .unwrap()
                    .insert(key.to_string(), client.clone());
                client
            }
        };
        client.call_tool(&tool.name, args, &tool.input_schema)
    }

    fn custom_request(&self, tool: &CustomTool, args: &Value) -> Result<Value, ToolFailure> {
        self.check()?;
        let scope = json!({ "args": args, "$vars": self.vars });
        let dots = std::cell::Cell::new(false);
        let url = render(&tool.url, &|path| {
            let value = text_of(lookup(&scope, path));
            if path.starts_with("args.") {
                dots.set(dots.get() || value == "." || value == "..");
                utf8_percent_encode(&value, URL_VALUE).to_string()
            } else {
                value
            }
        });
        if dots.get() {
            return Err(refuse(
                "An argument that goes into the URL cannot be \".\" or \"..\".",
            ));
        }
        let headers = tool
            .headers
            .iter()
            .map(|(name, tpl)| (name.clone(), resolve_string(tpl, &scope)))
            .collect();
        let body = resolve_body(&tool.body, &scope);
        let reply = perform(
            self.net,
            HttpCall {
                method: &tool.method,
                url: &url,
                headers,
                body: body.as_ref(),
                timeout: Duration::from_secs(20),
                connection: self.connection(tool.connection_id.as_deref())?,
            },
        )?;
        Ok(json!({ "status": reply["status"], "body": reply["body"] }))
    }

    fn check(&self) -> Result<(), ToolFailure> {
        if !self.external {
            return Err(refuse(EXTERNAL_OFF));
        }
        if self.cancel.load(Ordering::Relaxed) {
            return Err(refuse("The run was cancelled."));
        }
        Ok(())
    }

    fn connection(&self, id: Option<&str>) -> Result<Option<&Connection>, ToolFailure> {
        match id {
            None | Some("") => Ok(None),
            Some(id) => self.connections.get(id).map(Some).ok_or_else(|| {
                refuse("The connection of this request does not exist in the workspace.")
            }),
        }
    }

    fn http_request(&self, args: &Value) -> Result<Value, ToolFailure> {
        self.check()?;
        let headers = args
            .get("headers")
            .and_then(Value::as_object)
            .map(|map| {
                map.iter()
                    .map(|(k, v)| {
                        let value = match v {
                            Value::String(s) => s.clone(),
                            other => other.to_string(),
                        };
                        (k.clone(), value)
                    })
                    .collect()
            })
            .unwrap_or_default();
        let timeout = args
            .get("timeoutMs")
            .and_then(Value::as_u64)
            .unwrap_or(20_000)
            .clamp(100, 120_000);
        perform(
            self.net,
            HttpCall {
                method: args.get("method").and_then(Value::as_str).unwrap_or("GET"),
                url: args.get("url").and_then(Value::as_str).unwrap_or(""),
                headers,
                body: args.get("body"),
                timeout: Duration::from_millis(timeout),
                connection: self.connection(args.get("connectionId").and_then(Value::as_str))?,
            },
        )
    }
}

impl ToolHost for WorkerTools {
    fn spec(&self, name: &str) -> Option<ToolSpec> {
        if name == HTTP_TOOL {
            return Some(ToolSpec {
                name: name.to_string(),
                description: "Send an HTTP request.".into(),
                parameters: None,
            });
        }
        if let Some(tool) = self.custom.get(name) {
            return Some(ToolSpec {
                name: tool.name.clone(),
                description: tool.description.clone(),
                parameters: Some(tool.parameters.clone()),
            });
        }
        self.mcp_tool(name).map(|(_, _, tool)| ToolSpec {
            name: name.to_string(),
            description: tool.description.clone(),
            parameters: Some(tool.input_schema.clone()),
        })
    }

    fn run(&self, name: &str, args: &Value) -> Option<Result<Value, ToolFailure>> {
        if name == HTTP_TOOL {
            return Some(self.http_request(args));
        }
        if let Some(tool) = self.custom.get(name) {
            return Some(self.custom_request(tool, args));
        }
        self.mcp_tool(name)
            .map(|(key, server, tool)| self.mcp_request(key, server, tool, args))
    }
}

fn wanted_connections(graph: &WorkflowGraph) -> HashSet<String> {
    graph
        .nodes
        .iter()
        .filter_map(|node| match node {
            WorkflowNode::Http { config, .. } => config.connection_id.as_ref(),
            _ => None,
        })
        .map(|id| id.to_string())
        .filter(|id| !id.is_empty())
        .collect()
}

fn wanted_tools(graph: &WorkflowGraph) -> Vec<String> {
    let mut names: HashSet<String> = HashSet::new();
    for node in &graph.nodes {
        match node {
            WorkflowNode::Agent { config, .. } => names.extend(config.tools.iter().cloned()),
            WorkflowNode::Tool { config, .. } => {
                names.insert(config.tool.clone());
            }
            _ => {}
        }
    }
    names
        .into_iter()
        .filter(|name| !is_builtin(name) && name != HTTP_TOOL)
        .collect()
}

pub fn open_connection(
    row: &tokio_postgres::Row,
    key: &switchyard_keyvault::PrivateKey,
    tenant_id: &str,
) -> Result<Connection> {
    let sealed: SealedSecret = serde_json::from_value(row.get("sealed"))
        .map_err(|e| anyhow!("a stored connection is not in the sealed format: {e}"))?;
    let secret = open(&sealed, key, tenant_id)
        .map_err(|e| anyhow!("a stored connection did not open: {e}"))?;
    Ok(Connection {
        name: row.get("name"),
        kind: row.get("kind"),
        host: row.get("host"),
        param: row.get("param"),
        secret,
    })
}

pub async fn load(
    db: &Db,
    private_key: Option<&str>,
    tenant_id: &str,
    graph: &WorkflowGraph,
    vars: &Value,
    net: NetPolicy,
    cancel: Arc<AtomicBool>,
) -> Result<(WorkerTools, Vec<String>)> {
    let uses_external = graph
        .nodes
        .iter()
        .any(|node| matches!(node, WorkflowNode::Http { .. } | WorkflowNode::Code { .. }));
    let tool_names = wanted_tools(graph);
    if !uses_external && tool_names.is_empty() {
        return Ok((
            WorkerTools::new(net, false, ToolSet::default(), cancel),
            Vec::new(),
        ));
    }
    let mut wanted = wanted_connections(graph);

    let mut client = db.client().await?;
    let tx = begin_tenant(&mut client, tenant_id).await?;
    let tenant = tx
        .query_opt(
            "select external_access from tenants where id = $1::text::uuid",
            &[&tenant_id],
        )
        .await?;
    let tool_rows = if tool_names.is_empty() {
        Vec::new()
    } else {
        tx.query(
            "select name, description, parameters, method, url, headers, body, connection_id::text \
             from custom_tools where name = any($1)",
            &[&tool_names],
        )
        .await?
    };
    let mut set = ToolSet {
        vars: vars.clone(),
        ..ToolSet::default()
    };
    for row in tool_rows {
        let headers: Value = row.get("headers");
        let tool = CustomTool {
            name: row.get("name"),
            description: row.get("description"),
            parameters: row.get("parameters"),
            method: row.get("method"),
            url: row.get("url"),
            headers: headers
                .as_object()
                .map(|map| {
                    map.iter()
                        .map(|(k, v)| (k.clone(), text_of(Some(v.clone()))))
                        .collect()
                })
                .unwrap_or_default(),
            body: row.get("body"),
            connection_id: row.get("connection_id"),
        };
        if let Some(id) = &tool.connection_id {
            wanted.insert(id.clone());
        }
        set.custom.insert(tool.name.clone(), tool);
    }
    let server_names: Vec<String> = tool_names
        .iter()
        .filter(|name| !set.custom.contains_key(*name))
        .filter_map(|name| name.split_once('.').map(|(server, _)| server.to_string()))
        .collect::<HashSet<String>>()
        .into_iter()
        .collect();
    let server_rows = if server_names.is_empty() {
        Vec::new()
    } else {
        tx.query(
            "select name, url, connection_id::text, protocol, tools from mcp_servers where name = any($1)",
            &[&server_names],
        )
        .await?
    };
    for row in server_rows {
        let server = McpServer {
            url: row.get("url"),
            connection_id: row.get("connection_id"),
            protocol: row.get("protocol"),
            tools: mcp_tools_from(&row.get::<_, Value>("tools")),
        };
        if let Some(id) = &server.connection_id {
            wanted.insert(id.clone());
        }
        set.mcp.insert(row.get("name"), server);
    }
    let rows = if wanted.is_empty() {
        Vec::new()
    } else {
        tx.query(
            "select id::text, name, kind, host, param, sealed from connections",
            &[],
        )
        .await?
    };
    tx.rollback().await.ok();

    let external = net.demo_external
        || tenant
            .map(|row| row.get::<_, bool>("external_access"))
            .unwrap_or(false);
    let mut secrets = Vec::new();
    if external && !wanted.is_empty() {
        let private_key =
            private_key.ok_or_else(|| anyhow!("KEYVAULT_PRIVATE_KEY is not set on the worker."))?;
        let key = load_private_key(private_key)
            .map_err(|e| anyhow!("the worker private key does not load: {e}"))?;
        for row in rows {
            let id: String = row.get("id");
            if !wanted.contains(&id) {
                continue;
            }
            let connection = open_connection(&row, &key, tenant_id)?;
            secrets.push(connection.secret.clone());
            set.connections.insert(id, connection);
        }
    }
    Ok((WorkerTools::new(net, external, set, cancel), secrets))
}
