import { notFound, redirect } from 'next/navigation';
import { ApiError, codeNodesEnabled, getWorkflow, listConnections, listProviderKeys, listWorkflows, listWorkspaceTools, workspaceExternal } from '@switchyard/api';
import { AppShell } from '@/components/AppShell';
import { Builder } from '@/components/builder/Builder';
import { getCtx, tryGetSession } from '@/lib/server';

export const dynamic = 'force-dynamic';

export default async function WorkflowPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await tryGetSession();
  if (!session) redirect('/login');
  const ctx = await getCtx(session);
  const data = await getWorkflow(ctx, id).catch((err) => {
    if (err instanceof ApiError && err.status === 404) notFound();
    throw err;
  });
  const models = (await listProviderKeys(ctx)).map((k) => ({ id: k.id, label: k.label, provider: k.provider, model: k.model }));
  const connections = (await listConnections(ctx)).map((c) => ({ id: c.id, name: c.name, host: c.host }));
  const workflows = (await listWorkflows(ctx)).filter((w) => w.id !== id).map((w) => ({ id: w.id, name: w.name }));
  const external = await workspaceExternal(ctx);
  const tools = (await listWorkspaceTools(ctx)).map(({ name, description }) => ({ name, description }));
  const role = session.active.role;

  return (
    <AppShell
      session={session}
      title={
        <>
          <span aria-hidden="true" className="muted">/</span>
          <h1>{data.workflow.name}</h1>
          <span className="chip">v{data.workflow.currentVersion}</span>
          <a href={`/api/workflows/${id}/export`} style={{ fontSize: 13 }}>Export JSON</a>
        </>
      }
    >
      <Builder
        workflowId={id}
        graph={data.version.graph}
        version={data.workflow.currentVersion}
        tools={tools}
        models={models}
        connections={connections}
        workflows={workflows}
        external={external}
        demo={session.active.demo}
        codeNodes={external && codeNodesEnabled()}
        sampleInput={data.workflow.sampleInput}
        latestRunId={data.recentRuns[0]?.id ?? null}
        canEdit={role === 'owner' || role === 'editor'}
        canApprove={role !== 'viewer'}
      />
    </AppShell>
  );
}
