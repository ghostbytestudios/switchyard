import { listRuns, startRun } from '@switchyard/api';
import { getCtx, readJson, route } from '@/lib/server';

type Params = { params: Promise<{ id: string }> };

export const GET = route(async (_req: Request, { params }: Params) => listRuns(await getCtx(), (await params).id));

/** Body: { input: { text }, seed?, chaos? }. Returns { id, seed }. */
export const POST = route(async (req: Request, { params }: Params) =>
  startRun(await getCtx(), (await params).id, await readJson(req)),
);
