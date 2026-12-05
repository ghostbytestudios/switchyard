import { getPublicRun, listPublicRunEvents, listRunEvents } from '@switchyard/api';
import { eventStream, startAfter } from '@/lib/event-stream';
import { numberParam, v1 } from '@/lib/v1';

type Params = { id: string };

export const dynamic = 'force-dynamic';

function wantsStream(req: Request): boolean {
  const stream = new URL(req.url).searchParams.get('stream');
  if (stream !== null) return stream !== '0' && stream !== 'false';
  return (req.headers.get('accept') ?? '').includes('text/event-stream');
}

export const GET = v1<Params>(async (ctx, req, { id }) => {
  if (!wantsStream(req)) return listPublicRunEvents(ctx, id, numberParam(req, 'after'), numberParam(req, 'limit'));
  await getPublicRun(ctx, id);
  return eventStream(req, startAfter(req), (after) => listRunEvents(ctx, id, after));
});
