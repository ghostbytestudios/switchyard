import { saveCustomTool } from '@switchyard/api';
import { getCtx, readJson, route } from '@/lib/server';

export const POST = route(async (req: Request) => {
  const body = (await readJson(req)) as Record<string, unknown>;
  return saveCustomTool(await getCtx(), {
    name: String(body.name ?? ''),
    description: String(body.description ?? ''),
    parameters: body.parameters,
    method: String(body.method ?? 'GET'),
    url: String(body.url ?? ''),
    headers: body.headers,
    body: typeof body.body === 'string' ? body.body : '',
    connectionId: typeof body.connectionId === 'string' ? body.connectionId : null,
  });
});
