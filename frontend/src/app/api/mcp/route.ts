import { saveMcpServer } from '@switchyard/api';
import { getCtx, readJson, route } from '@/lib/server';

export const POST = route(async (req: Request) => {
  const body = (await readJson(req)) as { name?: string; url?: string; connectionId?: string | null };
  return saveMcpServer(await getCtx(), {
    name: String(body.name ?? ''),
    url: String(body.url ?? ''),
    connectionId: typeof body.connectionId === 'string' ? body.connectionId : null,
  });
});
