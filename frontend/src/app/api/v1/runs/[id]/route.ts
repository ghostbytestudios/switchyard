import { getPublicRun } from '@switchyard/api';
import { v1 } from '@/lib/v1';

type Params = { id: string };

export const dynamic = 'force-dynamic';

export const GET = v1<Params>(async (ctx, _req, { id }) => getPublicRun(ctx, id));
