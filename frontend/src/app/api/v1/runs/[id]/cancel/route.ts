import { cancelPublicRun } from '@switchyard/api';
import { v1 } from '@/lib/v1';

type Params = { id: string };

export const POST = v1<Params>(async (ctx, _req, { id }) => cancelPublicRun(ctx, id));
