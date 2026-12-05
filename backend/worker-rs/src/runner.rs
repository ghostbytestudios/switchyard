use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Instant;

use anyhow::{anyhow, Result};
use indexmap::IndexMap;
use serde_json::{json, Value};
use switchyard_engine::executor::{ApprovalDecision, Limits};
use switchyard_engine::tools::is_builtin;
use switchyard_engine::{
    execute_run_with, CodeRunner, ExecuteOptions, Hooks, ProviderMap, RunResult, WorkflowGraph,
};
use switchyard_keyvault::{load_private_key, open, SealedSecret};
use tokio::sync::mpsc;

use crate::db::{begin_tenant, Db};
use crate::events::{merge_tokens, redact_event};
use crate::net::NetPolicy;
use crate::providers::{build, ByokOptions};
use crate::redact::redact;
use crate::snapshot;

const MAX_DEPTH: usize = 3;
const MAX_WORKFLOWS: usize = 20;
const SIMULATED_MODEL: &str = "simulated";
const NO_CHAOS: &str = r#"{"failureRate":0,"malformedRate":0,"latencyMs":[0,0]}"#;

struct Loaded {
    demo: bool,
    workflows: HashMap<String, Value>,
    input: Value,
    seed: i64,
    chaos: Value,
    snapshot: Option<Value>,
    graph: Value,
    approvals: IndexMap<String, ApprovalDecision>,
    vars: Value,
    last_seq: i32,
}

pub async fn process_run(
    db: &Db,
    private_key: Option<&str>,
    flush_ms: u64,
    tenant_id: &str,
    run_id: &str,
    net: NetPolicy,
    cancel: Arc<AtomicBool>,
) -> Result<Option<String>> {
    let Some(loaded) = load(db, tenant_id, run_id).await? else {
        return Ok(None);
    };

    let graph: WorkflowGraph = serde_json::from_value(loaded.graph.clone())
        .map_err(|e| anyhow!("the workflow graph does not parse: {e}"))?;
    let stored_chaos = if loaded.demo {
        serde_json::from_value(loaded.chaos.clone()).ok()
    } else {
        None
    };
    let chaos = match stored_chaos {
        Some(chaos) => chaos,
        None => serde_json::from_str(NO_CHAOS)
            .map_err(|e| anyhow!("run chaos settings do not parse: {e}"))?,
    };
    let snapshot = loaded.snapshot.as_ref().and_then(snapshot::from_json);
    let mut workflows: HashMap<String, WorkflowGraph> = HashMap::new();
    let mut all = graph.clone();
    for (id, value) in &loaded.workflows {
        if let Ok(child) = serde_json::from_value::<WorkflowGraph>(value.clone()) {
            all.nodes.extend(child.nodes.iter().cloned());
            workflows.insert(id.clone(), child);
        }
    }
    if !loaded.demo {
        if let Some(message) = demo_only_use(&all) {
            return refuse(db, tenant_id, run_id, loaded.last_seq, &message).await;
        }
    }
    let (providers, mut secrets) =
        build_providers(db, private_key, tenant_id, &all, net, cancel.clone()).await?;
    let (tools, tool_secrets) = crate::tools::load(
        db,
        private_key,
        tenant_id,
        &all,
        &loaded.vars,
        net,
        cancel.clone(),
    )
    .await?;
    secrets.extend(tool_secrets);
    let code = if tools.external() {
        let (code_secrets, plain) =
            crate::sandbox::load_secrets(db, private_key, tenant_id, &all).await?;
        secrets.extend(plain);
        crate::sandbox::HttpRunner::from_env(code_secrets, cancel.clone())
            .map(|runner| Box::new(runner) as Box<dyn CodeRunner>)
    } else {
        None
    };
    let secrets = Arc::new(secrets);

    let (event_tx, event_rx) = mpsc::unbounded_channel::<Value>();
    let flusher = {
        let db = db.clone();
        let tenant_id = tenant_id.to_string();
        let run_id = run_id.to_string();
        let secrets = secrets.clone();
        tokio::spawn(async move {
            flush_events(
                &db,
                &tenant_id,
                &run_id,
                loaded.last_seq,
                flush_ms,
                &secrets,
                event_rx,
            )
            .await
        })
    };

    let input = loaded.input;
    let vars = loaded.vars;
    let seed = loaded.seed;
    let result: RunResult = tokio::task::spawn_blocking(move || {
        let start = Instant::now();
        let mut sink = |event: &Value| {
            let mut copy = event.clone();
            copy["t"] = json!(start.elapsed().as_millis() as i64);
            let _ = event_tx.send(copy);
        };
        execute_run_with(
            ExecuteOptions {
                graph: &graph,
                input,
                vars,
                snapshot,
                approvals: loaded.approvals,
                seed,
                chaos,
                limits: Limits::default(),
            },
            Hooks {
                providers,
                tools: Some(Box::new(tools)),
                workflows,
                code,
                on_event: Some(&mut sink),
                cancel: Some(cancel),
            },
        )
    })
    .await?
    .map_err(|e| anyhow!("graph error: {e}"))?;

    let next_seq = flusher.await??;

    if result.status == "cancelled" {
        let event = json!({ "type": "run.completed", "status": "cancelled", "t": 0 });
        write_events(db, tenant_id, run_id, next_seq, &secrets, &[event]).await?;
        return Ok(Some("cancelled".to_string()));
    }

    finalize(db, tenant_id, run_id, &secrets, &result).await?;
    Ok(Some(result.status))
}

async fn load(db: &Db, tenant_id: &str, run_id: &str) -> Result<Option<Loaded>> {
    let mut client = db.client().await?;
    let tx = begin_tenant(&mut client, tenant_id).await?;

    let Some(run) = tx
        .query_opt(
            "select status, input, seed, chaos, snapshot, version_id::text, started_at \
             from runs where id = $1::text::uuid",
            &[&run_id],
        )
        .await?
    else {
        tx.rollback().await.ok();
        return Ok(None);
    };
    let status: String = run.get("status");
    if status == "cancelled" || status == "succeeded" {
        tx.rollback().await.ok();
        return Ok(None);
    }
    let version_id: String = run.get("version_id");
    let graph_row = tx
        .query_one(
            "select graph from workflow_versions where id = $1::text::uuid",
            &[&version_id],
        )
        .await?;
    let graph: Value = graph_row.get("graph");
    let mut workflows: HashMap<String, Value> = HashMap::new();
    let mut wanted = subworkflow_ids(&graph);
    for _ in 0..MAX_DEPTH {
        wanted.retain(|id| !workflows.contains_key(id));
        wanted.sort();
        wanted.dedup();
        wanted.truncate(MAX_WORKFLOWS - workflows.len());
        if wanted.is_empty() {
            break;
        }
        let rows = tx
            .query(
                "select w.id::text as id, v.graph from workflows w \
                 join workflow_versions v on v.workflow_id = w.id and v.version = w.current_version \
                 where w.tenant_id = $1::text::uuid and w.id::text = any($2)",
                &[&tenant_id, &wanted],
            )
            .await?;
        wanted.clear();
        for row in rows {
            let child: Value = row.get("graph");
            wanted.extend(subworkflow_ids(&child));
            workflows.insert(row.get("id"), child);
        }
    }
    let demo = tx
        .query_opt(
            "select demo from tenants where id = $1::text::uuid",
            &[&tenant_id],
        )
        .await?
        .map(|row| row.get::<_, bool>("demo"))
        .unwrap_or(false);
    let approval_rows = tx
        .query(
            "select node_id, iteration, decision, comment from approvals where run_id = $1::text::uuid order by iteration",
            &[&run_id],
        )
        .await?;
    let var_rows = tx.query("select key, value from variables", &[]).await?;
    let seq_row = tx
        .query_one(
            "select coalesce(max(seq), 0)::int as last_seq from run_events where run_id = $1::text::uuid",
            &[&run_id],
        )
        .await?;
    tx.execute(
        "update runs set status = 'running', started_at = coalesce(started_at, now()) where id = $1::text::uuid",
        &[&run_id],
    )
    .await?;
    tx.commit().await?;

    let mut approvals: IndexMap<String, ApprovalDecision> = IndexMap::new();
    for row in &approval_rows {
        let node_id: String = row.get("node_id");
        let iteration: i32 = row.get("iteration");
        let decision: String = row.get("decision");
        let comment: Option<String> = row.get("comment");
        let keep = approvals
            .get(&node_id)
            .map(|d| d.iteration.unwrap_or(0) < iteration as i64)
            .unwrap_or(true);
        if keep {
            approvals.insert(
                node_id,
                ApprovalDecision {
                    decision,
                    comment,
                    by: None,
                    iteration: Some(iteration as i64),
                },
            );
        }
    }

    let mut vars = serde_json::Map::new();
    for row in &var_rows {
        let key: String = row.get("key");
        let value: String = row.get("value");
        vars.insert(key, Value::String(value));
    }

    Ok(Some(Loaded {
        demo,
        input: run.get("input"),
        seed: run.get::<_, i32>("seed") as i64,
        chaos: run.get("chaos"),
        snapshot: run.get("snapshot"),
        graph,
        workflows,
        approvals,
        vars: Value::Object(vars),
        last_seq: seq_row.get("last_seq"),
    }))
}

fn subworkflow_ids(graph: &Value) -> Vec<String> {
    graph
        .get("nodes")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|node| node.get("type").and_then(Value::as_str) == Some("subworkflow"))
        .filter_map(|node| node.pointer("/config/workflowId").and_then(Value::as_str))
        .map(str::to_string)
        .collect()
}

fn demo_only_use(graph: &WorkflowGraph) -> Option<String> {
    let value = serde_json::to_value(graph).ok()?;
    for node in value.get("nodes").and_then(Value::as_array)? {
        let name = node.get("name").and_then(Value::as_str).unwrap_or("");
        let kind = node.get("type").and_then(Value::as_str).unwrap_or("");
        if kind == "agent" || kind == "model_router" {
            if node.pointer("/config/model").and_then(Value::as_str) == Some(SIMULATED_MODEL) {
                return Some(format!(
                    "The node \"{name}\" has no model. Select a model in the node settings."
                ));
            }
            let fallback = node
                .pointer("/config/fallbacks")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .any(|f| f.get("model").and_then(Value::as_str) == Some(SIMULATED_MODEL));
            if fallback {
                return Some(format!(
                    "The node \"{name}\" has a fallback with no model. Select a model for the fallback or remove the fallback."
                ));
            }
        }
        let listed = node
            .pointer("/config/tools")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str);
        let single = node.pointer("/config/tool").and_then(Value::as_str);
        for tool in listed.chain(single) {
            if is_builtin(tool) {
                return Some(format!(
                    "The node \"{name}\" uses the tool {tool}, which is not in this workspace. Select a different tool."
                ));
            }
        }
    }
    None
}

async fn refuse(
    db: &Db,
    tenant_id: &str,
    run_id: &str,
    last_seq: i32,
    message: &str,
) -> Result<Option<String>> {
    let event = json!({
        "type": "run.completed",
        "status": "failed",
        "error": message,
        "tokens": 0,
        "costUsd": 0,
        "t": 0,
    });
    write_events(db, tenant_id, run_id, last_seq, &[], &[event]).await?;
    let mut client = db.client().await?;
    let tx = begin_tenant(&mut client, tenant_id).await?;
    tx.execute(
        "update runs set status = 'failed', error = $2, finished_at = now() where id = $1::text::uuid",
        &[&run_id, &message],
    )
    .await?;
    tx.commit().await?;
    Ok(Some("failed".to_string()))
}

async fn build_providers(
    db: &Db,
    private_key: Option<&str>,
    tenant_id: &str,
    graph: &WorkflowGraph,
    net: NetPolicy,
    cancel: Arc<AtomicBool>,
) -> Result<(ProviderMap, Vec<String>)> {
    let graph_value = serde_json::to_value(graph)?;
    let mut wanted = std::collections::HashSet::new();
    if let Some(nodes) = graph_value.get("nodes").and_then(Value::as_array) {
        for node in nodes {
            let kind = node.get("type").and_then(Value::as_str);
            if kind == Some("agent") || kind == Some("model_router") {
                let first = node.pointer("/config/model").and_then(Value::as_str);
                let fallbacks = node
                    .pointer("/config/fallbacks")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|f| f.get("model").and_then(Value::as_str));
                for model in first.into_iter().chain(fallbacks) {
                    if model != SIMULATED_MODEL {
                        wanted.insert(model.to_string());
                    }
                }
            }
        }
    }
    let mut providers = ProviderMap::new();
    let mut secrets: Vec<String> = Vec::new();
    if wanted.is_empty() {
        return Ok((providers, secrets));
    }
    let private_key =
        private_key.ok_or_else(|| anyhow!("KEYVAULT_PRIVATE_KEY is not set on the worker."))?;
    let key = load_private_key(private_key)
        .map_err(|e| anyhow!("the worker private key does not load: {e}"))?;

    let mut client = db.client().await?;
    let tx = begin_tenant(&mut client, tenant_id).await?;
    let rows = tx
        .query(
            "select id::text, provider, model, base_url, sealed from provider_keys",
            &[],
        )
        .await?;
    tx.rollback().await.ok();

    for row in rows {
        let id: String = row.get("id");
        if !wanted.contains(&id) {
            continue;
        }
        let provider: String = row.get("provider");
        let model: Option<String> = row.get("model");
        let base_url: Option<String> = row.get("base_url");
        let sealed_value: Value = row.get("sealed");
        let sealed: SealedSecret = serde_json::from_value(sealed_value)
            .map_err(|e| anyhow!("a stored key is not in the sealed format: {e}"))?;
        let api_key = open(&sealed, &key, tenant_id)
            .map_err(|e| anyhow!("a stored key did not open: {e}"))?;
        secrets.push(api_key.clone());
        let adapter = build(
            &provider,
            api_key,
            model.as_deref().unwrap_or(""),
            ByokOptions { base_url, net },
            cancel.clone(),
        )?;
        providers.insert(id, adapter);
    }
    Ok((providers, secrets))
}

async fn flush_events(
    db: &Db,
    tenant_id: &str,
    run_id: &str,
    start_seq: i32,
    flush_ms: u64,
    secrets: &[String],
    mut rx: mpsc::UnboundedReceiver<Value>,
) -> Result<i32> {
    let mut seq = start_seq;
    let mut buffer: Vec<Value> = Vec::new();
    let mut ticker = tokio::time::interval(std::time::Duration::from_millis(flush_ms));
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            received = rx.recv() => match received {
                Some(event) => buffer.push(event),
                None => break,
            },
            _ = ticker.tick() => {
                seq = flush_buffer(db, tenant_id, run_id, seq, secrets, &mut buffer).await?;
            }
        }
    }
    flush_buffer(db, tenant_id, run_id, seq, secrets, &mut buffer).await
}

async fn flush_buffer(
    db: &Db,
    tenant_id: &str,
    run_id: &str,
    seq: i32,
    secrets: &[String],
    buffer: &mut Vec<Value>,
) -> Result<i32> {
    if buffer.is_empty() {
        return Ok(seq);
    }
    let batch = merge_tokens(std::mem::take(buffer));
    write_events(db, tenant_id, run_id, seq, secrets, &batch).await
}

async fn write_events(
    db: &Db,
    tenant_id: &str,
    run_id: &str,
    start_seq: i32,
    secrets: &[String],
    batch: &[Value],
) -> Result<i32> {
    if batch.is_empty() {
        return Ok(start_seq);
    }
    let mut seq = start_seq;
    let mut client = db.client().await?;
    let tx = begin_tenant(&mut client, tenant_id).await?;
    for event in batch {
        seq += 1;
        let body = redact_event(event, secrets);
        let kind = body
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let node_id = body
            .get("nodeId")
            .and_then(Value::as_str)
            .map(str::to_string);
        let t = body.get("t").and_then(Value::as_i64).unwrap_or(0) as i32;
        tx.execute(
            "insert into run_events (tenant_id, run_id, seq, type, node_id, t, body) \
             values ($1::text::uuid, $2::text::uuid, $3, $4, $5, $6, $7)",
            &[&tenant_id, &run_id, &seq, &kind, &node_id, &t, &body],
        )
        .await?;
    }
    tx.commit().await?;
    Ok(seq)
}

async fn finalize(
    db: &Db,
    tenant_id: &str,
    run_id: &str,
    secrets: &[String],
    result: &RunResult,
) -> Result<()> {
    let snapshot_json = redact_event(&snapshot::to_json(&result.snapshot), secrets);
    let output = result.output.as_ref().map(|o| redact_event(o, secrets));
    let error = result.error.as_ref().map(|e| redact(e, secrets));
    let cost = format!("{:.6}", result.cost_usd);
    let tokens = result.tokens as i32;
    let finished = result.status != "waiting";
    let mut client = db.client().await?;
    let tx = begin_tenant(&mut client, tenant_id).await?;
    tx.execute(
        "update runs set status = $2, snapshot = $3, output = $4, error = $5, tokens = $6, \
         cost_usd = $7::text::numeric, finished_at = case when $8 then now() else null end where id = $1::text::uuid",
        &[
            &run_id,
            &result.status,
            &snapshot_json,
            &output,
            &error,
            &tokens,
            &cost,
            &finished,
        ],
    )
    .await?;
    tx.commit().await?;
    Ok(())
}
