'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

type McpServer = {
  id: string;
  name: string;
  url: string;
  connectionId: string | null;
  status: 'pending' | 'syncing' | 'ready' | 'failed';
  protocol: string | null;
  tools: { name: string; description: string }[];
  lastError: string | null;
  syncedAt: Date | null;
};

type ConnectionOption = { id: string; name: string; host: string };

const statusText = { pending: 'Listing tools…', syncing: 'Listing tools…', ready: 'Ready', failed: 'Failed' } as const;

export function McpServersManager({ servers, connections, canManage }: { servers: McpServer[]; connections: ConnectionOption[]; canManage: boolean }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [connectionId, setConnectionId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const waiting = servers.some((s) => s.status === 'pending' || s.status === 'syncing');

  useEffect(() => {
    if (!waiting) return;
    void fetch('/api/worker/wake').catch(() => undefined);
    const timer = setInterval(() => router.refresh(), 2500);
    return () => clearInterval(timer);
  }, [waiting, router]);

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
            if (await send('POST', '/api/mcp', { name, url, connectionId: connectionId || null })) {
              setName('');
              setUrl('');
              setConnectionId('');
            }
          }}
        >
          <div className="inline-form">
            <div className="field-sm field-grow">
              <label htmlFor="mcp-name">Name</label>
              <input id="mcp-name" type="text" className="mono" value={name} onChange={(e) => setName(e.target.value)} placeholder="docs" autoComplete="off" required />
            </div>
            <div className="field-sm field-grow" style={{ flexBasis: '40%' }}>
              <label htmlFor="mcp-url">Server URL</label>
              <input id="mcp-url" type="text" className="mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://mcp.example.com/mcp" autoComplete="off" required />
            </div>
            <div className="field-sm">
              <label htmlFor="mcp-connection">Connection</label>
              <select id="mcp-connection" value={connectionId} onChange={(e) => setConnectionId(e.target.value)}>
                <option value="">None</option>
                {connections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
              {busy ? 'Saving…' : 'Add server'}
            </button>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 12 }}>
            The worker connects to the server with Streamable HTTP and lists its tools. Each tool shows in the builder as name.tool. For a server that needs a token, select a connection for the same host. Sign-in with OAuth in the browser is not available.
          </p>
          {error && <p className="error" role="alert">{error}</p>}
        </form>
      )}
      {servers.length === 0 ? (
        <p className="muted">No MCP servers yet.</p>
      ) : (
        <ul className="list">
          {servers.map((s) => (
            <li key={s.id}>
              <div className="row">
                <div className="grow">
                  <div className="title mono">{s.name}</div>
                  <div className="muted mono" style={{ fontSize: 12 }}>{s.url}</div>
                  {s.status === 'failed' && s.lastError && (
                    <div className="error" style={{ fontSize: 13 }}>{s.lastError}</div>
                  )}
                  {s.tools.length > 0 && (
                    <div className="muted" style={{ fontSize: 13 }}>
                      {s.tools.length} {s.tools.length === 1 ? 'tool' : 'tools'}: {s.tools.slice(0, 8).map((t) => t.name).join(', ')}
                      {s.tools.length > 8 ? ', …' : ''}
                    </div>
                  )}
                </div>
                <span className="chip" role="status">{statusText[s.status]}</span>
                {s.connectionId && <span className="chip">{connections.find((c) => c.id === s.connectionId)?.name ?? 'connection'}</span>}
                {canManage && (
                  <>
                    <button type="button" className="btn btn-sm" disabled={busy || s.status === 'pending' || s.status === 'syncing'} onClick={() => send('POST', `/api/mcp/${s.id}`)}>
                      Refresh tools
                    </button>
                    <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => send('DELETE', `/api/mcp/${s.id}`)}>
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
