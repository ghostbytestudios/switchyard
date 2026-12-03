import Link from 'next/link';
import type { Session } from '@switchyard/api';
import { logout } from '@/lib/actions';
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

export function AppShell({ session, title, section, actions, children }: Props) {
  return (
    <div className="shell">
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
