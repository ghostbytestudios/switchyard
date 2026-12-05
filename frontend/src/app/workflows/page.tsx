import Link from 'next/link';
import { redirect } from 'next/navigation';
import { listTemplates, listWorkflows } from '@switchyard/api';
import { AppShell } from '@/components/AppShell';
import { UseTemplateButton } from '@/components/UseTemplateButton';
import { NewWorkflow } from '@/components/workflows/NewWorkflow';
import { WorkflowActions } from '@/components/workflows/WorkflowActions';
import { getCtx, tryGetSession } from '@/lib/server';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Workflows' };

export default async function WorkflowsPage() {
  const session = await tryGetSession();
  if (!session) redirect('/login');
  const workflows = await listWorkflows(await getCtx(session));
  const canEdit = session.active.role === 'owner' || session.active.role === 'editor';
  const fmt = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <AppShell session={session}>
      <main className="page">
        <section aria-labelledby="wf-h" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="section-head">
            <h1 id="wf-h" className="grow" style={{ fontSize: 20 }}>Workflows in {session.active.name}</h1>
            {canEdit && <NewWorkflow />}
          </div>
          {workflows.length === 0 ? (
            <p className="muted">
              {!canEdit
                ? 'No workflows yet.'
                : session.active.demo
                  ? 'No workflows yet. Select New workflow to start with an empty canvas, or start from a template below.'
                  : 'No workflows yet. Select New workflow to start with an empty canvas.'}
            </p>
          ) : (
            <ul className="list">
              {workflows.map((w) => (
                <li key={w.id}>
                  <div className="wf-row">
                    <Link href={`/workflows/${w.id}`}>
                      <div className="grow">
                        <div style={{ fontWeight: 600 }}>{w.name}</div>
                        <div className="muted" style={{ fontSize: 13 }}>{w.description}</div>
                      </div>
                      <span className="chip">v{w.currentVersion}</span>
                      <span className="muted" style={{ fontSize: 12 }}>Edited {fmt.format(w.updatedAt)}</span>
                    </Link>
                    {canEdit && <WorkflowActions id={w.id} name={w.name} description={w.description} />}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {session.active.demo && (
          <section aria-labelledby="tpl-h" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <h2 id="tpl-h" style={{ fontSize: 16 }}>Start from a template</h2>
            <div className="grid-cards">
              {listTemplates().map((t) => (
                <article key={t.slug} className="card">
                  <h3 style={{ fontSize: 14 }}>{t.name}</h3>
                  <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t.description}</p>
                  <UseTemplateButton slug={t.slug} disabled={!canEdit} />
                </article>
              ))}
            </div>
          </section>
        )}
      </main>
    </AppShell>
  );
}
