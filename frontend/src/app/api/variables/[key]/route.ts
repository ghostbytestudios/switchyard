import { deleteVariable } from '@switchyard/api';
import { getCtx, route } from '@/lib/server';

type Params = { params: Promise<{ key: string }> };

export const DELETE = route(async (_req: Request, { params }: Params) =>
  deleteVariable(await getCtx(), decodeURIComponent((await params).key)),
);
