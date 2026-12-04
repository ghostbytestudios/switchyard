'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { modelProvider, modelProviders } from '@switchyard/shared';

type ProviderKey = {
  id: string;
  provider: string;
  label: string;
  model: string | null;
  baseUrl: string | null;
  masked: string;
  createdAt: Date;
};

export function KeysManager({ keys, canManage }: { keys: ProviderKey[]; canManage: boolean }) {
  const router = useRouter();
  const [provider, setProvider] = useState('anthropic');
  const [label, setLabel] = useState('');
  const [key, setKey] = useState('');
  const [model, setModel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const fmt = new Intl.DateTimeFormat('en', { dateStyle: 'medium' });
  const info = modelProvider(provider) ?? modelProviders[0]!;
  const modelRequired = !info.defaultModel;
  const baseUrlRequired = info.kind === 'openai' && !info.baseUrl;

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
              <select
                id="key-provider"
                value={provider}
                onChange={(e) => {
                  setProvider(e.target.value);
                  setBaseUrl('');
                }}
              >
                {modelProviders.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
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
              <input id="key-model" type="text" className="mono" value={model} onChange={(e) => setModel(e.target.value)} placeholder={info.modelHint} autoComplete="off" required={modelRequired} />
            </div>
            {info.kind === 'openai' && (
              <div className="field-sm field-grow">
                <label htmlFor="key-base-url">Base URL</label>
                <input
                  id="key-base-url"
                  type="text"
                  className="mono"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder={info.baseUrl ?? 'https://your-server/v1'}
                  autoComplete="off"
                  required={baseUrlRequired}
                />
              </div>
            )}
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
              {busy ? 'Saving…' : 'Add key'}
            </button>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 12 }}>
            The key is sealed for the worker. The web tier stores it but cannot read it back. Only the last characters show.{' '}
            {modelRequired ? `${info.name} needs a model name.` : 'The model is optional.'}{' '}
            {info.kind === 'openai' && info.baseUrl ? 'Keep the base URL empty to use the address in the field. ' : ''}
            {info.local ? 'The worker must be able to reach this address. For a local server, type any value as the key, and set SWITCHYARD_ALLOW_PRIVATE_HOSTS=1 on the worker.' : ''}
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
                <span className="chip">{modelProvider(k.provider)?.name ?? k.provider}</span>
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
