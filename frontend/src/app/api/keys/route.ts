import { saveProviderKey } from '@switchyard/api';
import { getCtx, readJson, route } from '@/lib/server';

export const POST = route(async (req: Request) => {
  const body = (await readJson(req)) as { provider?: string; label?: string; key?: string; model?: string; baseUrl?: string };
  return saveProviderKey(await getCtx(), String(body.provider ?? 'anthropic'), String(body.label ?? '').trim(), String(body.key ?? ''), {
    model: typeof body.model === 'string' ? body.model : undefined,
    baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl : undefined,
  });
});
