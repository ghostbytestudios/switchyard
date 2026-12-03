import { redirect } from 'next/navigation';
import { listMembers } from '@switchyard/api';
import { AppShell } from '@/components/AppShell';
import { MembersManager } from '@/components/MembersManager';
import { getCtx, tryGetSession } from '@/lib/server';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Members' };

export default async function MembersPage() {
  const session = await tryGetSession();
  if (!session) redirect('/login');
  const members = await listMembers(await getCtx(session));
  const canManage = session.active.role === 'owner';

  return (
    <AppShell session={session} section="Members">
      <main className="page">
        <section aria-labelledby="members-h" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h1 id="members-h" style={{ fontSize: 20 }}>Members of {session.active.name}</h1>
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            Owners manage keys and members. Editors build and run. Approvers decide approvals. Viewers read.
            {canManage ? '' : ' Only an owner can change members.'}
          </p>
          <MembersManager members={members} canManage={canManage} currentUserId={session.user.id} />
        </section>
      </main>
    </AppShell>
  );
}
