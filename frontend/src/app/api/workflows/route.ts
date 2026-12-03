import { createFromTemplate, listTemplates, listWorkflows } from '@switchyard/api';
import { getCtx, readJson, route } from '@/lib/server';

export const GET = route(async () => ({ workflows: await listWorkflows(await getCtx()), templates: listTemplates() }));

export const POST = route(async (req: Request) => {
  const body = (await readJson(req)) as { template?: string };
  return createFromTemplate(await getCtx(), String(body.template ?? ''));
});
