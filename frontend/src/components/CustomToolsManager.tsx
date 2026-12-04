'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

type CustomTool = {
  id: string;
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
  connectionId: string | null;
};

type ConnectionOption = { id: string; name: string; host: string };

const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const emptyParameters = '{\n  "type": "object",\n  "required": ["title"],\n  "properties": {\n    "title": { "type": "string", "description": "The title of the ticket." }\n  }\n}';

const blank = { name: '', description: '', method: 'POST', url: '', connectionId: '', parameters: emptyParameters, headers: '{}', body: '' };

function parseObject(text: string, label: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text.trim() || '{}');
  } catch {
    throw new Error(`The ${label} must be valid JSON.`);
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`The ${label} must be a JSON object.`);
  return value as Record<string, unknown>;
}

export function CustomToolsManager({ tools, connections, canManage }: { tools: CustomTool[]; connections: ConnectionOption[]; canManage: boolean }) {
  const router = useRouter();
  const [form, setForm] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const set = (patch: Partial<typeof blank>) => setForm((f) => ({ ...f, ...patch }));
  const editing = tools.some((t) => t.name === form.name.trim());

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

  async function save() {
    let parameters: Record<string, unknown>;
    let headers: Record<string, unknown>;
    try {
      parameters = parseObject(form.parameters, 'parameters');
      headers = parseObject(form.headers, 'headers');
    } catch (err) {
      setError((err as Error).message);
      return;
    }
    const ok = await send('POST', '/api/tools', {
      name: form.name,
      description: form.description,
      method: form.method,
      url: form.url,
      connectionId: form.connectionId || null,
      parameters,
      headers,
      body: form.body,
    });
    if (ok) setForm(blank);
  }

  return (
    <>
      {canManage && (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="inline-form">
            <div className="field-sm field-grow">
              <label htmlFor="tool-name">Name</label>
              <input id="tool-name" type="text" className="mono" value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="tickets.create" autoComplete="off" required />
            </div>
            <div className="field-sm field-grow" style={{ flexBasis: '40%' }}>
              <label htmlFor="tool-description">Description for the model</label>
              <input id="tool-description" type="text" value={form.description} onChange={(e) => set({ description: e.target.value })} placeholder="Create a support ticket with a title." maxLength={500} required />
            </div>
          </div>
          <div className="inline-form">
            <div className="field-sm">
              <label htmlFor="tool-method">Method</label>
              <select id="tool-method" value={form.method} onChange={(e) => set({ method: e.target.value })}>
                {methods.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
            <div className="field-sm field-grow" style={{ flexBasis: '40%' }}>
              <label htmlFor="tool-url">URL</label>
              <input id="tool-url" type="text" className="mono" value={form.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://api.example.com/tickets/{{ args.queue }}" autoComplete="off" required />
            </div>
            <div className="field-sm">
              <label htmlFor="tool-connection">Connection</label>
              <select id="tool-connection" value={form.connectionId} onChange={(e) => set({ connectionId: e.target.value })}>
                <option value="">None</option>
                {connections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="inline-form" style={{ alignItems: 'stretch' }}>
            <div className="field-sm field-grow">
              <label htmlFor="tool-parameters">Parameters (JSON Schema)</label>
              <textarea id="tool-parameters" className="mono" rows={7} value={form.parameters} onChange={(e) => set({ parameters: e.target.value })} spellCheck={false} />
            </div>
            <div className="field-sm field-grow">
              <label htmlFor="tool-body">Body</label>
              <textarea id="tool-body" className="mono" rows={7} value={form.body} onChange={(e) => set({ body: e.target.value })} placeholder={'{ "title": "{{ args.title }}" }'} spellCheck={false} />
            </div>
            <div className="field-sm field-grow">
              <label htmlFor="tool-headers">Headers (JSON)</label>
              <textarea id="tool-headers" className="mono" rows={7} value={form.headers} onChange={(e) => set({ headers: e.target.value })} spellCheck={false} />
            </div>
          </div>
          <div className="inline-form">
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
              {busy ? 'Saving…' : editing ? 'Save changes' : 'Add tool'}
            </button>
            {form !== blank && (
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setForm(blank)}>
                Clear
              </button>
            )}
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 12 }}>
            A custom tool is one HTTP request. An agent or a tool node gives the arguments. Use {'{{ args.name }}'} in the URL, the headers and the body, and {'{{ $vars.name }}'} for a workspace variable. The worker encodes each argument that goes into the URL.
          </p>
          {error && <p className="error" role="alert">{error}</p>}
        </form>
      )}
      {tools.length === 0 ? (
        <p className="muted">No custom tools yet.</p>
      ) : (
        <ul className="list">
          {tools.map((t) => (
            <li key={t.id}>
              <div className="row">
                <div className="grow">
                  <div className="title mono">{t.name}</div>
                  <div className="muted" style={{ fontSize: 13 }}>{t.description}</div>
                  <div className="muted mono" style={{ fontSize: 12 }}>{t.url}</div>
                </div>
                <span className="chip">{t.method}</span>
                {t.connectionId && <span className="chip">{connections.find((c) => c.id === t.connectionId)?.name ?? 'connection'}</span>}
                {canManage && (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() =>
                        setForm({
                          name: t.name,
                          description: t.description,
                          method: t.method,
                          url: t.url,
                          connectionId: t.connectionId ?? '',
                          parameters: JSON.stringify(t.parameters, null, 2),
                          headers: JSON.stringify(t.headers, null, 2),
                          body: t.body,
                        })
                      }
                    >
                      Edit
                    </button>
                    <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => send('DELETE', `/api/tools/${t.id}`)}>
                      Delete
                    </button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
