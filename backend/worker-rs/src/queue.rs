use anyhow::Result;
use deadpool_postgres::Object;

pub const RUN_EXECUTE: &str = "run.execute";
pub const MAX_RETRIES: i64 = 2;
const EXPIRE_SECONDS: i64 = 900;
const RETRY_DELAY: f64 = 5.0;
const RETRY_DELAY_MAX: f64 = 120.0;

pub struct ClaimedJob {
    pub id: i64,
    pub tenant_id: String,
    pub run_id: String,
    pub attempts: i64,
}

pub async fn reclaim_expired(client: &Object) -> Result<()> {
    client
        .execute(
            "update jobs set status = 'queued', locked_at = null \
             where status = 'running' and locked_at < now() - make_interval(secs => $1)",
            &[&(EXPIRE_SECONDS as f64)],
        )
        .await?;
    Ok(())
}

pub async fn claim(client: &Object, limit: i64) -> Result<Vec<ClaimedJob>> {
    let rows = client
        .query(
            "update jobs set status = 'running', locked_at = now(), attempts = attempts + 1 \
             where id in ( \
               select id from jobs \
               where status = 'queued' and kind = $1 and run_at <= now() \
               order by run_at limit $2 for update skip locked \
             ) \
             returning id, tenant_id::text, payload->>'runId' as run_id, attempts::bigint as attempts",
            &[&RUN_EXECUTE, &limit],
        )
        .await?;
    Ok(rows
        .into_iter()
        .map(|r| ClaimedJob {
            id: r.get("id"),
            tenant_id: r.get("tenant_id"),
            run_id: r.get::<_, Option<String>>("run_id").unwrap_or_default(),
            attempts: r.get("attempts"),
        })
        .collect())
}

pub async fn complete(client: &Object, id: i64) -> Result<()> {
    client
        .execute("delete from jobs where id = $1", &[&id])
        .await?;
    Ok(())
}

fn backoff_seconds(attempts: i64) -> f64 {
    (RETRY_DELAY * 2f64.powi((attempts - 1).max(0) as i32)).min(RETRY_DELAY_MAX)
}

pub async fn retry(client: &Object, id: i64, attempts: i64, error: &str) -> Result<()> {
    client
        .execute(
            "update jobs set status = 'queued', locked_at = null, last_error = $2, \
             run_at = now() + make_interval(secs => $3) where id = $1",
            &[&id, &error, &backoff_seconds(attempts)],
        )
        .await?;
    Ok(())
}

pub async fn dead_letter(client: &Object, id: i64, error: &str) -> Result<()> {
    client
        .execute(
            "update jobs set status = 'dead', locked_at = null, last_error = $2 where id = $1",
            &[&id, &error],
        )
        .await?;
    Ok(())
}

pub struct Depth {
    pub queued: i64,
    pub active: i64,
    pub dead: i64,
}

pub async fn depth(client: &Object) -> Result<Depth> {
    let row = client
        .query_one(
            "select \
               count(*) filter (where status = 'queued') as queued, \
               count(*) filter (where status = 'running') as active, \
               count(*) filter (where status = 'dead') as dead \
             from jobs where kind = $1",
            &[&RUN_EXECUTE],
        )
        .await?;
    Ok(Depth {
        queued: row.get("queued"),
        active: row.get("active"),
        dead: row.get("dead"),
    })
}
