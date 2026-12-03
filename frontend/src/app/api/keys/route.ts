import { saveProviderKey } from '@switchyard/api';
import { getCtx, readJson, route } from '@/lib/server';

export const POST = route(async (req: Request) => {
  const body = (await readJson(req)) as { provider?: string; label?: string; key?: string };
  const provider = body.provider === 'openai' ? 'openai' : 'anthropic';
  return saveProviderKey(await getCtx(), provider, String(body.label ?? '').trim(), String(body.key ?? ''));
});
