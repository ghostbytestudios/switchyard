import { deleteWorkflow, getWorkflow, renameWorkflow, saveVersion } from '@switchyard/api';
import { getCtx, readJson, route } from '@/lib/server';

type Params = { params: Promise<{ id: string }> };

export const GET = route(async (_req: Request, { params }: Params) => getWorkflow(await getCtx(), (await params).id));

export const PUT = route(async (req: Request, { params }: Params) => {
  const body = (await readJson(req)) as { graph?: unknown };
  return saveVersion(await getCtx(), (await params).id, body.graph);
});

export const PATCH = route(async (req: Request, { params }: Params) => {
  const body = ((await readJson(req)) ?? {}) as { name?: unknown; description?: unknown };
  return renameWorkflow(await getCtx(), (await params).id, body);
});

export const DELETE = route(async (_req: Request, { params }: Params) => deleteWorkflow(await getCtx(), (await params).id));
