import { removeMember, setMemberRole } from '@switchyard/api';
import { getCtx, readJson, route } from '@/lib/server';

type Params = { params: Promise<{ userId: string }> };

export const PATCH = route(async (req: Request, { params }: Params) => {
  const body = (await readJson(req)) as { role?: string };
  return setMemberRole(await getCtx(), (await params).userId, String(body.role ?? ''));
});

export const DELETE = route(async (_req: Request, { params }: Params) => removeMember(await getCtx(), (await params).userId));
