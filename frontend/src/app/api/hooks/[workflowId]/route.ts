import { ApiError, triggerWithApiKey } from '@switchyard/api';
import { getDb, readJson, route } from '@/lib/server';

type Params = { params: Promise<{ workflowId: string }> };

/**
 * Webhook trigger, for calling a workflow from other systems:
 *   curl -X POST https://<site>/api/hooks/<workflowId> \
 *     -H "Authorization: Bearer sy_..." -d '{"input":{"text":"..."}}'
 */
export const POST = route(async (req: Request, { params }: Params) => {
  const auth = req.headers.get('authorization') ?? '';
  const key = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!key) throw new ApiError(401, 'Send a workspace API key as "Authorization: Bearer <key>".');
  return triggerWithApiKey(getDb(), key, (await params).workflowId, await readJson(req));
});
