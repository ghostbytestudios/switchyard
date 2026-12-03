'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

type Role = 'owner' | 'editor' | 'approver' | 'viewer';
type Member = { userId: string; email: string; name: string; role: Role };

const roles: Role[] = ['owner', 'editor', 'approver', 'viewer'];

export function MembersManager({
  members,
  canManage,
  currentUserId,
}: {
  members: Member[];
  canManage: boolean;
  currentUserId: string;
}) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('viewer');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function send(method: string, path: string, body?: unknown) {
    setBusy(true);
    setError(undefined);
    const res = await fetch(path, { method, body: body ? JSON.stringify(body) : undefined });
    setBusy(false);
    if (!res.ok) {
      setError((await res.json()).error);
      return false;
    }
    router.refresh();
    return true;
  }

  return (
    <>
      {canManage && (
        <form
          className="card"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await send('POST', '/api/members', { email, role })) setEmail('');
          }}
        >
          <div className="inline-form">
            <div className="field-sm field-grow">
              <label htmlFor="member-email">Email</label>
              <input
                id="member-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="teammate@example.com"
                required
              />
            </div>
            <div className="field-sm">
              <label htmlFor="member-role">Role</label>
              <select id="member-role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
                {roles.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
            </div>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
              {busy ? 'Adding…' : 'Add member'}
            </button>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 12 }}>
            The person must sign in once before you can add them.
          </p>
          {error && <p className="error" role="alert">{error}</p>}
        </form>
      )}
      <ul className="list">
        {members.map((m) => (
          <li key={m.userId}>
            <div className="row">
              <div className="grow">
                <div className="title">
                  {m.name}
                  {m.userId === currentUserId && <span className="chip" style={{ marginLeft: 8 }}>you</span>}
                </div>
                <div className="muted" style={{ fontSize: 13 }}>{m.email}</div>
              </div>
              {canManage ? (
                <select
                  className="role-select"
                  aria-label={`Role for ${m.name}`}
                  value={m.role}
                  disabled={busy}
                  onChange={(e) => send('PATCH', `/api/members/${m.userId}`, { role: e.target.value })}
                >
                  {roles.map((r) => (
                    <option key={r} value={r}>{r}</option>
                  ))}
                </select>
              ) : (
                <span className="chip">{m.role}</span>
              )}
              {canManage && (
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={busy}
                  onClick={() => send('DELETE', `/api/members/${m.userId}`)}
                >
                  Remove
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
