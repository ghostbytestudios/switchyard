import { deleteMcpServer, refreshMcpServer } from '@switchyard/api';
import { getCtx, route } from '@/lib/server';

type Params = { params: Promise<{ id: string }> };

export const POST = route(async (_req: Request, { params }: Params) => refreshMcpServer(await getCtx(), (await params).id));

export const DELETE = route(async (_req: Request, { params }: Params) => deleteMcpServer(await getCtx(), (await params).id));
