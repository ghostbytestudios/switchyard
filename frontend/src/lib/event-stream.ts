import 'server-only';
import type { StoredRunEvent } from '@switchyard/shared';

const STREAM_MS = 20_000;
const POLL_MS = 350;

export function startAfter(req: Request): number {
  return Number(req.headers.get('last-event-id') ?? new URL(req.url).searchParams.get('after') ?? 0) || 0;
}

export function eventStream(req: Request, after: number, read: (after: number) => Promise<StoredRunEvent[]>): Response {
  const encoder = new TextEncoder();
  let cursor = after;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const deadline = Date.now() + STREAM_MS;
      controller.enqueue(encoder.encode('retry: 500\n\n'));
      try {
        while (Date.now() < deadline && !req.signal.aborted) {
          const events = await read(cursor);
          for (const e of events) {
            cursor = e.id;
            controller.enqueue(encoder.encode(`id: ${e.id}\ndata: ${JSON.stringify(e)}\n\n`));
          }
          const last = events.at(-1);
          if (last?.type === 'run.completed' && last.status !== 'waiting') break;
          if (events.length === 0) controller.enqueue(encoder.encode(': keep-alive\n\n'));
          await new Promise((r) => setTimeout(r, POLL_MS));
        }
      } catch (err) {
        console.error('event stream failed', err);
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    },
  });
}
