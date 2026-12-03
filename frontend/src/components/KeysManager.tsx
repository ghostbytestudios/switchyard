'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

type ProviderKey = {
  id: string;
  provider: 'anthropic' | 'openai';
  label: string;
  model: string | null;
  baseUrl: string | null;
  masked: string;
  createdAt: Date;
};

export function KeysManager({ keys, canManage }: { keys: ProviderKey[]; canManage: boolean }) {
  const router = useRouter();
  const [provider, setProvider] = useState<'anthropic' | 'openai'>('anthropic');
  const [label, setLabel] = useState('');
  const [key, setKey] = useState('');
  const [model, setModel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const fmt = new Intl.DateTimeFormat('en', { dateStyle: 'medium' });
  const modelPlaceholder = provider === 'anthropic' ? 'claude-sonnet-5-5' : 'gpt-4o';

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
            if (await send('POST', '/api/keys', { provider, label, key, model, baseUrl })) {
              setLabel('');
              setKey('');
              setModel('');
              setBaseUrl('');
            }
          }}
        >
          <div className="inline-form">
            <div className="field-sm">
              <label htmlFor="key-provider">Provider</label>
              <select id="key-provider" value={provider} onChange={(e) => setProvider(e.target.value as 'anthropic' | 'openai')}>
                <option value="anthropic">Anthropic</option>
                <option value="openai">OpenAI</option>
              </select>
            </div>
            <div className="field-sm field-grow">
              <label htmlFor="key-label">Label</label>
              <input id="key-label" type="text" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Production" required />
            </div>
            <div className="field-sm field-grow">
              <label htmlFor="key-secret">API key</label>
              <input id="key-secret" type="password" className="mono" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" required />
            </div>
            <div className="field-sm field-grow">
              <label htmlFor="key-model">Model</label>
              <input id="key-model" type="text" className="mono" value={model} onChange={(e) => setModel(e.target.value)} placeholder={modelPlaceholder} autoComplete="off" />
            </div>
            {provider === 'openai' && (
              <div className="field-sm field-grow">
                <label htmlFor="key-base-url">Base URL</label>
                <input id="key-base-url" type="text" className="mono" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.openai.com/v1" autoComplete="off" />
              </div>
            )}
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
              {busy ? 'Saving…' : 'Add key'}
            </button>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 12 }}>
            The key is sealed for the worker. The web tier stores it but cannot read it back. Only the last characters show.
            The model is optional. For OpenAI, set the base URL to reach a local OpenAI-compatible server, for example Ollama at http://localhost:11434/v1.
          </p>
          {error && <p className="error" role="alert">{error}</p>}
        </form>
      )}
      {keys.length === 0 ? (
        <p className="muted">No model keys yet.</p>
      ) : (
        <ul className="list">
          {keys.map((k) => (
            <li key={k.id}>
              <div className="row">
                <div className="grow">
                  <div className="title">{k.label}</div>
                  <div className="muted" style={{ fontSize: 13 }}>
                    Added {fmt.format(k.createdAt)}
                    {k.model ? ` · ${k.model}` : ''}
                    {k.baseUrl ? ` · ${k.baseUrl}` : ''}
                  </div>
                </div>
                <span className="chip">{k.provider}</span>
                <span className="mono muted">{k.masked}</span>
                {canManage && (
                  <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => send('DELETE', `/api/keys/${k.id}`)}>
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
