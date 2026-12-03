import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createBoss, ensureQueues } from './queue';

const dir = fileURLToPath(new URL('../../../infra/db/migrations/', import.meta.url));
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set.');

const boss = createBoss('migrator', url);
await boss.start();
try {
  await ensureQueues(boss);
  console.log('pg-boss schema and queues up to date');
} finally {
  await boss.stop({ graceful: false, close: true });
}

const client = new pg.Client({ connectionString: url, ssl: /sslmode=require/.test(url) ? { rejectUnauthorized: true } : undefined });
await client.connect();
try {
  await client.query(`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`);
  const done = new Set((await client.query<{ name: string }>('select name from schema_migrations')).rows.map((r) => r.name));
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    if (done.has(file)) continue;
    const body = await readFile(dir + file, 'utf8');
    await client.query('begin');
    try {
      await client.query(body);
      await client.query('insert into schema_migrations (name) values ($1)', [file]);
      await client.query('commit');
      console.log(`applied ${file}`);
    } catch (err) {
      await client.query('rollback');
      throw new Error(`${file} failed: ${(err as Error).message}`);
    }
  }
  console.log('migrations up to date');
} finally {
  await client.end();
}
