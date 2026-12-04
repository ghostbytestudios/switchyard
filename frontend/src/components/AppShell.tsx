import Link from 'next/link';
import type { Session } from '@switchyard/api';
import { exitDemo, logout } from '@/lib/actions';
import { isDemoSession } from '@/lib/server';
import { Logo } from './icons';
import { Rail } from './Rail';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';

type Props = {
  session: Session;
  title?: React.ReactNode;
  section?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
};

export async function AppShell({ session, title, section, actions, children }: Props) {
  const demo = await isDemoSession();
  return (
    <div className="shell">
      {demo && (
        <div className="demo-banner" role="status">
          <span>You are in the shared demo workspace.</span>
          <form action={exitDemo}>
            <button type="submit" className="btn btn-sm">Sign in</button>
          </form>
        </div>
      )}
      <header className="topbar">
        <Link href="/workflows" className="brand" aria-label="Switchyard home">
          <Logo />
          switchyard
        </Link>
        <WorkspaceSwitcher workspaces={session.workspaces} active={session.active.slug} />
        <nav aria-label="Breadcrumb" className="crumbs">
          {section ? (
            <span aria-current="page">{section}</span>
          ) : (
            <>
              <Link href="/workflows">Workflows</Link>
              {title}
            </>
          )}
        </nav>
        {actions}
        <div className="userbox">
          <span className="muted" style={{ fontSize: 13 }} title={session.user.email}>{session.user.name}</span>
          <form action={logout}>
            <button type="submit" className="btn btn-sm">Sign out</button>
          </form>
        </div>
      </header>
      <div className="body">
        <Rail />
        <div className="content">{children}</div>
      </div>
    </div>
  );
}
