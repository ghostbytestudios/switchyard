'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

type Connection = {
  id: string;
  name: string;
  kind: string;
  host: string;
  param: string | null;
  masked: string;
  createdAt: Date;
};

const kinds = [
  { id: 'bearer', name: 'Bearer token', param: null, secret: 'Token', hint: 'The worker sends "Authorization: Bearer" and the token.' },
  { id: 'header', name: 'Header', param: 'Header name', secret: 'Header value', hint: 'The worker sends the header with the secret value.', placeholder: 'X-API-Key' },
  { id: 'basic', name: 'Basic sign-in', param: 'User name', secret: 'Password', hint: 'The worker sends the user name and the password as HTTP basic authentication.', placeholder: 'user' },
  { id: 'query', name: 'Query parameter', param: 'Parameter name', secret: 'Parameter value', hint: 'The worker adds the parameter to the address of the request.', placeholder: 'api_key' },
] as const;

export const connectionKindName = (id: string) => kinds.find((k) => k.id === id)?.name ?? id;

export function ConnectionsManager({ connections, canManage }: { connections: Connection[]; canManage: boolean }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<string>('bearer');
  const [host, setHost] = useState('');
  const [param, setParam] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const fmt = new Intl.DateTimeFormat('en', { dateStyle: 'medium' });
  const info = kinds.find((k) => k.id === kind) ?? kinds[0];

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
            if (await send('POST', '/api/connections', { name, kind, host, param, secret })) {
              setName('');
              setHost('');
              setParam('');
              setSecret('');
            }
          }}
        >
          <div className="inline-form">
            <div className="field-sm field-grow">
              <label htmlFor="conn-name">Name</label>
              <input id="conn-name" type="text" className="mono" value={name} onChange={(e) => setName(e.target.value)} placeholder="billing_api" autoComplete="off" required />
            </div>
            <div className="field-sm field-grow">
              <label htmlFor="conn-host">Host</label>
              <input id="conn-host" type="text" className="mono" value={host} onChange={(e) => setHost(e.target.value)} placeholder="api.example.com" autoComplete="off" required />
            </div>
            <div className="field-sm">
              <label htmlFor="conn-kind">Type</label>
              <select
                id="conn-kind"
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value);
                  setParam('');
                }}
              >
                {kinds.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.name}
                  </option>
                ))}
              </select>
            </div>
            {info.param && (
              <div className="field-sm field-grow">
                <label htmlFor="conn-param">{info.param}</label>
                <input id="conn-param" type="text" className="mono" value={param} onChange={(e) => setParam(e.target.value)} placeholder={info.placeholder} autoComplete="off" required />
              </div>
            )}
            <div className="field-sm field-grow">
              <label htmlFor="conn-secret">{info.secret}</label>
              <input id="conn-secret" type="password" className="mono" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" required />
            </div>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
              {busy ? 'Saving…' : 'Add connection'}
            </button>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 12 }}>
            {info.hint} The secret is sealed for the worker. The web tier stores it but cannot read it back. The worker sends the secret only to this host, and only on HTTPS.
          </p>
          {error && <p className="error" role="alert">{error}</p>}
        </form>
      )}
      {connections.length === 0 ? (
        <p className="muted">No connections yet.</p>
      ) : (
        <ul className="list">
          {connections.map((c) => (
            <li key={c.id}>
              <div className="row">
                <div className="grow">
                  <div className="title mono">{c.name}</div>
                  <div className="muted" style={{ fontSize: 13 }}>
                    {c.host}
                    {c.param ? ` · ${c.param}` : ''} · Added {fmt.format(c.createdAt)}
                  </div>
                </div>
                <span className="chip">{connectionKindName(c.kind)}</span>
                <span className="mono muted">{c.masked}</span>
                {canManage && (
                  <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => send('DELETE', `/api/connections/${c.id}`)}>
                    Delete
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
