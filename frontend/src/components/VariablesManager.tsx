'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

type Variable = { key: string; value: string };

export function VariablesManager({ variables, canEdit }: { variables: Variable[]; canEdit: boolean }) {
  const router = useRouter();
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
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
      {canEdit && (
        <form
          className="card"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await send('POST', '/api/variables', { key, value })) {
              setKey('');
              setValue('');
            }
          }}
        >
          <div className="inline-form">
            <div className="field-sm">
              <label htmlFor="var-key">Name</label>
              <input
                id="var-key"
                type="text"
                className="mono"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder="company_name"
                required
              />
            </div>
            <div className="field-sm field-grow">
              <label htmlFor="var-value">Value</label>
              <input id="var-value" type="text" value={value} onChange={(e) => setValue(e.target.value)} required />
            </div>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
              {busy ? 'Saving…' : 'Set variable'}
            </button>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 12 }}>
            A workflow reads a variable with <code className="mono">{'{{ $vars.name }}'}</code>. Use lowercase letters,
            digits and <code className="mono">_</code>.
          </p>
          {error && <p className="error" role="alert">{error}</p>}
        </form>
      )}
      {variables.length === 0 ? (
        <p className="muted">No variables yet.</p>
      ) : (
        <ul className="list">
          {variables.map((v) => (
            <li key={v.key}>
              <div className="row">
                <div className="grow">
                  <div className="mono" style={{ fontWeight: 600 }}>{v.key}</div>
                  <div className="muted" style={{ fontSize: 13, wordBreak: 'break-word' }}>{v.value}</div>
                </div>
                {canEdit && (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={busy}
                    onClick={() => send('DELETE', `/api/variables/${encodeURIComponent(v.key)}`)}
                  >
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
