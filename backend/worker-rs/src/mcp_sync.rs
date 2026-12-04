use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use switchyard_keyvault::load_private_key;

use crate::db::{begin_tenant, Db};
use crate::net::NetPolicy;
use crate::redact::redact;
use crate::tools::mcp::{McpClient, McpTool};
use crate::tools::open_connection;

struct Claimed {
    id: String,
    tenant_id: String,
    url: String,
    connection_id: Option<String>,
}

struct Listed {
    tools: Vec<McpTool>,
    protocol: Option<&'static str>,
}

async fn claim(db: &Db) -> Result<Vec<Claimed>> {
    let client = db.client().await?;
    let rows = client
        .query(
            "update mcp_servers set status = 'syncing', updated_at = now() where id in ( \
               select id from mcp_servers \
               where status = 'pending' or (status = 'syncing' and updated_at < now() - interval '2 minutes') \
               order by updated_at limit 5 for update skip locked \
             ) returning id::text, tenant_id::text, url, connection_id::text",
            &[],
        )
        .await?;
    Ok(rows
        .into_iter()
        .map(|row| Claimed {
            id: row.get("id"),
            tenant_id: row.get("tenant_id"),
            url: row.get("url"),
            connection_id: row.get("connection_id"),
        })
        .collect())
}

async fn list(
    db: &Db,
    private_key: Option<&str>,
    net: NetPolicy,
    server: &Claimed,
) -> Result<(Listed, Vec<String>)> {
    let mut client = db.client().await?;
    let tx = begin_tenant(&mut client, &server.tenant_id).await?;
    let tenant = tx
        .query_opt(
            "select external_access from tenants where id = $1::text::uuid",
            &[&server.tenant_id],
        )
        .await?;
    let connection_row = match &server.connection_id {
        Some(id) => {
            tx.query_opt(
                "select name, kind, host, param, sealed from connections where id = $1::text::uuid",
                &[id],
            )
            .await?
        }
        None => None,
    };
    tx.rollback().await.ok();

    let external = net.demo_external
        || tenant
            .map(|row| row.get::<_, bool>("external_access"))
            .unwrap_or(false);
    if !external {
        return Err(anyhow!("MCP servers are off in the demo workspace."));
    }
    let connection = match connection_row {
        Some(row) => {
            let private_key = private_key
                .ok_or_else(|| anyhow!("KEYVAULT_PRIVATE_KEY is not set on the worker."))?;
            let key = load_private_key(private_key)
                .map_err(|e| anyhow!("the worker private key does not load: {e}"))?;
            Some(open_connection(&row, &key, &server.tenant_id)?)
        }
        None => None,
    };
    let secrets: Vec<String> = connection.iter().map(|c| c.secret.clone()).collect();
    let url = server.url.clone();
    let listed = tokio::task::spawn_blocking(move || {
        let client = McpClient::new(net, &url, connection, None);
        client.list_tools().map(|tools| Listed {
            tools,
            protocol: client.protocol(),
        })
    })
    .await?;
    match listed {
        Ok(listed) => Ok((listed, secrets)),
        Err(failure) => Err(anyhow!(redact(&failure.message, &secrets))),
    }
}

async fn record(db: &Db, server: &Claimed, outcome: Result<(Listed, Vec<String>)>) -> Result<()> {
    let mut client = db.client().await?;
    let tx = begin_tenant(&mut client, &server.tenant_id).await?;
    match outcome {
        Ok((listed, secrets)) => {
            let tools: Vec<Value> = listed
                .tools
                .iter()
                .map(|t| json!({ "name": t.name, "description": t.description, "inputSchema": t.input_schema }))
                .collect();
            let stored: Value =
                serde_json::from_str(&redact(&Value::Array(tools).to_string(), &secrets))?;
            tx.execute(
                "update mcp_servers set status = 'ready', tools = $2, protocol = $3, last_error = null, \
                 synced_at = now(), updated_at = now() where id = $1::text::uuid and status = 'syncing'",
                &[&server.id, &stored, &listed.protocol],
            )
            .await?;
        }
        Err(err) => {
            let message: String = redact(&err.to_string(), &[]).chars().take(500).collect();
            tx.execute(
                "update mcp_servers set status = 'failed', last_error = $2, updated_at = now() \
                 where id = $1::text::uuid and status = 'syncing'",
                &[&server.id, &message],
            )
            .await?;
        }
    }
    tx.commit().await?;
    Ok(())
}

pub async fn tick(db: &Db, private_key: Option<&str>, net: NetPolicy) -> Result<usize> {
    let servers = claim(db).await?;
    let count = servers.len();
    for server in servers {
        let outcome = list(db, private_key, net, &server).await;
        record(db, &server, outcome).await?;
    }
    Ok(count)
}
