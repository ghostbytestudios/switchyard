'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { kindLabel } from '@/lib/graph-edit';
import { convertN8n, isN8nWorkflow, N8nImportError, type N8nImport } from '@/lib/n8n-import';
import { Modal } from '../Modal';

const WORKFLOW_FORMAT = 'switchyard.workflow/v1';

export function NewWorkflow() {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [importError, setImportError] = useState<string>();
  const [n8n, setN8n] = useState<N8nImport>();
  const [n8nName, setN8nName] = useState('');
  const [n8nError, setN8nError] = useState<string>();

  async function create(body: unknown): Promise<string | undefined> {
    setBusy(true);
    try {
      const res = await fetch('/api/workflows', { method: 'POST', body: JSON.stringify(body) });
      const data = await res.json();
      if (!res.ok) return String(data.error);
      router.push(`/workflows/${data.id}`);
      return undefined;
    } catch {
      return 'The request did not complete. Try again.';
    } finally {
      setBusy(false);
    }
  }

  async function importFile(file: File) {
    setImportError(undefined);
    if (file.size > 2_000_000) return setImportError('The file is too large. A workflow export is smaller than 2 MB.');
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      return setImportError('The file is not JSON. Select a workflow file from Switchyard or from n8n.');
    }
    if (!isN8nWorkflow(parsed)) return setImportError(await create({ import: parsed }));
    try {
      const result = convertN8n(parsed);
      setN8nName(result.name);
      setN8nError(undefined);
      setN8n(result);
    } catch (err) {
      if (!(err instanceof N8nImportError)) throw err;
      setImportError(err.message);
    }
  }

  async function importN8n(result: N8nImport) {
    const failure = await create({
      import: { format: WORKFLOW_FORMAT, name: n8nName, description: 'Imported from n8n.', graph: result.graph },
    });
    setN8nError(failure);
    if (!failure) setN8n(undefined);
  }

  function close() {
    setOpen(false);
    setError(undefined);
  }

  return (
    <div className="wf-create">
      <div className="wf-create-buttons">
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)} disabled={busy}>
          New workflow
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => fileRef.current?.click()}
          disabled={busy}
          title="Import a workflow file from Switchyard or from n8n"
        >
          Import JSON
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          hidden
          aria-label="Workflow file to import"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void importFile(file);
          }}
        />
      </div>
      {importError && <p className="error" role="alert" style={{ margin: 0 }}>{importError}</p>}
      <Modal open={open} title="New workflow" onClose={close}>
        <form
          className="modal-form"
          onSubmit={async (e) => {
            e.preventDefault();
            setError(await create({ name, description }));
          }}
        >
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            The workflow starts with one start node on an empty canvas. You add and connect the other nodes.
          </p>
          <div className="field-sm">
            <label htmlFor="wf-new-name">Name</label>
            <input id="wf-new-name" type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required autoFocus />
          </div>
          <div className="field-sm">
            <label htmlFor="wf-new-description">Description (optional)</label>
            <textarea id="wf-new-description" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
          </div>
          {error && <p className="error" role="alert" style={{ margin: 0 }}>{error}</p>}
          <div className="modal-actions">
            <button type="button" className="btn" onClick={close}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={busy || !name.trim()}>
              {busy ? 'Creating…' : 'Create workflow'}
            </button>
          </div>
        </form>
      </Modal>
      <Modal open={n8n !== undefined} title="Import from n8n" wide onClose={() => setN8n(undefined)}>
        {n8n && (
          <form
            className="modal-form"
            onSubmit={(e) => {
              e.preventDefault();
              void importN8n(n8n);
            }}
          >
            <p style={{ margin: 0 }}>
              {n8n.converted.length + n8n.merged.length} of {n8n.total} nodes have an equivalent in Switchyard.
              {n8n.unsupported.length > 0 && ' Each node that has no equivalent becomes a note on the canvas, and the connection goes around it.'}
            </p>
            <div className="field-sm">
              <label htmlFor="wf-n8n-name">Name</label>
              <input id="wf-n8n-name" type="text" value={n8nName} onChange={(e) => setN8nName(e.target.value)} maxLength={80} required />
            </div>
            <div className="import-report">
              {n8n.unsupported.length > 0 && (
                <section aria-labelledby="n8n-unsupported">
                  <h3 id="n8n-unsupported" data-tone="warn">No equivalent ({n8n.unsupported.length})</h3>
                  <ul>
                    {n8n.unsupported.map((u) => (
                      <li key={u.name}>
                        <strong>{u.name}</strong> <span className="mono muted">{u.from}</span>
                        <div className="muted">{u.reason}</div>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {n8n.warnings.length > 0 && (
                <section aria-labelledby="n8n-checks">
                  <h3 id="n8n-checks">Checks after the import ({n8n.warnings.length})</h3>
                  <ul>
                    {n8n.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                </section>
              )}
              <section aria-labelledby="n8n-converted">
                <h3 id="n8n-converted">Converted ({n8n.converted.length + n8n.merged.length})</h3>
                <ul>
                  {n8n.converted.map((c) => (
                    <li key={c.name}>
                      <strong>{c.name}</strong> <span className="muted">becomes a node of the type {kindLabel[c.to]}</span>
                    </li>
                  ))}
                  {n8n.merged.map((m) => (
                    <li key={m.name}>
                      <strong>{m.name}</strong> <span className="muted">becomes the model setting of {m.into}</span>
                    </li>
                  ))}
                </ul>
              </section>
            </div>
            {n8nError && <p className="error" role="alert" style={{ margin: 0 }}>{n8nError}</p>}
            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setN8n(undefined)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={busy || !n8nName.trim()}>
                {busy ? 'Importing…' : 'Import workflow'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
