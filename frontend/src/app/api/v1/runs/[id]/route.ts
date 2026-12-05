import { getPublicRun, waitForPublicRun, waitSeconds } from '@switchyard/api';
import { maxWaitSeconds, numberParam, v1 } from '@/lib/v1';

type Params = { id: string };

export const dynamic = 'force-dynamic';

export const GET = v1<Params>(async (ctx, req, { id }) => {
  const seconds = waitSeconds(numberParam(req, 'wait'), maxWaitSeconds());
  return seconds > 0 ? waitForPublicRun(ctx, id, seconds, req.signal) : getPublicRun(ctx, id);
});
