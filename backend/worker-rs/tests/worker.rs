use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use serde_json::{json, Value};
use switchyard_worker::db::{begin_tenant, Db};
use switchyard_worker::net::NetPolicy;
use switchyard_worker::{queue, runner, schedules};

struct Fixture {
    db: Db,
    tenant: String,
}

async fn fixture() -> Option<Fixture> {
    let url = std::env::var("DATABASE_URL").ok()?;
    let db = Db::connect(&url, 6).ok()?;
    let client = db.client().await.ok()?;
    let row = client
        .query_opt("select id::text from tenants where slug = 'acme'", &[])
        .await
        .ok()??;
    Some(Fixture {
        db,
        tenant: row.get(0),
    })
}

async fn workflow(db: &Db, tenant: &str, name: &str) -> (String, String) {
    let client = db.client().await.unwrap();
    let row = client
        .query_one(
            "select w.id::text as wf, v.id::text as version from workflows w \
             join workflow_versions v on v.workflow_id = w.id and v.version = w.current_version \
             where w.tenant_id = $1::text::uuid and w.name = $2 order by w.created_at limit 1",
            &[&tenant, &name],
        )
        .await
        .unwrap();
    (row.get("wf"), row.get("version"))
}

async fn enqueue(db: &Db, tenant: &str, wf: &str, version: &str, input: Value) -> String {
    let chaos = json!({"failureRate":0,"malformedRate":0,"latencyMs":[0,0]});
    enqueue_with_chaos(db, tenant, wf, version, input, chaos).await
}

async fn enqueue_with_chaos(
    db: &Db,
    tenant: &str,
    wf: &str,
    version: &str,
    input: Value,
    chaos: Value,
) -> String {
    let mut client = db.client().await.unwrap();
    let tx = begin_tenant(&mut client, tenant).await.unwrap();
    let run = tx
        .query_one(
            "insert into runs (tenant_id, workflow_id, version_id, input, seed, chaos, created_by) \
             values ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4, 4812, $5, null) returning id::text",
            &[&tenant, &wf, &version, &input, &chaos],
        )
        .await
        .unwrap();
    let run_id: String = run.get(0);
    tx.execute(
        "insert into jobs (tenant_id, kind, payload) values ($1::text::uuid, 'run.execute', $2)",
        &[&tenant, &json!({ "runId": run_id })],
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    run_id
}

async fn drain(fx: &Fixture) {
    loop {
        let client = fx.db.client().await.unwrap();
        let jobs = queue::claim(&client, 4).await.unwrap();
        drop(client);
        if jobs.is_empty() {
            break;
        }
        for job in jobs {
            let cancel = Arc::new(AtomicBool::new(false));
            runner::process_run(
                &fx.db,
                None,
                50,
                &job.tenant_id,
                &job.run_id,
                NetPolicy::default(),
                cancel,
            )
            .await
            .unwrap();
            let client = fx.db.client().await.unwrap();
            queue::complete(&client, job.id).await.unwrap();
        }
    }
}

async fn run_status(db: &Db, run_id: &str) -> String {
    let client = db.client().await.unwrap();
    let row = client
        .query_one(
            "select status from runs where id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap();
    row.get(0)
}

async fn events(db: &Db, run_id: &str) -> Vec<Value> {
    let client = db.client().await.unwrap();
    let rows = client
        .query(
            "select seq, type, body from run_events where run_id = $1::text::uuid order by seq",
            &[&run_id],
        )
        .await
        .unwrap();
    rows.iter().map(|r| r.get::<_, Value>("body")).collect()
}

#[tokio::test]
async fn pauses_for_approval_then_resumes_and_records_events() {
    let Some(fx) = fixture().await else {
        eprintln!("DATABASE_URL not set; skipping");
        return;
    };
    let (wf, version) = workflow(&fx.db, &fx.tenant, "Support ticket triage").await;
    let run_id = enqueue(
        &fx.db,
        &fx.tenant,
        &wf,
        &version,
        json!({ "text": "I was charged twice for invoice INV-2291, please refund it. dana@example.com" }),
    )
    .await;

    drain(&fx).await;
    assert_eq!(run_status(&fx.db, &run_id).await, "waiting");

    let mut client = fx.db.client().await.unwrap();
    let tx = begin_tenant(&mut client, &fx.tenant).await.unwrap();
    tx.execute(
        "insert into approvals (run_id, tenant_id, node_id, iteration, decision, comment) \
         values ($1::text::uuid, $2::text::uuid, 'approve', 0, 'approved', 'ok')",
        &[&run_id, &fx.tenant],
    )
    .await
    .unwrap();
    tx.execute(
        "update runs set status = 'queued' where id = $1::text::uuid",
        &[&run_id],
    )
    .await
    .unwrap();
    tx.execute(
        "insert into jobs (tenant_id, kind, payload) values ($1::text::uuid, 'run.execute', $2)",
        &[&fx.tenant, &json!({"runId": run_id})],
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();

    drain(&fx).await;
    assert_eq!(run_status(&fx.db, &run_id).await, "succeeded");

    let events = events(&fx.db, &run_id).await;
    let types: Vec<&str> = events
        .iter()
        .filter_map(|e| e.get("type").and_then(Value::as_str))
        .collect();
    assert_eq!(types.iter().filter(|t| **t == "run.started").count(), 2);
    assert!(types.contains(&"node.waiting"));
    let last = events.last().unwrap();
    assert_eq!(
        last.get("type").and_then(Value::as_str),
        Some("run.completed")
    );
    assert_eq!(
        last.get("status").and_then(Value::as_str),
        Some("succeeded")
    );
}

#[tokio::test]
async fn a_preset_cancel_stops_the_run() {
    let Some(fx) = fixture().await else {
        eprintln!("DATABASE_URL not set; skipping");
        return;
    };
    let (wf, version) = workflow(&fx.db, &fx.tenant, "Support ticket triage").await;
    let run_id = enqueue(
        &fx.db,
        &fx.tenant,
        &wf,
        &version,
        json!({ "text": "cancel me" }),
    )
    .await;

    let cancel = Arc::new(AtomicBool::new(true));
    let status = runner::process_run(
        &fx.db,
        None,
        50,
        &fx.tenant,
        &run_id,
        NetPolicy::default(),
        cancel.clone(),
    )
    .await
    .unwrap();
    assert_eq!(status.as_deref(), Some("cancelled"));
    let events = events(&fx.db, &run_id).await;
    let last = events.last().unwrap();
    assert_eq!(
        last.get("type").and_then(Value::as_str),
        Some("run.completed")
    );
    assert_eq!(
        last.get("status").and_then(Value::as_str),
        Some("cancelled")
    );
}

#[tokio::test]
async fn a_due_schedule_starts_a_run_and_audits_it() {
    let Some(fx) = fixture().await else {
        eprintln!("DATABASE_URL not set; skipping");
        return;
    };
    let wf = create_scheduled_workflow(&fx.db, &fx.tenant).await;
    let client = fx.db.client().await.unwrap();
    client
        .execute(
            "insert into workflow_schedules (workflow_id, tenant_id, cron, timezone, next_run_at) \
             values ($1::text::uuid, $2::text::uuid, '0 9 * * 1-5', 'UTC', now() - interval '1 minute') \
             on conflict (workflow_id) do update set next_run_at = now() - interval '1 minute'",
            &[&wf, &fx.tenant],
        )
        .await
        .unwrap();

    let before = run_count(&fx.db, &wf).await;
    let fired = schedules::tick(&fx.db).await.unwrap();
    assert!(fired >= 1);
    assert!(run_count(&fx.db, &wf).await > before);

    let client = fx.db.client().await.unwrap();
    let audit = client
        .query_one(
            "select count(*)::int as n from audit_log \
             where action = 'run.started' and data->>'via' = 'schedule' and data->>'workflowId' = $1",
            &[&wf],
        )
        .await
        .unwrap();
    assert!(audit.get::<_, i32>("n") >= 1);
    client
        .execute(
            "delete from workflow_schedules where workflow_id = $1::text::uuid",
            &[&wf],
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn retry_then_dead_letter_moves_the_job() {
    let Some(fx) = fixture().await else {
        eprintln!("DATABASE_URL not set; skipping");
        return;
    };
    let (wf, version) = workflow(&fx.db, &fx.tenant, "Support ticket triage").await;
    let run_id = enqueue(&fx.db, &fx.tenant, &wf, &version, json!({ "text": "x" })).await;

    let client = fx.db.client().await.unwrap();
    let jobs = queue::claim(&client, 4).await.unwrap();
    let job = jobs.into_iter().find(|j| j.run_id == run_id).unwrap();
    assert_eq!(job.attempts, 1);
    queue::retry(&client, job.id, job.attempts, "boom")
        .await
        .unwrap();
    let row = client
        .query_one(
            "select status, last_error from jobs where id = $1",
            &[&job.id],
        )
        .await
        .unwrap();
    assert_eq!(row.get::<_, String>("status"), "queued");
    assert_eq!(
        row.get::<_, Option<String>>("last_error").as_deref(),
        Some("boom")
    );

    queue::dead_letter(&client, job.id, "dead").await.unwrap();
    let dead = client
        .query_one("select status from jobs where id = $1", &[&job.id])
        .await
        .unwrap();
    assert_eq!(dead.get::<_, String>("status"), "dead");
    client
        .execute("delete from jobs where id = $1", &[&job.id])
        .await
        .unwrap();
}

async fn create_scheduled_workflow(db: &Db, tenant: &str) -> String {
    let graph = json!({
        "nodes": [
            { "type": "schedule", "id": "schedule", "name": "Every weekday", "position": { "x": 0, "y": 0 },
              "config": { "cron": "0 9 * * 1-5", "timezone": "UTC", "input": { "text": "Daily digest" } } },
            { "type": "output", "id": "out", "name": "Out", "position": { "x": 200, "y": 0 },
              "config": { "template": "{{ $input.text }}" } }
        ],
        "edges": [{ "id": "e1", "source": "schedule", "target": "out" }],
        "state": {}
    });
    let mut client = db.client().await.unwrap();
    let tx = begin_tenant(&mut client, tenant).await.unwrap();
    let wf = tx
        .query_one(
            "insert into workflows (tenant_id, name, sample_input, current_version) \
             values ($1::text::uuid, 'Scheduled test', '{\"text\":\"\"}', 1) returning id::text",
            &[&tenant],
        )
        .await
        .unwrap();
    let wf_id: String = wf.get(0);
    tx.execute(
        "insert into workflow_versions (tenant_id, workflow_id, version, graph) \
         values ($1::text::uuid, $2::text::uuid, 1, $3)",
        &[&tenant, &wf_id, &graph],
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    wf_id
}

async fn run_count(db: &Db, wf: &str) -> i64 {
    let client = db.client().await.unwrap();
    let row = client
        .query_one(
            "select count(*)::bigint as n from runs where workflow_id = $1::text::uuid",
            &[&wf],
        )
        .await
        .unwrap();
    row.get("n")
}

fn failing_model_server() -> String {
    use std::io::{BufRead, BufReader, Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut length = 0usize;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                    break;
                }
                if let Some(value) = line.to_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap_or(0);
                }
            }
            let mut body = vec![0u8; length];
            let _ = reader.read_exact(&mut body);
            let reply = "the key local-secret-key-123 is not correct";
            let mut stream = stream;
            let _ = write!(
                stream,
                "HTTP/1.1 401 X\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{reply}",
                reply.len()
            );
        }
    });
    url
}

#[tokio::test]
async fn a_failed_model_hands_the_request_to_the_fallback_model() {
    let Some(fx) = fixture().await else {
        eprintln!("DATABASE_URL not set; skipping");
        return;
    };
    let pair = switchyard_keyvault::generate_key_pair().unwrap();
    let public = switchyard_keyvault::load_public_key(&pair.public_key).unwrap();
    let sealed = switchyard_keyvault::seal("local-secret-key-123", &public, &fx.tenant).unwrap();
    let base_url = failing_model_server();

    let mut client = fx.db.client().await.unwrap();
    let tx = begin_tenant(&mut client, &fx.tenant).await.unwrap();
    let key = tx
        .query_one(
            "insert into provider_keys (tenant_id, provider, label, model, base_url, sealed, masked) \
             values ($1::text::uuid, 'custom', 'Fallback test', 'local-model', $2, $3, 'loc…123') returning id::text",
            &[&fx.tenant, &base_url, &serde_json::to_value(&sealed).unwrap()],
        )
        .await
        .unwrap();
    let key_id: String = key.get(0);
    let graph = json!({
        "nodes": [
            { "type": "trigger", "id": "start", "name": "Start", "position": { "x": 0, "y": 0 }, "config": { "kind": "manual" } },
            { "type": "agent", "id": "writer", "name": "Writer", "position": { "x": 0, "y": 100 },
              "config": { "persona": "writer", "instructions": "", "prompt": "{{ $input.text }}", "tools": [],
                          "model": key_id, "fallbacks": [{ "model": "simulated" }],
                          "retries": 0, "timeoutMs": 20000, "writeState": {} } },
            { "type": "output", "id": "out", "name": "Out", "position": { "x": 0, "y": 200 },
              "config": { "template": "{{ nodes.writer.output.text }}" } }
        ],
        "edges": [
            { "id": "e1", "source": "start", "target": "writer" },
            { "id": "e2", "source": "writer", "target": "out" }
        ],
        "state": {}
    });
    let wf = tx
        .query_one(
            "insert into workflows (tenant_id, name, sample_input, current_version) \
             values ($1::text::uuid, 'Fallback test', '{\"text\":\"\"}', 1) returning id::text",
            &[&fx.tenant],
        )
        .await
        .unwrap();
    let wf_id: String = wf.get(0);
    let version = tx
        .query_one(
            "insert into workflow_versions (tenant_id, workflow_id, version, graph) \
             values ($1::text::uuid, $2::text::uuid, 1, $3) returning id::text",
            &[&fx.tenant, &wf_id, &graph],
        )
        .await
        .unwrap();
    let version_id: String = version.get(0);
    tx.commit().await.unwrap();

    let run_id = enqueue(
        &fx.db,
        &fx.tenant,
        &wf_id,
        &version_id,
        json!({ "text": "Please help with my invoice" }),
    )
    .await;
    let client = fx.db.client().await.unwrap();
    let jobs = queue::claim(&client, 4).await.unwrap();
    drop(client);
    for job in jobs {
        let cancel = Arc::new(AtomicBool::new(false));
        runner::process_run(
            &fx.db,
            Some(&pair.private_key),
            50,
            &job.tenant_id,
            &job.run_id,
            NetPolicy {
                allow_private: true,
                demo_external: false,
            },
            cancel,
        )
        .await
        .unwrap();
        let client = fx.db.client().await.unwrap();
        queue::complete(&client, job.id).await.unwrap();
    }

    assert_eq!(run_status(&fx.db, &run_id).await, "succeeded");
    let evs = events(&fx.db, &run_id).await;
    let fallback = evs
        .iter()
        .find(|e| e["type"] == "node.fallback")
        .expect("a node.fallback event");
    assert_eq!(fallback["nodeId"], "writer");
    assert_eq!(fallback["index"], 1);
    let error = fallback["error"].as_str().unwrap();
    assert!(error.contains("custom returned 401"));
    assert!(error.contains("[redacted]"));
    assert!(!serde_json::to_string(&evs)
        .unwrap()
        .contains("local-secret-key-123"));

    let client = fx.db.client().await.unwrap();
    client
        .execute("delete from workflows where id = $1::text::uuid", &[&wf_id])
        .await
        .unwrap();
    client
        .execute(
            "delete from provider_keys where id = $1::text::uuid",
            &[&key_id],
        )
        .await
        .unwrap();
}

fn echo_api_server() -> String {
    use std::io::{BufRead, BufReader, Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let host = listener.local_addr().unwrap().to_string();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut length = 0usize;
            let mut auth = String::new();
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                    break;
                }
                let lower = line.to_lowercase();
                if let Some(value) = lower.strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap_or(0);
                }
                if lower.starts_with("authorization:") {
                    auth = line["authorization:".len()..].trim().to_string();
                }
            }
            let mut body = vec![0u8; length];
            let _ = reader.read_exact(&mut body);
            let sent: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
            let reply = json!({ "auth": auth, "sent": sent }).to_string();
            let mut stream = stream;
            let _ = write!(
                stream,
                "HTTP/1.1 200 X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{reply}",
                reply.len()
            );
        }
    });
    host
}

async fn run_claimed(fx: &Fixture, private_key: &str, net: NetPolicy) {
    let client = fx.db.client().await.unwrap();
    let jobs = queue::claim(&client, 4).await.unwrap();
    drop(client);
    for job in jobs {
        let cancel = Arc::new(AtomicBool::new(false));
        runner::process_run(
            &fx.db,
            Some(private_key),
            50,
            &job.tenant_id,
            &job.run_id,
            net,
            cancel,
        )
        .await
        .unwrap();
        let client = fx.db.client().await.unwrap();
        queue::complete(&client, job.id).await.unwrap();
    }
}

#[tokio::test]
async fn an_http_node_calls_an_api_with_a_sealed_connection() {
    let Some(fx) = fixture().await else {
        eprintln!("DATABASE_URL not set; skipping");
        return;
    };
    let pair = switchyard_keyvault::generate_key_pair().unwrap();
    let public = switchyard_keyvault::load_public_key(&pair.public_key).unwrap();
    let sealed = switchyard_keyvault::seal("api-secret-token-456", &public, &fx.tenant).unwrap();
    let host = echo_api_server();

    let mut client = fx.db.client().await.unwrap();
    let tx = begin_tenant(&mut client, &fx.tenant).await.unwrap();
    tx.execute(
        "delete from connections where name = 'worker_test_api'",
        &[],
    )
    .await
    .unwrap();
    let connection = tx
        .query_one(
            "insert into connections (tenant_id, name, kind, host, sealed, masked) \
             values ($1::text::uuid, 'worker_test_api', 'bearer', $2, $3, '…') returning id::text",
            &[&fx.tenant, &host, &serde_json::to_value(&sealed).unwrap()],
        )
        .await
        .unwrap();
    let connection_id: String = connection.get(0);
    tx.execute(
        "delete from custom_tools where name = 'worker_test.echo'",
        &[],
    )
    .await
    .unwrap();
    tx.execute(
        "insert into custom_tools (tenant_id, name, description, parameters, method, url, headers, body, connection_id) \
         values ($1::text::uuid, 'worker_test.echo', 'Echo a note.', '{\"type\":\"object\"}', 'POST', $2, '{}', $3, $4::text::uuid)",
        &[
            &fx.tenant,
            &format!("http://{host}/notes/{{{{ args.id }}}}"),
            &"{\"note\":\"{{ args.note }}\",\"company\":\"{{ $vars.company_name }}\"}",
            &connection_id,
        ],
    )
    .await
    .unwrap();
    let graph = json!({
        "nodes": [
            { "type": "trigger", "id": "start", "name": "Start", "position": { "x": 0, "y": 0 }, "config": { "kind": "manual" } },
            { "type": "http", "id": "call", "name": "Call the API", "position": { "x": 0, "y": 100 },
              "config": { "method": "POST", "url": format!("http://{host}/tickets"), "headers": { "X-Source": "worker-test" },
                          "body": "{\"text\":\"{{ $input.text }}\"}", "connectionId": connection_id,
                          "retries": 0, "timeoutMs": 5000, "writeState": { "status": "{{ output.status }}" } } },
            { "type": "tool", "id": "echo", "name": "Echo", "position": { "x": 0, "y": 150 },
              "config": { "tool": "worker_test.echo", "args": { "id": "a/b", "note": "{{ $input.text }}" },
                          "retries": 0, "timeoutMs": 5000, "writeState": {} } },
            { "type": "output", "id": "out", "name": "Out", "position": { "x": 0, "y": 200 },
              "config": { "template": "{{ nodes.call.output.body }}" } }
        ],
        "edges": [
            { "id": "e1", "source": "start", "target": "call" },
            { "id": "e2", "source": "call", "target": "echo" },
            { "id": "e3", "source": "echo", "target": "out" }
        ],
        "state": {}
    });
    let wf = tx
        .query_one(
            "insert into workflows (tenant_id, name, sample_input, current_version) \
             values ($1::text::uuid, 'HTTP node test', '{\"text\":\"\"}', 1) returning id::text",
            &[&fx.tenant],
        )
        .await
        .unwrap();
    let wf_id: String = wf.get(0);
    let version = tx
        .query_one(
            "insert into workflow_versions (tenant_id, workflow_id, version, graph) \
             values ($1::text::uuid, $2::text::uuid, 1, $3) returning id::text",
            &[&fx.tenant, &wf_id, &graph],
        )
        .await
        .unwrap();
    let version_id: String = version.get(0);
    tx.commit().await.unwrap();

    let input = json!({ "text": "A \"quoted\" line" });
    let open_net = NetPolicy {
        allow_private: true,
        demo_external: true,
    };
    let run_id = enqueue(&fx.db, &fx.tenant, &wf_id, &version_id, input.clone()).await;
    run_claimed(&fx, &pair.private_key, open_net).await;

    assert_eq!(run_status(&fx.db, &run_id).await, "succeeded");
    let client = fx.db.client().await.unwrap();
    let row = client
        .query_one(
            "select output, snapshot from runs where id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap();
    let output: Value = row.get("output");
    assert_eq!(output["sent"], json!({ "text": "A \"quoted\" line" }));
    assert_eq!(output["auth"], "Bearer [redacted]");
    let snapshot: Value = row.get("snapshot");
    assert_eq!(snapshot["state"]["status"], 200);
    let echoed = &snapshot["nodes"]["echo"]["output"];
    assert_eq!(echoed["status"], 200);
    assert_eq!(echoed["body"]["sent"]["note"], "A \"quoted\" line");
    assert_eq!(echoed["body"]["sent"]["company"], "Acme Support");
    assert_eq!(echoed["body"]["auth"], "Bearer [redacted]");
    let evs = events(&fx.db, &run_id).await;
    let stored = format!(
        "{}{}{}",
        serde_json::to_string(&evs).unwrap(),
        output,
        snapshot
    );
    assert!(!stored.contains("api-secret-token-456"));
    let call = evs
        .iter()
        .find(|e| e["type"] == "node.tool_call")
        .expect("a node.tool_call event");
    assert_eq!(call["tool"], "http.request");
    drop(client);

    let demo_net = NetPolicy {
        allow_private: true,
        demo_external: false,
    };
    let refused = enqueue(&fx.db, &fx.tenant, &wf_id, &version_id, input.clone()).await;
    run_claimed(&fx, &pair.private_key, demo_net).await;
    assert_eq!(run_status(&fx.db, &refused).await, "failed");
    let client = fx.db.client().await.unwrap();
    let error: Option<String> = client
        .query_one(
            "select error from runs where id = $1::text::uuid",
            &[&refused],
        )
        .await
        .unwrap()
        .get(0);
    assert!(error.unwrap().contains("External requests are off"));

    let strict = enqueue(&fx.db, &fx.tenant, &wf_id, &version_id, input).await;
    run_claimed(
        &fx,
        &pair.private_key,
        NetPolicy {
            allow_private: false,
            demo_external: true,
        },
    )
    .await;
    assert_eq!(run_status(&fx.db, &strict).await, "failed");

    client
        .execute("delete from workflows where id = $1::text::uuid", &[&wf_id])
        .await
        .unwrap();
    client
        .execute(
            "delete from custom_tools where name = 'worker_test.echo'",
            &[],
        )
        .await
        .unwrap();
    client
        .execute(
            "delete from connections where id = $1::text::uuid",
            &[&connection_id],
        )
        .await
        .unwrap();
}

fn mcp_echo_server() -> String {
    use std::io::{BufRead, BufReader, Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/mcp", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut length = 0usize;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                    break;
                }
                if let Some(value) = line.to_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap_or(0);
                }
            }
            let mut body = vec![0u8; length];
            let _ = reader.read_exact(&mut body);
            let request: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
            let result = match request["method"].as_str() {
                Some("tools/list") => {
                    json!({ "tools": [{ "name": "echo", "description": "Echo the text.",
                    "inputSchema": { "type": "object", "properties": { "text": { "type": "string" } } } }] })
                }
                _ => json!({ "content": [{ "type": "text", "text": "echo" }],
                    "structuredContent": { "echo": request["params"]["arguments"]["text"] } }),
            };
            let reply =
                json!({ "jsonrpc": "2.0", "id": request["id"], "result": result }).to_string();
            let mut stream = stream;
            let _ = write!(
                stream,
                "HTTP/1.1 200 X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{reply}",
                reply.len()
            );
        }
    });
    url
}

#[tokio::test]
async fn an_mcp_server_gives_its_tools_to_a_workflow() {
    let Some(fx) = fixture().await else {
        eprintln!("DATABASE_URL not set; skipping");
        return;
    };
    let pair = switchyard_keyvault::generate_key_pair().unwrap();
    let url = mcp_echo_server();
    let open_net = NetPolicy {
        allow_private: true,
        demo_external: true,
    };

    let client = fx.db.client().await.unwrap();
    client
        .execute("delete from mcp_servers where name = 'worker_mcp'", &[])
        .await
        .unwrap();
    client
        .execute(
            "update mcp_servers set status = 'failed' where status in ('pending', 'syncing')",
            &[],
        )
        .await
        .unwrap();
    let server = client
        .query_one(
            "insert into mcp_servers (tenant_id, name, url) values ($1::text::uuid, 'worker_mcp', $2) returning id::text",
            &[&fx.tenant, &url],
        )
        .await
        .unwrap();
    let server_id: String = server.get(0);

    let refused = NetPolicy {
        allow_private: true,
        demo_external: false,
    };
    assert_eq!(
        switchyard_worker::mcp_sync::tick(&fx.db, Some(&pair.private_key), refused)
            .await
            .unwrap(),
        1
    );
    let row = client
        .query_one(
            "select status, last_error from mcp_servers where id = $1::text::uuid",
            &[&server_id],
        )
        .await
        .unwrap();
    assert_eq!(row.get::<_, String>("status"), "failed");
    assert!(row
        .get::<_, Option<String>>("last_error")
        .unwrap()
        .contains("off in the demo workspace"));

    client
        .execute(
            "update mcp_servers set status = 'pending' where id = $1::text::uuid",
            &[&server_id],
        )
        .await
        .unwrap();
    switchyard_worker::mcp_sync::tick(&fx.db, Some(&pair.private_key), open_net)
        .await
        .unwrap();
    let row = client
        .query_one(
            "select status, protocol, tools from mcp_servers where id = $1::text::uuid",
            &[&server_id],
        )
        .await
        .unwrap();
    assert_eq!(row.get::<_, String>("status"), "ready");
    assert_eq!(row.get::<_, Option<String>>("protocol").unwrap(), "modern");
    assert_eq!(row.get::<_, Value>("tools")[0]["name"], "echo");

    let graph = json!({
        "nodes": [
            { "type": "trigger", "id": "start", "name": "Start", "position": { "x": 0, "y": 0 }, "config": { "kind": "manual" } },
            { "type": "tool", "id": "echo", "name": "Echo", "position": { "x": 0, "y": 100 },
              "config": { "tool": "worker_mcp.echo", "args": { "text": "{{ $input.text }}" },
                          "retries": 0, "timeoutMs": 5000, "writeState": {} } },
            { "type": "output", "id": "out", "name": "Out", "position": { "x": 0, "y": 200 },
              "config": { "template": "{{ nodes.echo.output.echo }}" } }
        ],
        "edges": [
            { "id": "e1", "source": "start", "target": "echo" },
            { "id": "e2", "source": "echo", "target": "out" }
        ],
        "state": {}
    });
    let wf = client
        .query_one(
            "insert into workflows (tenant_id, name, sample_input, current_version) \
             values ($1::text::uuid, 'MCP tool test', '{\"text\":\"\"}', 1) returning id::text",
            &[&fx.tenant],
        )
        .await
        .unwrap();
    let wf_id: String = wf.get(0);
    let version = client
        .query_one(
            "insert into workflow_versions (tenant_id, workflow_id, version, graph) \
             values ($1::text::uuid, $2::text::uuid, 1, $3) returning id::text",
            &[&fx.tenant, &wf_id, &graph],
        )
        .await
        .unwrap();
    let version_id: String = version.get(0);

    let run_id = enqueue(
        &fx.db,
        &fx.tenant,
        &wf_id,
        &version_id,
        json!({ "text": "hello from the run" }),
    )
    .await;
    run_claimed(&fx, &pair.private_key, open_net).await;
    assert_eq!(run_status(&fx.db, &run_id).await, "succeeded");
    let output: Value = client
        .query_one(
            "select output from runs where id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(output, "hello from the run");

    client
        .execute("delete from workflows where id = $1::text::uuid", &[&wf_id])
        .await
        .unwrap();
    client
        .execute(
            "delete from mcp_servers where id = $1::text::uuid",
            &[&server_id],
        )
        .await
        .unwrap();
}

async fn create_workflow(db: &Db, tenant: &str, name: &str, graph: Value) -> (String, String) {
    let mut client = db.client().await.unwrap();
    let tx = begin_tenant(&mut client, tenant).await.unwrap();
    let wf = tx
        .query_one(
            "insert into workflows (tenant_id, name, sample_input, current_version) \
             values ($1::text::uuid, $2, '{\"text\":\"\"}', 1) returning id::text",
            &[&tenant, &name],
        )
        .await
        .unwrap();
    let wf_id: String = wf.get(0);
    let version = tx
        .query_one(
            "insert into workflow_versions (tenant_id, workflow_id, version, graph) \
             values ($1::text::uuid, $2::text::uuid, 1, $3) returning id::text",
            &[&tenant, &wf_id, &graph],
        )
        .await
        .unwrap();
    tx.commit().await.unwrap();
    (wf_id, version.get(0))
}

#[tokio::test]
async fn a_sub_workflow_node_runs_the_current_version_of_another_workflow() {
    let Some(fx) = fixture().await else {
        eprintln!("skipped: DATABASE_URL is not set or the seed data is missing");
        return;
    };
    let at = json!({ "x": 0, "y": 0 });
    let child = json!({
        "nodes": [
            { "type": "trigger", "id": "start", "name": "Start", "position": at, "config": { "kind": "manual" } },
            { "type": "output", "id": "out", "name": "Out", "position": at, "config": { "template": "Hello {{ $input.text }}" } }
        ],
        "edges": [{ "id": "e1", "source": "start", "target": "out" }],
        "state": {}
    });
    let (child_id, _) = create_workflow(&fx.db, &fx.tenant, "Sub-workflow child", child).await;
    let parent = json!({
        "nodes": [
            { "type": "trigger", "id": "start", "name": "Start", "position": at, "config": { "kind": "manual" } },
            { "type": "subworkflow", "id": "greet", "name": "Greet", "position": at,
              "config": { "workflowId": child_id, "input": "{{ $item }}", "items": "{{ $input.names }}",
                          "maxItems": 50, "concurrency": 2, "writeState": {} } },
            { "type": "output", "id": "out", "name": "Out", "position": at, "config": { "template": "{{ nodes.greet.output.results }}" } }
        ],
        "edges": [
            { "id": "e1", "source": "start", "target": "greet" },
            { "id": "e2", "source": "greet", "target": "out" }
        ],
        "state": {}
    });
    let (wf, version) = create_workflow(&fx.db, &fx.tenant, "Sub-workflow parent", parent).await;
    let run_id = enqueue(
        &fx.db,
        &fx.tenant,
        &wf,
        &version,
        json!({ "names": ["a", "b", "c"] }),
    )
    .await;
    drain(&fx).await;

    assert_eq!(run_status(&fx.db, &run_id).await, "succeeded");
    let client = fx.db.client().await.unwrap();
    let row = client
        .query_one(
            "select output from runs where id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap();
    let output: Value = row.get(0);
    assert_eq!(output, json!(["Hello a", "Hello b", "Hello c"]));
    let steps = events(&fx.db, &run_id)
        .await
        .iter()
        .filter(|e| e["type"] == "subworkflow.node")
        .count();
    assert_eq!(steps, 6);

    let other = client
        .query_one(
            "insert into tenants (name, slug) values ('Other', $1) returning id::text",
            &[&format!("other-{}", &run_id[..8])],
        )
        .await
        .unwrap();
    {
        let other_tenant: String = other.get(0);
        let stranger = json!({
            "nodes": [
                { "type": "trigger", "id": "start", "name": "Start", "position": at, "config": { "kind": "manual" } },
                { "type": "subworkflow", "id": "greet", "name": "Greet", "position": at,
                  "config": { "workflowId": child_id, "input": "{{ $input }}", "maxItems": 50, "concurrency": 1, "writeState": {} } },
                { "type": "output", "id": "out", "name": "Out", "position": at, "config": { "template": "{{ nodes.greet.output }}" } }
            ],
            "edges": [
                { "id": "e1", "source": "start", "target": "greet" },
                { "id": "e2", "source": "greet", "target": "out" }
            ],
            "state": {}
        });
        let (wf, version) = create_workflow(&fx.db, &other_tenant, "Stranger", stranger).await;
        let run_id = enqueue(&fx.db, &other_tenant, &wf, &version, json!({ "text": "x" })).await;
        drain(&fx).await;
        assert_eq!(run_status(&fx.db, &run_id).await, "failed");
        let row = client
            .query_one(
                "select error from runs where id = $1::text::uuid",
                &[&run_id],
            )
            .await
            .unwrap();
        let error: Option<String> = row.get(0);
        assert_eq!(
            error.as_deref(),
            Some("Greet: The workflow of this node was not found. Select a workflow again.")
        );
    }
}

fn code_runner_server() -> String {
    use std::io::{BufRead, BufReader, Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut length = 0usize;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                    break;
                }
                if let Some(value) = line.to_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap_or(0);
                }
            }
            let mut body = vec![0u8; length];
            let _ = reader.read_exact(&mut body);
            let sent: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
            let key = sent["env"]["CRM_TOKEN"].as_str().unwrap_or("none");
            let reply = format!(
                "{}\n{}\n{}\n{}\n",
                json!({ "type": "log", "stream": "stdout", "text": format!("The token is {key}") }),
                json!({ "type": "text", "text": format!("Streamed {key}") }),
                json!({ "type": "usage", "inputTokens": 40, "outputTokens": 2 }),
                json!({ "type": "result", "ok": true, "retryable": false, "ms": 1,
                        "output": { "env": sent["env"], "language": sent["language"] } }),
            );
            let mut stream = stream;
            let _ = write!(
                stream,
                "HTTP/1.1 200 X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{reply}",
                reply.len()
            );
        }
    });
    url
}

#[tokio::test]
async fn a_code_node_gets_only_the_secrets_that_it_names() {
    let Some(fx) = fixture().await else {
        eprintln!("skipped: DATABASE_URL is not set or the seed data is missing");
        return;
    };
    let pair = switchyard_keyvault::generate_key_pair().unwrap();
    let public = switchyard_keyvault::load_public_key(&pair.public_key).unwrap();
    let seal = |text: &str| {
        serde_json::to_value(switchyard_keyvault::seal(text, &public, &fx.tenant).unwrap()).unwrap()
    };
    std::env::set_var("CODE_RUNNER_URL", code_runner_server());
    std::env::set_var("CODE_RUNNER_TOKEN", "worker-test-runner-token");

    let mut client = fx.db.client().await.unwrap();
    let tx = begin_tenant(&mut client, &fx.tenant).await.unwrap();
    tx.execute(
        "delete from connections where name in ('worker_code_crm', 'worker_code_other')",
        &[],
    )
    .await
    .unwrap();
    let mut connection_ids = Vec::new();
    for (name, secret) in [
        ("worker_code_crm", "crm-secret-token-789"),
        ("worker_code_other", "other-secret-token-000"),
    ] {
        let row = tx
            .query_one(
                "insert into connections (tenant_id, name, kind, host, sealed, masked) \
                 values ($1::text::uuid, $2, 'bearer', 'crm.example.com', $3, '…') returning id::text",
                &[&fx.tenant, &name, &seal(secret)],
            )
            .await
            .unwrap();
        connection_ids.push(row.get::<_, String>(0));
    }
    let key = tx
        .query_one(
            "insert into provider_keys (tenant_id, provider, label, model, base_url, sealed, masked) \
             values ($1::text::uuid, 'custom', 'Code node test', 'local-model', 'http://models.internal/v1', $2, 'mod…456') returning id::text",
            &[&fx.tenant, &seal("model-secret-key-456")],
        )
        .await
        .unwrap();
    let key_id: String = key.get(0);
    tx.commit().await.unwrap();
    drop(client);

    let at = json!({ "x": 0, "y": 0 });
    let graph = json!({
        "nodes": [
            { "type": "trigger", "id": "start", "name": "Start", "position": at, "config": { "kind": "manual" } },
            { "type": "code", "id": "work", "name": "Work", "position": at,
              "config": { "language": "typescript", "code": "export const main = () => 1;\n", "packages": [],
                          "secrets": [
                              { "name": "CRM_TOKEN", "kind": "connection", "id": connection_ids[0] },
                              { "name": "LLM_KEY", "kind": "model", "id": key_id }
                          ],
                          "retries": 0, "timeoutMs": 5000, "memoryMb": 256, "writeState": {} } },
            { "type": "output", "id": "out", "name": "Out", "position": at, "config": { "template": "{{ nodes.work.output }}" } }
        ],
        "edges": [
            { "id": "e1", "source": "start", "target": "work" },
            { "id": "e2", "source": "work", "target": "out" }
        ],
        "state": {}
    });
    let (wf, version) = create_workflow(&fx.db, &fx.tenant, "Code node test", graph).await;
    let open_net = NetPolicy {
        allow_private: true,
        demo_external: true,
    };
    let run_id = enqueue(&fx.db, &fx.tenant, &wf, &version, json!({ "text": "x" })).await;
    run_claimed(&fx, &pair.private_key, open_net).await;

    assert_eq!(run_status(&fx.db, &run_id).await, "succeeded");
    let client = fx.db.client().await.unwrap();
    let row = client
        .query_one(
            "select output, snapshot from runs where id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap();
    let output: Value = row.get("output");
    assert_eq!(output["language"], "typescript");
    assert_eq!(
        output["env"],
        json!({
            "CRM_TOKEN": "[redacted]",
            "LLM_KEY": "[redacted]",
            "LLM_KEY_BASE_URL": "http://models.internal/v1",
            "LLM_KEY_MODEL": "local-model"
        })
    );
    let evs = events(&fx.db, &run_id).await;
    let log = evs
        .iter()
        .find(|e| e["type"] == "node.log")
        .expect("a node.log event");
    assert_eq!(log["text"], "The token is [redacted]");
    let token = evs
        .iter()
        .find(|e| e["type"] == "node.token")
        .expect("a node.token event");
    assert_eq!(token["text"], "Streamed [redacted]");
    let done = evs
        .iter()
        .find(|e| e["type"] == "run.completed")
        .expect("a run.completed event");
    assert_eq!(done["tokens"], 42);
    let stored = format!(
        "{}{}{}",
        serde_json::to_string(&evs).unwrap(),
        output,
        row.get::<_, Value>("snapshot")
    );
    for secret in [
        "crm-secret-token-789",
        "other-secret-token-000",
        "model-secret-key-456",
    ] {
        assert!(!stored.contains(secret));
    }

    let refused = enqueue(&fx.db, &fx.tenant, &wf, &version, json!({ "text": "x" })).await;
    run_claimed(
        &fx,
        &pair.private_key,
        NetPolicy {
            allow_private: true,
            demo_external: false,
        },
    )
    .await;
    assert_eq!(run_status(&fx.db, &refused).await, "failed");
    let error: Option<String> = client
        .query_one(
            "select error from runs where id = $1::text::uuid",
            &[&refused],
        )
        .await
        .unwrap()
        .get(0);
    assert!(error.unwrap().contains("Code nodes are not available"));

    std::env::remove_var("CODE_RUNNER_URL");
    std::env::remove_var("CODE_RUNNER_TOKEN");
    client
        .execute("delete from workflows where id = $1::text::uuid", &[&wf])
        .await
        .unwrap();
    client
        .execute(
            "delete from connections where name in ('worker_code_crm', 'worker_code_other')",
            &[],
        )
        .await
        .unwrap();
    client
        .execute(
            "delete from provider_keys where id = $1::text::uuid",
            &[&key_id],
        )
        .await
        .unwrap();
}

async fn run_error(db: &Db, run_id: &str) -> String {
    let client = db.client().await.unwrap();
    let row = client
        .query_one(
            "select error from runs where id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap();
    row.get::<_, Option<String>>(0).unwrap_or_default()
}

async fn workspace(db: &Db, demo: bool) -> String {
    let client = db.client().await.unwrap();
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let slug = format!("worker-test-{stamp}");
    let row = client
        .query_one(
            "insert into tenants (slug, name, demo) values ($1, 'Worker test workspace', $2) returning id::text",
            &[&slug, &demo],
        )
        .await
        .unwrap();
    row.get(0)
}

async fn delete_workspace(db: &Db, tenant: &str) {
    let client = db.client().await.unwrap();
    client
        .execute("delete from tenants where id = $1::text::uuid", &[&tenant])
        .await
        .unwrap();
}

fn one_step_graph(step: Value) -> Value {
    json!({
        "nodes": [
            { "type": "trigger", "id": "start", "name": "Start", "position": { "x": 0, "y": 0 }, "config": { "kind": "manual" } },
            step,
            { "type": "output", "id": "out", "name": "Out", "position": { "x": 0, "y": 200 },
              "config": { "template": "{{ nodes.step.output }}" } }
        ],
        "edges": [
            { "id": "e1", "source": "start", "target": "step" },
            { "id": "e2", "source": "step", "target": "out" }
        ],
        "state": {}
    })
}

fn agent_step(model: &str, fallbacks: Value) -> Value {
    json!({ "type": "agent", "id": "step", "name": "Writer", "position": { "x": 0, "y": 100 },
            "config": { "persona": "writer", "instructions": "", "prompt": "{{ $input.text }}", "tools": [],
                        "model": model, "fallbacks": fallbacks, "retries": 0, "timeoutMs": 20000, "writeState": {} } })
}

#[tokio::test]
async fn a_user_workspace_refuses_the_simulated_model_and_the_sample_tools() {
    let Some(fx) = fixture().await else {
        eprintln!("DATABASE_URL not set; skipping");
        return;
    };
    let tenant = workspace(&fx.db, false).await;
    let cases = [
        (agent_step("simulated", json!([])), "has no model"),
        (
            agent_step(
                "00000000-0000-4000-8000-000000000000",
                json!([{ "model": "simulated" }]),
            ),
            "has a fallback with no model",
        ),
        (
            json!({ "type": "tool", "id": "step", "name": "Search", "position": { "x": 0, "y": 100 },
                    "config": { "tool": "kb.search", "args": { "query": "login" }, "retries": 0, "timeoutMs": 5000, "writeState": {} } }),
            "uses the tool kb.search",
        ),
    ];
    for (step, expected) in cases {
        let (wf, version) =
            create_workflow(&fx.db, &tenant, "Demo function test", one_step_graph(step)).await;
        let run_id = enqueue(&fx.db, &tenant, &wf, &version, json!({ "text": "Hello" })).await;
        drain(&fx).await;
        assert_eq!(run_status(&fx.db, &run_id).await, "failed");
        assert!(run_error(&fx.db, &run_id).await.contains(expected));
        let evs = events(&fx.db, &run_id).await;
        assert_eq!(evs.len(), 1);
        assert_eq!(evs[0]["type"], "run.completed");
        assert_eq!(evs[0]["status"], "failed");
    }
    delete_workspace(&fx.db, &tenant).await;

    let demo = workspace(&fx.db, true).await;
    let (wf, version) = create_workflow(
        &fx.db,
        &demo,
        "Demo function test",
        one_step_graph(agent_step("simulated", json!([]))),
    )
    .await;
    let run_id = enqueue(&fx.db, &demo, &wf, &version, json!({ "text": "Hello" })).await;
    drain(&fx).await;
    assert_eq!(run_status(&fx.db, &run_id).await, "succeeded");
    delete_workspace(&fx.db, &demo).await;
}

#[tokio::test]
async fn fault_injection_applies_only_in_a_demo_workspace() {
    let Some(fx) = fixture().await else {
        eprintln!("DATABASE_URL not set; skipping");
        return;
    };
    let pair = switchyard_keyvault::generate_key_pair().unwrap();
    let host = echo_api_server();
    let net = NetPolicy {
        allow_private: true,
        demo_external: true,
    };
    let chaos = json!({"failureRate":0.9,"malformedRate":0,"latencyMs":[0,0]});
    let step = json!({ "type": "http", "id": "step", "name": "Call the API", "position": { "x": 0, "y": 100 },
                       "config": { "method": "GET", "url": format!("http://{host}/items"), "headers": {}, "body": "",
                                   "retries": 0, "timeoutMs": 5000, "writeState": {} } });
    for (demo, expected) in [(false, "succeeded"), (true, "failed")] {
        let tenant = workspace(&fx.db, demo).await;
        let (wf, version) = create_workflow(
            &fx.db,
            &tenant,
            "Fault injection test",
            one_step_graph(step.clone()),
        )
        .await;
        let run_id = enqueue_with_chaos(
            &fx.db,
            &tenant,
            &wf,
            &version,
            json!({ "text": "Hello" }),
            chaos.clone(),
        )
        .await;
        run_claimed(&fx, &pair.private_key, net).await;
        assert_eq!(run_status(&fx.db, &run_id).await, expected);
        if demo {
            assert!(run_error(&fx.db, &run_id).await.contains("429 (simulated)"));
        }
        delete_workspace(&fx.db, &tenant).await;
    }
}
