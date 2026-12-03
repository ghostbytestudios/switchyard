import Link from 'next/link';
import type { Session } from '@switchyard/api';
import { logout } from '@/lib/actions';
import { Logo, RailIcon } from './icons';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';

type Props = {
  session: Session;
  title?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
};

const railItems = [
  { href: '/workflows', label: 'Workflows', icon: 'workflows' as const },
  { href: '#runs', label: 'Runs (coming soon)', icon: 'runs' as const },
  { href: '#keys', label: 'Model keys (coming soon)', icon: 'keys' as const },
  { href: '#members', label: 'Members (coming soon)', icon: 'members' as const },
  { href: '#audit', label: 'Audit log (coming soon)', icon: 'audit' as const },
];

export function AppShell({ session, title, actions, children }: Props) {
  return (
    <div className="shell">
      <header className="topbar">
        <Link href="/workflows" className="brand" aria-label="Switchyard home">
          <Logo />
          switchyard
        </Link>
        <WorkspaceSwitcher workspaces={session.workspaces} active={session.active.slug} />
        <nav aria-label="Breadcrumb" className="crumbs">
          <Link href="/workflows">Workflows</Link>
          {title}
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
        <nav aria-label="Main" className="rail">
          {railItems.map((item, i) => (
            <Link key={item.href} href={item.href} aria-label={item.label} aria-current={i === 0 ? 'page' : undefined} title={item.label}>
              <RailIcon name={item.icon} />
            </Link>
          ))}
        </nav>
        <div className="content">{children}</div>
      </div>
    </div>
  );
}
