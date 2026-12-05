import { createFromTemplate, listTemplates, listWorkflows } from '@switchyard/api';
import { getCtx, getSession, readJson, route } from '@/lib/server';

export const GET = route(async () => {
  const session = await getSession();
  return { workflows: await listWorkflows(await getCtx(session)), templates: session.active.demo ? listTemplates() : [] };
});

export const POST = route(async (req: Request) => {
  const body = (await readJson(req)) as { template?: string };
  return createFromTemplate(await getCtx(), String(body.template ?? ''));
});
