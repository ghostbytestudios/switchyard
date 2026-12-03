import { addMember } from '@switchyard/api';
import { getCtx, readJson, route } from '@/lib/server';

export const POST = route(async (req: Request) => {
  const body = (await readJson(req)) as { email?: string; role?: string };
  return addMember(await getCtx(), String(body.email ?? ''), String(body.role ?? 'viewer'));
});
