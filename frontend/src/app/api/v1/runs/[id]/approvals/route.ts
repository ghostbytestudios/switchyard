import { decidePublicApproval } from '@switchyard/api';
import { v1, v1Body } from '@/lib/v1';

type Params = { id: string };

export const POST = v1<Params>(async (ctx, req, { id }) => decidePublicApproval(ctx, id, await v1Body(req)));
