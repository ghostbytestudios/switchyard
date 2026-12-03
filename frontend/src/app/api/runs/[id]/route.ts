import { cancelRun, getRun } from '@switchyard/api';
import { getCtx, route } from '@/lib/server';

type Params = { params: Promise<{ id: string }> };

export const GET = route(async (_req: Request, { params }: Params) => getRun(await getCtx(), (await params).id));

/** Cancel a queued, running or waiting run. */
export const DELETE = route(async (_req: Request, { params }: Params) => cancelRun(await getCtx(), (await params).id));
