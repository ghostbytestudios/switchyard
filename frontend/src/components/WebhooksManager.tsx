'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

type Webhook = {
  id: string;
  name: string;
  scheme: string;
  header: string | null;
  workflowName: string;
  createdAt: Date;
  lastUsedAt: Date | null;
};

type WorkflowOption = { id: string; name: string };

const schemes = [
  { id: 'hmac-sha256', name: 'HMAC SHA-256 (GitHub and others)', hint: 'The sender puts the HMAC SHA-256 of the body in one header, as hex or base64. A "sha256=" prefix is permitted.' },
  { id: 'stripe', name: 'Stripe', hint: 'The sender puts a timestamp and a signature in the Stripe-Signature header. A request that is older than 5 minutes is refused.' },
  { id: 'standard', name: 'Standard Webhooks', hint: 'The sender uses the webhook-id, webhook-timestamp and webhook-signature headers. A request that is older than 5 minutes is refused.' },
];

const fmt = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });

export function WebhooksManager({ webhooks, workflows, origin, canManage }: { webhooks: Webhook[]; workflows: WorkflowOption[]; origin: string; canManage: boolean }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [workflowId, setWorkflowId] = useState(workflows[0]?.id ?? '');
  const [scheme, setScheme] = useState('hmac-sha256');
  const [header, setHeader] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [made, setMade] = useState<{ address: string; secret?: string }>();

  const address = (id: string) => `${origin}/api/v1/hooks/${id}`;
  const info = schemes.find((item) => item.id === scheme) ?? schemes[0]!;

  async function send(method: string, path: string, body?: unknown) {
    setBusy(true);
    setError(undefined);
    const res = await fetch(path, { method, body: body ? JSON.stringify(body) : undefined });
    setBusy(false);
    const data = (await res.json().catch(() => ({}))) as { error?: string; id?: string; secret?: string };
    if (!res.ok) {
      setError(data.error ?? 'The request failed.');
      return undefined;
    }
    router.refresh();
    return data;
  }

  return (
    <>
      {canManage && workflows.length === 0 && <p className="muted">Make a workflow first. A signed webhook starts one workflow.</p>}
      {canManage && workflows.length > 0 && (
        <form
          className="card"
          onSubmit={async (e) => {
            e.preventDefault();
            const data = await send('POST', '/api/webhooks', { name, workflowId, scheme, header, secret });
            if (data?.id) {
              setMade({ address: address(data.id), secret: data.secret });
              setName('');
              setSecret('');
            }
          }}
        >
          <div className="inline-form">
            <div className="field-sm field-grow">
              <label htmlFor="webhook-name">Webhook name</label>
              <input id="webhook-name" type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="GitHub pushes" maxLength={60} required />
            </div>
            <div className="field-sm field-grow">
              <label htmlFor="webhook-workflow">Workflow</label>
              <select id="webhook-workflow" value={workflowId} onChange={(e) => setWorkflowId(e.target.value)}>
                {workflows.map((workflow) => (
                  <option key={workflow.id} value={workflow.id}>
                    {workflow.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field-sm">
              <label htmlFor="webhook-scheme">Signature</label>
              <select id="webhook-scheme" value={scheme} onChange={(e) => setScheme(e.target.value)}>
                {schemes.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </div>
            {scheme === 'hmac-sha256' && (
              <div className="field-sm field-grow">
                <label htmlFor="webhook-header">Signature header</label>
                <input id="webhook-header" type="text" className="mono" value={header} onChange={(e) => setHeader(e.target.value)} placeholder="X-Hub-Signature-256" autoComplete="off" />
              </div>
            )}
            <div className="field-sm field-grow">
              <label htmlFor="webhook-secret">Signing secret</label>
              <input id="webhook-secret" type="password" className="mono" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="Empty: Switchyard makes one" autoComplete="off" />
            </div>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
              {busy ? 'Saving…' : 'Add webhook'}
            </button>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 12 }}>
            {info.hint} Type the secret that the sender gave you, or keep the field empty and give the new secret to the sender. Switchyard stores the secret encrypted.
          </p>
          {error && <p className="error" role="alert">{error}</p>}
        </form>
      )}
      {made && (
        <div className="card" role="status" aria-label="New webhook">
          <div className="title">Give this address to the sender.</div>
          <code className="mono" style={{ wordBreak: 'break-all' }} data-testid="new-webhook-address">{made.address}</code>
          {made.secret && (
            <>
              <div className="title">Copy this signing secret now. You cannot see it again.</div>
              <code className="mono" style={{ wordBreak: 'break-all' }} data-testid="new-webhook-secret">{made.secret}</code>
            </>
          )}
          <div>
            <button type="button" className="btn btn-sm" onClick={() => setMade(undefined)}>
              Done
            </button>
          </div>
        </div>
      )}
      {webhooks.length === 0 ? (
        <p className="muted">No signed webhooks yet.</p>
      ) : (
        <ul className="list">
          {webhooks.map((hook) => (
            <li key={hook.id}>
              <div className="row">
                <div className="grow">
                  <div className="title">{hook.name}</div>
                  <div className="muted" style={{ fontSize: 13 }}>
                    Starts {hook.workflowName} · Made {fmt.format(hook.createdAt)} · {hook.lastUsedAt ? `Last request ${fmt.format(hook.lastUsedAt)}` : 'No request yet'}
                  </div>
                  <div className="mono muted" style={{ wordBreak: 'break-all' }}>{address(hook.id)}</div>
                </div>
                <span className="chip">{schemes.find((item) => item.id === hook.scheme)?.name ?? hook.scheme}{hook.header ? ` · ${hook.header}` : ''}</span>
                {canManage && (
                  <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => send('DELETE', `/api/webhooks/${hook.id}`)}>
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
