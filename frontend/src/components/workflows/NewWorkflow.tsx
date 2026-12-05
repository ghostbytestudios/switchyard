'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { Modal } from '../Modal';

export function NewWorkflow() {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [importError, setImportError] = useState<string>();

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
      return setImportError('The file is not JSON. Select a file that you exported from Switchyard.');
    }
    setImportError(await create({ import: parsed }));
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
        <button type="button" className="btn" onClick={() => fileRef.current?.click()} disabled={busy}>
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
    </div>
  );
}
