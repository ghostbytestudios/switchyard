pub mod cancel;
pub mod config;
pub mod cron;
pub mod db;
pub mod events;
pub mod mcp_sync;
pub mod net;
pub mod providers;
pub mod queue;
pub mod redact;
pub mod runner;
pub mod sandbox;
pub mod schedules;
pub mod snapshot;
pub mod tools;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use tokio::sync::Semaphore;

use crate::cancel::CancelRegistry;
use crate::config::Config;
use crate::db::Db;

pub async fn run(config: Config) -> Result<()> {
    let db = Db::connect(&config.database_url, config.concurrency + 4)?;
    let registry = CancelRegistry::default();
    let shutdown = Arc::new(AtomicBool::new(false));
    let private_key = config.private_key.clone();
    let net = net::NetPolicy::from_env();

    tokio::spawn(health_server(db.clone(), config.port, config.concurrency));
    tokio::spawn(cancel_loop(db.clone(), registry.clone(), shutdown.clone()));
    tokio::spawn(schedule_loop(db.clone(), shutdown.clone()));
    tokio::spawn(mcp_sync_loop(
        db.clone(),
        private_key.clone(),
        net,
        shutdown.clone(),
    ));

    let semaphore = Arc::new(Semaphore::new(config.concurrency));
    println!(
        "worker listening on :{}, concurrency {}",
        config.port, config.concurrency
    );

    let signal = shutdown.clone();
    tokio::spawn(async move {
        wait_for_signal().await;
        println!("shutdown requested");
        signal.store(true, Ordering::Relaxed);
    });

    while !shutdown.load(Ordering::Relaxed) {
        let conn = db.client().await?;
        if let Err(err) = queue::reclaim_expired(&conn).await {
            eprintln!("reclaim failed: {err}");
        }
        let free = semaphore.available_permits();
        if free == 0 {
            tokio::time::sleep(Duration::from_millis(200)).await;
            continue;
        }
        let jobs = match queue::claim(&conn, free as i64).await {
            Ok(jobs) => jobs,
            Err(err) => {
                eprintln!("claim failed: {err}");
                tokio::time::sleep(Duration::from_secs(1)).await;
                continue;
            }
        };
        if jobs.is_empty() {
            tokio::time::sleep(Duration::from_secs(1)).await;
            continue;
        }
        for job in jobs {
            let permit = semaphore.clone().acquire_owned().await.unwrap();
            let db = db.clone();
            let registry = registry.clone();
            let private_key = private_key.clone();
            let flush_ms = config.flush_ms;
            tokio::spawn(async move {
                let _permit = permit;
                handle_job(&db, private_key.as_deref(), flush_ms, net, &registry, job).await;
            });
        }
    }

    drain(&semaphore, config.concurrency).await;
    println!("worker stopped");
    Ok(())
}

async fn handle_job(
    db: &Db,
    private_key: Option<&str>,
    flush_ms: u64,
    net: net::NetPolicy,
    registry: &CancelRegistry,
    job: queue::ClaimedJob,
) {
    let cancel = registry.register(&job.run_id);
    let result = runner::process_run(
        db,
        private_key,
        flush_ms,
        &job.tenant_id,
        &job.run_id,
        net,
        cancel,
    )
    .await;
    registry.unregister(&job.run_id);

    match result {
        Ok(status) => {
            let client = client_or_log(db).await;
            if let Err(err) = queue::complete(&client, job.id).await {
                eprintln!("completing job {} failed: {err}", job.id);
            }
            println!(
                "run {} -> {}",
                job.run_id,
                status.unwrap_or_else(|| "skipped".into())
            );
        }
        Err(err) => {
            let message = crate::redact::redact(&err.to_string(), &[]);
            eprintln!(
                "run {} failed on attempt {}: {}",
                job.run_id, job.attempts, message
            );
            record_run_error(db, &job.tenant_id, &job.run_id, &message).await;
            let client = client_or_log(db).await;
            if job.attempts <= queue::MAX_RETRIES {
                if let Err(e) = queue::retry(&client, job.id, job.attempts, &message).await {
                    eprintln!("requeueing job {} failed: {e}", job.id);
                }
            } else {
                if let Err(e) = queue::dead_letter(&client, job.id, &message).await {
                    eprintln!("dead-lettering job {} failed: {e}", job.id);
                }
                fail_run(db, &job.tenant_id, &job.run_id).await;
                eprintln!(
                    "run {} moved to the dead-letter queue and is marked failed",
                    job.run_id
                );
            }
        }
    }
}

async fn client_or_log(db: &Db) -> deadpool_postgres::Object {
    loop {
        match db.client().await {
            Ok(client) => return client,
            Err(err) => {
                eprintln!("waiting for a database connection: {err}");
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
        }
    }
}

async fn record_run_error(db: &Db, tenant_id: &str, run_id: &str, message: &str) {
    let Ok(mut client) = db.client().await else {
        return;
    };
    let Ok(tx) = db::begin_tenant(&mut client, tenant_id).await else {
        return;
    };
    let _ = tx
        .execute(
            "update runs set error = $2 where id = $1::text::uuid",
            &[&run_id, &message],
        )
        .await;
    let _ = tx.commit().await;
}

async fn fail_run(db: &Db, tenant_id: &str, run_id: &str) {
    let Ok(mut client) = db.client().await else {
        return;
    };
    let Ok(tx) = db::begin_tenant(&mut client, tenant_id).await else {
        return;
    };
    let _ = tx
        .execute(
            "update runs set status = 'failed', \
             error = coalesce(error, 'The run failed after every retry.'), finished_at = now() \
             where id = $1::text::uuid and status in ('queued', 'running')",
            &[&run_id],
        )
        .await;
    let _ = tx.commit().await;
}

async fn mcp_sync_loop(
    db: Db,
    private_key: Option<String>,
    net: net::NetPolicy,
    shutdown: Arc<AtomicBool>,
) {
    while !shutdown.load(Ordering::Relaxed) {
        tokio::time::sleep(Duration::from_secs(2)).await;
        if let Err(err) = mcp_sync::tick(&db, private_key.as_deref(), net).await {
            eprintln!("MCP sync failed: {err}");
        }
    }
}

async fn cancel_loop(db: Db, registry: CancelRegistry, shutdown: Arc<AtomicBool>) {
    while !shutdown.load(Ordering::Relaxed) {
        tokio::time::sleep(Duration::from_millis(500)).await;
        let ids = registry.in_flight();
        if ids.is_empty() {
            continue;
        }
        let Ok(client) = db.client().await else {
            continue;
        };
        let query =
            "select id::text from runs where status = 'cancelled' and id = any($1::text[]::uuid[])";
        match client.query(query, &[&ids]).await {
            Ok(rows) => {
                for row in rows {
                    let id: String = row.get(0);
                    registry.fire(&id);
                }
            }
            Err(err) => eprintln!("cancel poll failed: {err}"),
        }
    }
}

async fn schedule_loop(db: Db, shutdown: Arc<AtomicBool>) {
    while !shutdown.load(Ordering::Relaxed) {
        if let Err(err) = schedules::tick(&db).await {
            eprintln!("schedule pass failed: {err}");
        }
        for _ in 0..15 {
            if shutdown.load(Ordering::Relaxed) {
                break;
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    }
}

async fn drain(semaphore: &Arc<Semaphore>, concurrency: usize) {
    for _ in 0..600 {
        if semaphore.available_permits() >= concurrency {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

async fn wait_for_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let mut term = signal(SignalKind::terminate()).unwrap();
        let mut int = signal(SignalKind::interrupt()).unwrap();
        tokio::select! {
            _ = term.recv() => {},
            _ = int.recv() => {},
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

async fn health_server(db: Db, port: u16, concurrency: usize) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = match tokio::net::TcpListener::bind(("0.0.0.0", port)).await {
        Ok(listener) => listener,
        Err(err) => {
            eprintln!("health server failed to bind :{port}: {err}");
            return;
        }
    };
    loop {
        let Ok((mut socket, _)) = listener.accept().await else {
            continue;
        };
        let db = db.clone();
        tokio::spawn(async move {
            let mut buf = [0u8; 1024];
            let read = socket.read(&mut buf).await.unwrap_or(0);
            let request = String::from_utf8_lossy(&buf[..read]);
            let is_health = request.starts_with("GET /health");
            let (status_line, body) = if is_health {
                match depth_json(&db, concurrency).await {
                    Ok(body) => ("HTTP/1.1 200 OK", body),
                    Err(_) => (
                        "HTTP/1.1 503 Service Unavailable",
                        "{\"ok\":false}".to_string(),
                    ),
                }
            } else {
                ("HTTP/1.1 404 Not Found", String::new())
            };
            let response = format!(
                "{status_line}\r\ncontent-type: application/json\r\naccess-control-allow-origin: *\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = socket.write_all(response.as_bytes()).await;
            let _ = socket.shutdown().await;
        });
    }
}

async fn depth_json(db: &Db, concurrency: usize) -> Result<String> {
    let client = db.client().await?;
    let depth = queue::depth(&client).await?;
    Ok(format!(
        "{{\"ok\":true,\"concurrency\":{},\"queued\":{},\"active\":{},\"dead\":{}}}",
        concurrency, depth.queued, depth.active, depth.dead
    ))
}
