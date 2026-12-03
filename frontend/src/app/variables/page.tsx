import { redirect } from 'next/navigation';
import { listVariables } from '@switchyard/api';
import { AppShell } from '@/components/AppShell';
import { VariablesManager } from '@/components/VariablesManager';
import { getCtx, tryGetSession } from '@/lib/server';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Variables' };

export default async function VariablesPage() {
  const session = await tryGetSession();
  if (!session) redirect('/login');
  const variables = await listVariables(await getCtx(session));
  const canEdit = session.active.role === 'owner' || session.active.role === 'editor';

  return (
    <AppShell session={session} section="Variables">
      <main className="page">
        <section aria-labelledby="vars-h" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h1 id="vars-h" style={{ fontSize: 20 }}>Variables in {session.active.name}</h1>
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            Shared values that every workflow in this workspace can read.
          </p>
          <VariablesManager variables={variables} canEdit={canEdit} />
        </section>
      </main>
    </AppShell>
  );
}
