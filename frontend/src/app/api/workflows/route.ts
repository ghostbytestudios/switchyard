import { ApiError, createBlank, createFromTemplate, duplicateWorkflow, importWorkflow, listTemplates, listWorkflows } from '@switchyard/api';
import { getCtx, getSession, readJson, route } from '@/lib/server';

type Body = { template?: unknown; name?: unknown; description?: unknown; import?: unknown; duplicateOf?: unknown };

export const GET = route(async () => {
  const session = await getSession();
  return { workflows: await listWorkflows(await getCtx(session)), templates: session.active.demo ? listTemplates() : [] };
});

export const POST = route(async (req: Request) => {
  const body = ((await readJson(req)) ?? {}) as Body;
  const ctx = await getCtx();
  if (body.import !== undefined) return importWorkflow(ctx, body.import);
  if (body.duplicateOf !== undefined) return duplicateWorkflow(ctx, String(body.duplicateOf));
  if (body.template !== undefined) return createFromTemplate(ctx, String(body.template));
  if (body.name !== undefined) return createBlank(ctx, body);
  throw new ApiError(400, 'Give a name, a template, a workflow to duplicate or a file to import.');
});
