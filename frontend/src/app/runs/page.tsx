import Link from 'next/link';
import { redirect } from 'next/navigation';
import { listAllRuns } from '@switchyard/api';
import { AppShell } from '@/components/AppShell';
import { getCtx, tryGetSession } from '@/lib/server';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Runs' };

export default async function RunsPage() {
  const session = await tryGetSession();
  if (!session) redirect('/login');
  const runs = await listAllRuns(await getCtx(session));
  const demo = session.active.demo;
  const fmt = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });
  const money = new Intl.NumberFormat('en', { style: 'currency', currency: 'USD', minimumFractionDigits: 4 });

  return (
    <AppShell session={session} section="Runs">
      <main className="page">
        <section aria-labelledby="runs-h" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="section-head">
            <h1 id="runs-h" className="grow" style={{ fontSize: 20 }}>Runs in {session.active.name}</h1>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            {demo ? 'Tokens and cost are simulated estimates.' : 'The cost is an estimate.'}
          </p>
          {runs.length === 0 ? (
            <p className="muted">No runs yet. Open a workflow and start one.</p>
          ) : (
            <ul className="list">
              {runs.map((r) => (
                <li key={r.id}>
                  <div className="row">
                    <div className="grow">
                      <div className="title">
                        <Link href={`/workflows/${r.workflowId}`}>{r.workflowName}</Link>
                      </div>
                      <div className="mono muted">{r.id}</div>
                    </div>
                    <span className="badge" data-status={r.status}>{r.status}</span>
                    <span className="num" title={demo ? 'Simulated tokens' : 'Tokens'}>{r.tokens.toLocaleString('en')} tok</span>
                    <span className="num" title={demo ? 'Simulated cost' : 'Estimated cost'}>{money.format(Number(r.costUsd))}</span>
                    <span className="muted" style={{ fontSize: 12 }}>{fmt.format(r.createdAt)}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </AppShell>
  );
}
