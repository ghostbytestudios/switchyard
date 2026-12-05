import { deleteWebhook } from '@switchyard/api';
import { getCtx, route } from '@/lib/server';

type Params = { params: Promise<{ id: string }> };

export const DELETE = route(async (_req: Request, { params }: Params) => deleteWebhook(await getCtx(), (await params).id));
