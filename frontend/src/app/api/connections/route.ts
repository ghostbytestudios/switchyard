import { saveConnection } from '@switchyard/api';
import { getCtx, readJson, route } from '@/lib/server';

export const POST = route(async (req: Request) => {
  const body = (await readJson(req)) as { name?: string; kind?: string; host?: string; param?: string; secret?: string };
  return saveConnection(await getCtx(), {
    name: String(body.name ?? ''),
    kind: String(body.kind ?? 'bearer'),
    host: String(body.host ?? ''),
    param: typeof body.param === 'string' ? body.param : undefined,
    secret: String(body.secret ?? ''),
  });
});
