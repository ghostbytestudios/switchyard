import { setVariable } from '@switchyard/api';
import { getCtx, readJson, route } from '@/lib/server';

export const POST = route(async (req: Request) => {
  const body = (await readJson(req)) as { key?: string; value?: string };
  return setVariable(await getCtx(), String(body.key ?? '').trim(), String(body.value ?? ''));
});
