'use client';

import { useRouter } from 'next/navigation';
import { useTransition } from 'react';

type Props = { workspaces: { slug: string; name: string; role: string }[]; active: string };

export function WorkspaceSwitcher({ workspaces, active }: Props) {
  const router = useRouter();
  const [pending, start] = useTransition();

  return (
    <label className="wsw" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <span className="muted" style={{ fontSize: 13 }}>
        Workspace
      </span>
      <select
        value={active}
        disabled={pending}
        onChange={(e) => {
          const slug = e.target.value;
          start(async () => {
            await fetch('/api/session/workspace', { method: 'POST', body: JSON.stringify({ slug }) });
            router.push('/workflows');
            router.refresh();
          });
        }}
      >
        {workspaces.map((w) => (
          <option key={w.slug} value={w.slug}>
            {w.name} ({w.role})
          </option>
        ))}
      </select>
    </label>
  );
}
