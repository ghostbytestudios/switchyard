import { getWorkflow, saveVersion } from '@switchyard/api';
import { getCtx, readJson, route } from '@/lib/server';

type Params = { params: Promise<{ id: string }> };

export const GET = route(async (_req: Request, { params }: Params) => getWorkflow(await getCtx(), (await params).id));

/** Save the graph as a new version. Body: { graph }. */
export const PUT = route(async (req: Request, { params }: Params) => {
  const body = (await readJson(req)) as { graph?: unknown };
  return saveVersion(await getCtx(), (await params).id, body.graph);
});
