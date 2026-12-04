pub mod http;

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{anyhow, Result};
use serde_json::Value;
use switchyard_engine::{ToolFailure, ToolHost, ToolSpec, WorkflowGraph, WorkflowNode, HTTP_TOOL};
use switchyard_keyvault::{load_private_key, open, SealedSecret};

use crate::db::{begin_tenant, Db};
use crate::net::NetPolicy;
use http::{perform, Connection, HttpCall};

const EXTERNAL_OFF: &str =
    "External requests are off in the demo workspace. Use your own workspace for this node.";

pub struct WorkerTools {
    net: NetPolicy,
    external: bool,
    connections: HashMap<String, Connection>,
    cancel: Arc<AtomicBool>,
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
        connections: HashMap<String, Connection>,
        cancel: Arc<AtomicBool>,
    ) -> WorkerTools {
        WorkerTools {
            net,
            external,
            connections,
            cancel,
        }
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
        (name == HTTP_TOOL).then(|| ToolSpec {
            name: name.to_string(),
            description: "Send an HTTP request.".into(),
            parameters: None,
        })
    }

    fn run(&self, name: &str, args: &Value) -> Option<Result<Value, ToolFailure>> {
        (name == HTTP_TOOL).then(|| self.http_request(args))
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

pub async fn load(
    db: &Db,
    private_key: Option<&str>,
    tenant_id: &str,
    graph: &WorkflowGraph,
    net: NetPolicy,
    cancel: Arc<AtomicBool>,
) -> Result<(WorkerTools, Vec<String>)> {
    let uses_http = graph
        .nodes
        .iter()
        .any(|node| matches!(node, WorkflowNode::Http { .. }));
    if !uses_http {
        return Ok((
            WorkerTools::new(net, false, HashMap::new(), cancel),
            Vec::new(),
        ));
    }
    let wanted = wanted_connections(graph);

    let mut client = db.client().await?;
    let tx = begin_tenant(&mut client, tenant_id).await?;
    let tenant = tx
        .query_opt(
            "select external_access from tenants where id = $1::text::uuid",
            &[&tenant_id],
        )
        .await?;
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
    let mut connections = HashMap::new();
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
            let sealed: SealedSecret = serde_json::from_value(row.get("sealed"))
                .map_err(|e| anyhow!("a stored connection is not in the sealed format: {e}"))?;
            let secret = open(&sealed, &key, tenant_id)
                .map_err(|e| anyhow!("a stored connection did not open: {e}"))?;
            secrets.push(secret.clone());
            connections.insert(
                id,
                Connection {
                    name: row.get("name"),
                    kind: row.get("kind"),
                    host: row.get("host"),
                    param: row.get("param"),
                    secret,
                },
            );
        }
    }
    Ok((
        WorkerTools::new(net, external, connections, cancel),
        secrets,
    ))
}
