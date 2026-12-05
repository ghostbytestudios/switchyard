'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { RailIcon } from './icons';

const items = [
  { href: '/workflows', label: 'Workflows', icon: 'workflows' as const },
  { href: '/runs', label: 'Runs', icon: 'runs' as const },
  { href: '/keys', label: 'Model keys', icon: 'keys' as const },
  { href: '/connectors', label: 'Connectors', icon: 'connectors' as const },
  { href: '/api-keys', label: 'API keys', icon: 'api' as const },
  { href: '/members', label: 'Members', icon: 'members' as const },
  { href: '/audit', label: 'Audit log', icon: 'audit' as const },
];

export function Rail() {
  const pathname = usePathname();
  return (
    <nav aria-label="Main" className="rail">
      {items.map((item) => {
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-label={item.label}
            aria-current={active ? 'page' : undefined}
            title={item.label}
          >
            <RailIcon name={item.icon} />
          </Link>
        );
      })}
    </nav>
  );
}
