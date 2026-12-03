import { redirect } from 'next/navigation';
import { listProviderKeys } from '@switchyard/api';
import { AppShell } from '@/components/AppShell';
import { KeysManager } from '@/components/KeysManager';
import { getCtx, tryGetSession } from '@/lib/server';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Model keys' };

export default async function KeysPage() {
  const session = await tryGetSession();
  if (!session) redirect('/login');
  const keys = await listProviderKeys(await getCtx(session));
  const canManage = session.active.role === 'owner';

  return (
    <AppShell session={session} section="Model keys">
      <main className="page">
        <section aria-labelledby="keys-h" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h1 id="keys-h" style={{ fontSize: 20 }}>Model keys in {session.active.name}</h1>
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            Bring-your-own provider keys for the simulated runs. {canManage ? '' : 'Only an owner can add or remove a key.'}
          </p>
          <KeysManager keys={keys} canManage={canManage} />
        </section>
      </main>
    </AppShell>
  );
}
