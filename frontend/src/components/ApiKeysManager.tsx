'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

type ApiKey = { id: string; name: string; prefix: string; createdAt: Date };

const fmt = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });

export function ApiKeysManager({ keys, canManage }: { keys: ApiKey[]; canManage: boolean }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [made, setMade] = useState<string>();
  const [copied, setCopied] = useState(false);

  async function send(method: string, path: string, body?: unknown) {
    setBusy(true);
    setError(undefined);
    const res = await fetch(path, { method, body: body ? JSON.stringify(body) : undefined });
    setBusy(false);
    const data = (await res.json().catch(() => ({}))) as { error?: string; key?: string };
    if (!res.ok) {
      setError(data.error ?? 'The request failed.');
      return undefined;
    }
    router.refresh();
    return data;
  }

  return (
    <>
      {canManage && (
        <form
          className="card"
          onSubmit={async (e) => {
            e.preventDefault();
            const data = await send('POST', '/api/api-keys', { name });
            if (data?.key) {
              setMade(data.key);
              setCopied(false);
              setName('');
            }
          }}
        >
          <div className="inline-form">
            <div className="field-sm field-grow">
              <label htmlFor="api-key-name">Name</label>
              <input
                id="api-key-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Billing service"
                maxLength={60}
                required
              />
            </div>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
              {busy ? 'Saving…' : 'Make API key'}
            </button>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 12 }}>
            Switchyard shows a new key one time. It stores only a hash of the key.
          </p>
          {error && <p className="error" role="alert">{error}</p>}
        </form>
      )}
      {made && (
        <div className="card" role="status" aria-label="New API key">
          <div className="title">Copy this key now. You cannot see it again.</div>
          <div className="inline-form">
            <code className="mono" style={{ wordBreak: 'break-all', flex: 1 }} data-testid="new-api-key">{made}</code>
            <button
              type="button"
              className="btn btn-sm"
              onClick={async () => {
                await navigator.clipboard?.writeText(made);
                setCopied(true);
              }}
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setMade(undefined)}>
              Done
            </button>
          </div>
        </div>
      )}
      {keys.length === 0 ? (
        <p className="muted">No API keys yet.</p>
      ) : (
        <ul className="list">
          {keys.map((k) => (
            <li key={k.id}>
              <div className="row">
                <div className="grow">
                  <div className="title">{k.name}</div>
                  <div className="muted" style={{ fontSize: 13 }}>Made {fmt.format(k.createdAt)}</div>
                </div>
                <span className="mono muted">{k.prefix}…</span>
                {canManage && (
                  <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => send('DELETE', `/api/api-keys/${k.id}`)}>
                    Revoke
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
