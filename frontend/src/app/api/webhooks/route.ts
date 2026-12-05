import { createWebhook } from '@switchyard/api';
import { getCtx, readJson, route } from '@/lib/server';

const text = (value: unknown) => (typeof value === 'string' ? value : '');

export const POST = route(async (req: Request) => {
  const body = (await readJson(req)) as Record<string, unknown>;
  return createWebhook(await getCtx(), {
    name: text(body.name),
    workflowId: text(body.workflowId),
    scheme: text(body.scheme),
    header: text(body.header),
    secret: text(body.secret),
  });
});
