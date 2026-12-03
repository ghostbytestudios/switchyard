import { listRunEvents } from '@switchyard/api';
import { getCtx, route } from '@/lib/server';

type Params = { params: Promise<{ id: string }> };

export const dynamic = 'force-dynamic';

const STREAM_MS = 20_000;
const POLL_MS = 350;

export const GET = route(async (req: Request, { params }: Params) => {
  const ctx = await getCtx();
  const { id } = await params;
  let after = Number(req.headers.get('last-event-id') ?? new URL(req.url).searchParams.get('after') ?? 0) || 0;
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const deadline = Date.now() + STREAM_MS;
      controller.enqueue(encoder.encode('retry: 500\n\n'));
      try {
        while (Date.now() < deadline && !req.signal.aborted) {
          const events = await listRunEvents(ctx, id, after);
          for (const e of events) {
            after = e.id;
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
});
