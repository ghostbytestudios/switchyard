use anyhow::{Context, Result};
use deadpool_postgres::Transaction;
use deadpool_postgres::{Manager, ManagerConfig, Object, Pool, RecyclingMethod};
use native_tls::TlsConnector;
use postgres_native_tls::MakeTlsConnector;
use tokio_postgres::{Config, NoTls};

#[derive(Clone)]
pub struct Db {
    pool: Pool,
}

fn uses_tls(url: &str) -> bool {
    url.contains("sslmode=require")
}

impl Db {
    pub fn connect(url: &str, max_size: usize) -> Result<Db> {
        let config: Config = url
            .parse()
            .context("DATABASE_URL is not a valid connection string")?;
        let mgr_config = ManagerConfig {
            recycling_method: RecyclingMethod::Fast,
        };
        let manager = if uses_tls(url) {
            let connector = MakeTlsConnector::new(TlsConnector::new()?);
            Manager::from_config(config, connector, mgr_config)
        } else {
            Manager::from_config(config, NoTls, mgr_config)
        };
        let pool = Pool::builder(manager).max_size(max_size).build()?;
        Ok(Db { pool })
    }

    pub async fn client(&self) -> Result<Object> {
        Ok(self.pool.get().await?)
    }
}

pub async fn begin_tenant<'a>(client: &'a mut Object, tenant_id: &str) -> Result<Transaction<'a>> {
    let tx = client.transaction().await?;
    tx.batch_execute("set local role switchyard_app").await?;
    tx.execute(
        "select set_config('app.tenant_id', $1, true)",
        &[&tenant_id],
    )
    .await?;
    Ok(tx)
}
