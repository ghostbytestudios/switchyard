import Link from 'next/link';
import { redirect } from 'next/navigation';
import { listApiKeys, workspaceExternal } from '@switchyard/api';
import { ApiKeysManager } from '@/components/ApiKeysManager';
import { AppShell } from '@/components/AppShell';
import { getCtx, tryGetSession } from '@/lib/server';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'API keys' };

export default async function ApiKeysPage() {
  const session = await tryGetSession();
  if (!session) redirect('/login');
  const ctx = await getCtx(session);
  const [keys, external] = await Promise.all([listApiKeys(ctx), workspaceExternal(ctx)]);
  const owner = session.active.role === 'owner';
  const note = !external
    ? 'API keys are off in the demo workspace. Sign in to use them in your own workspace.'
    : owner
      ? ''
      : 'Only an owner can make or revoke an API key.';

  return (
    <AppShell session={session} section="API keys">
      <main className="page">
        <section aria-labelledby="api-keys-h" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h1 id="api-keys-h" style={{ fontSize: 20 }}>API keys in {session.active.name}</h1>
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            Other software uses an API key to start a run and to read the result. A key can do the work of an editor in
            this workspace. See the <Link href="/docs/api">API reference</Link>. {note}
          </p>
          <ApiKeysManager keys={keys} canManage={owner && external} />
        </section>
      </main>
    </AppShell>
  );
}
