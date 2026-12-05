import { listRunEvents } from '@switchyard/api';
import { eventStream, startAfter } from '@/lib/event-stream';
import { getCtx, route } from '@/lib/server';

type Params = { params: Promise<{ id: string }> };

export const dynamic = 'force-dynamic';

export const GET = route(async (req: Request, { params }: Params) => {
  const ctx = await getCtx();
  const { id } = await params;
  return eventStream(req, startAfter(req), (after) => listRunEvents(ctx, id, after));
});
