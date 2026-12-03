import { redirect } from 'next/navigation';
import { listAudit } from '@switchyard/api';
import { AppShell } from '@/components/AppShell';
import { getCtx, tryGetSession } from '@/lib/server';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Audit log' };

export default async function AuditPage() {
  const session = await tryGetSession();
  if (!session) redirect('/login');
  const isOwner = session.active.role === 'owner';
  const entries = isOwner ? await listAudit(await getCtx(session), 100) : [];
  const fmt = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'medium' });

  return (
    <AppShell session={session} section="Audit log">
      <main className="page">
        <section aria-labelledby="audit-h" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h1 id="audit-h" style={{ fontSize: 20 }}>Audit log for {session.active.name}</h1>
          {!isOwner ? (
            <p className="muted">Only an owner can read the audit log.</p>
          ) : entries.length === 0 ? (
            <p className="muted">No audit entries yet.</p>
          ) : (
            <ul className="list">
              {entries.map((e) => {
                const detail = Object.keys(e.data as object).length > 0 ? JSON.stringify(e.data) : '';
                return (
                  <li key={e.id}>
                    <div className="row">
                      <span className="chip">{e.action}</span>
                      <div className="grow">
                        {e.target && <div className="mono muted">{e.target}</div>}
                        {detail && <div className="mono muted" style={{ wordBreak: 'break-word' }}>{detail}</div>}
                      </div>
                      <span className="muted" style={{ fontSize: 12 }}>{e.actorName ?? 'System'}</span>
                      <span className="muted" style={{ fontSize: 12 }}>{fmt.format(e.at)}</span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </main>
    </AppShell>
  );
}
