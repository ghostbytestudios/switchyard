import pg from 'pg';
import { RUN_CANCEL_CHANNEL } from '@switchyard/db';

const controllers = new Map<string, AbortController>();

let client: pg.Client | null = null;
let connecting: Promise<pg.Client> | null = null;

function connect(url: string): Promise<pg.Client> {
  connecting ??= (async () => {
    const next = new pg.Client({
      connectionString: url,
      ssl: /sslmode=require/.test(url) ? { rejectUnauthorized: true } : undefined,
      application_name: 'switchyard-worker-cancel',
    });
    next.on('notification', (msg) => {
      if (msg.channel !== RUN_CANCEL_CHANNEL || !msg.payload) return;
      controllers.get(msg.payload)?.abort(new Error('Run cancelled'));
    });
    next.on('error', (err) => console.error('cancel listener:', err));
    await next.connect();
    await next.query(`listen ${RUN_CANCEL_CHANNEL}`);
    client = next;
    return next;
  })();
  return connecting;
}

export async function watchCancel(
  runId: string,
  controller: AbortController,
  url = process.env.DATABASE_URL,
): Promise<() => void> {
  if (!url) return () => {};
  await connect(url);
  controllers.set(runId, controller);
  return () => {
    controllers.delete(runId);
  };
}

export async function stopCancelListener(): Promise<void> {
  const open = client ?? (connecting ? await connecting.catch(() => null) : null);
  client = null;
  connecting = null;
  controllers.clear();
  if (open) await open.end().catch(() => {});
}
