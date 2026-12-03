import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema';

export type Db = NodePgDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * A transaction that can only see one tenant's rows. Functions that take a
 * TenantTx cannot accidentally read across tenants: Postgres enforces it.
 */
export type TenantTx = Tx & { readonly __tenant: unique symbol };

export function createDb(url = process.env.DATABASE_URL) {
  if (!url) throw new Error('DATABASE_URL is not set.');
  const pool = new pg.Pool({
    connectionString: url,
    max: Number(process.env.DATABASE_POOL_MAX ?? 5),
    // Neon and other hosted Postgres require TLS; local Docker does not.
    ssl: /sslmode=require/.test(url) ? { rejectUnauthorized: true } : undefined,
  });
  return { pool, db: drizzle(pool, { schema }) };
}

/** Run fn inside a transaction scoped to one tenant by row-level security. */
export async function withTenant<T>(db: Db, tenantId: string, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`set local role switchyard_app`);
    await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
    return fn(tx as TenantTx);
  });
}
