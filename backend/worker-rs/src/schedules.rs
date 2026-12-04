use anyhow::Result;
use chrono::Utc;
use chrono_tz::Tz;
use rand::Rng;
use serde_json::{json, Value};

use crate::cron::CronSpec;
use crate::db::{begin_tenant, Db};
use crate::queue::RUN_EXECUTE;

const DEFAULT_CHAOS: &str = r#"{"failureRate":0,"malformedRate":0,"latencyMs":[0,0]}"#;

struct ScheduleRow {
    workflow_id: String,
    tenant_id: String,
    cron: String,
    timezone: String,
    due: bool,
}

pub async fn tick(db: &Db) -> Result<usize> {
    let rows = {
        let client = db.client().await?;
        client
            .query(
                "select workflow_id::text, tenant_id::text, cron, timezone, \
                 (next_run_at is not null and next_run_at <= now()) as due \
                 from workflow_schedules",
                &[],
            )
            .await?
    };
    let schedules: Vec<ScheduleRow> = rows
        .into_iter()
        .map(|r| ScheduleRow {
            workflow_id: r.get("workflow_id"),
            tenant_id: r.get("tenant_id"),
            cron: r.get("cron"),
            timezone: r.get("timezone"),
            due: r.get("due"),
        })
        .collect();

    let mut fired = 0;
    for row in schedules {
        let tz: Tz = row.timezone.parse().unwrap_or(chrono_tz::UTC);
        let spec = match CronSpec::parse(&row.cron) {
            Ok(spec) => spec,
            Err(err) => {
                eprintln!(
                    "schedule {} has an invalid cron \"{}\": {}",
                    row.workflow_id, row.cron, err
                );
                continue;
            }
        };
        if row.due {
            match start_scheduled_run(db, &row.tenant_id, &row.workflow_id).await {
                Ok(Some(run_id)) => {
                    fired += 1;
                    println!("schedule {} started run {}", row.workflow_id, run_id);
                }
                Ok(None) => println!("schedule {} has no schedule node, skipped", row.workflow_id),
                Err(err) => eprintln!("schedule {} failed to start: {}", row.workflow_id, err),
            }
        }
        let next = spec.next_after(Utc::now(), tz);
        let client = db.client().await?;
        client
            .execute(
                "update workflow_schedules set next_run_at = $2 where workflow_id = $1::text::uuid",
                &[&row.workflow_id, &next],
            )
            .await?;
    }
    Ok(fired)
}

async fn start_scheduled_run(
    db: &Db,
    tenant_id: &str,
    workflow_id: &str,
) -> Result<Option<String>> {
    let mut client = db.client().await?;
    let tx = begin_tenant(&mut client, tenant_id).await?;

    let Some(version) = tx
        .query_opt(
            "select v.id::text as version_id, v.graph from workflow_versions v \
             join workflows w on w.id = v.workflow_id and v.version = w.current_version \
             where w.id = $1::text::uuid",
            &[&workflow_id],
        )
        .await?
    else {
        tx.rollback().await.ok();
        return Ok(None);
    };
    let version_id: String = version.get("version_id");
    let graph: Value = version.get("graph");
    let schedule_node = graph
        .get("nodes")
        .and_then(Value::as_array)
        .and_then(|nodes| {
            nodes
                .iter()
                .find(|n| n.get("type").and_then(Value::as_str) == Some("schedule"))
        });
    let Some(node) = schedule_node else {
        tx.rollback().await.ok();
        return Ok(None);
    };
    let input = node
        .pointer("/config/input")
        .cloned()
        .unwrap_or_else(|| json!({ "text": "" }));
    let seed: i32 = rand::thread_rng().gen_range(1..i32::MAX);
    let chaos: Value = serde_json::from_str(DEFAULT_CHAOS).unwrap();

    let run = tx
        .query_one(
            "insert into runs (tenant_id, workflow_id, version_id, input, seed, chaos, created_by) \
             values ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4, $5, $6, null) returning id::text",
            &[&tenant_id, &workflow_id, &version_id, &input, &seed, &chaos],
        )
        .await?;
    let run_id: String = run.get("id");
    tx.execute(
        "insert into jobs (tenant_id, kind, payload) values ($1::text::uuid, $2, $3)",
        &[&tenant_id, &RUN_EXECUTE, &json!({ "runId": run_id })],
    )
    .await?;
    tx.execute(
        "insert into audit_log (tenant_id, actor, action, target, data) \
         values ($1::text::uuid, null, 'run.started', $2, $3)",
        &[
            &tenant_id,
            &run_id,
            &json!({ "via": "schedule", "workflowId": workflow_id, "seed": seed }),
        ],
    )
    .await?;
    tx.commit().await?;
    Ok(Some(run_id))
}
