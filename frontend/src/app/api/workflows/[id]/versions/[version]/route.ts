import { getVersion } from '@switchyard/api';
import { getCtx, route } from '@/lib/server';

type Params = { params: Promise<{ id: string; version: string }> };

export const GET = route(async (_req: Request, { params }: Params) => {
  const { id, version } = await params;
  return getVersion(await getCtx(), id, Number(version));
});
