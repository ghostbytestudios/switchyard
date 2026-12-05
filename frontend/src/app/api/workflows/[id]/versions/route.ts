import { listVersions } from '@switchyard/api';
import { getCtx, route } from '@/lib/server';

type Params = { params: Promise<{ id: string }> };

export const GET = route(async (_req: Request, { params }: Params) => listVersions(await getCtx(), (await params).id));
