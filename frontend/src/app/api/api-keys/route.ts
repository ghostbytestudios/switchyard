import { createApiKey } from '@switchyard/api';
import { getCtx, readJson, route } from '@/lib/server';

export const POST = route(async (req: Request) => {
  const body = (await readJson(req)) as { name?: unknown };
  return createApiKey(await getCtx(), typeof body.name === 'string' ? body.name : '');
});
