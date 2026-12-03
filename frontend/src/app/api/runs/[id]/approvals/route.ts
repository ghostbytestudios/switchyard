import { ApiError, decideApproval } from '@switchyard/api';
import { getCtx, readJson, route } from '@/lib/server';

type Params = { params: Promise<{ id: string }> };

/** Body: { nodeId, decision: "approved" | "rejected", comment? }. */
export const POST = route(async (req: Request, { params }: Params) => {
  const body = (await readJson(req)) as { nodeId?: string; decision?: string; comment?: string };
  if (body.decision !== 'approved' && body.decision !== 'rejected') {
    throw new ApiError(400, 'decision must be "approved" or "rejected".');
  }
  return decideApproval(await getCtx(), (await params).id, String(body.nodeId ?? ''), body.decision, body.comment);
});
