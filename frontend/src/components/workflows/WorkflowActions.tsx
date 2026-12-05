'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Modal } from '../Modal';

type Props = { id: string; name: string; description: string };
type Mode = 'rename' | 'delete' | null;

export function WorkflowActions({ id, name, description }: Props) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>(null);
  const [nextName, setNextName] = useState(name);
  const [nextDescription, setNextDescription] = useState(description);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function send(method: string, path: string, body?: unknown): Promise<boolean> {
    setBusy(true);
    setError(undefined);
    try {
      const res = await fetch(path, { method, body: body ? JSON.stringify(body) : undefined });
      if (!res.ok) {
        setError(String((await res.json()).error));
        return false;
      }
      router.refresh();
      return true;
    } catch {
      setError('The request did not complete. Try again.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  function open(next: Mode) {
    setError(undefined);
    setNextName(name);
    setNextDescription(description);
    setMode(next);
  }

  function close() {
    setMode(null);
    setError(undefined);
  }

  return (
    <div className="wf-actions">
      <button type="button" className="btn btn-sm" disabled={busy} aria-label={`Duplicate ${name}`} onClick={() => send('POST', '/api/workflows', { duplicateOf: id })}>
        Duplicate
      </button>
      <button type="button" className="btn btn-sm" disabled={busy} aria-label={`Rename ${name}`} onClick={() => open('rename')}>
        Rename
      </button>
      <button type="button" className="btn btn-sm btn-danger" disabled={busy} aria-label={`Delete ${name}`} onClick={() => open('delete')}>
        Delete
      </button>
      {error && mode === null && <p className="error wf-actions-error" role="alert">{error}</p>}

      <Modal open={mode === 'rename'} title="Rename workflow" onClose={close}>
        <form
          className="modal-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await send('PATCH', `/api/workflows/${id}`, { name: nextName, description: nextDescription })) close();
          }}
        >
          <div className="field-sm">
            <label htmlFor={`wf-name-${id}`}>Name</label>
            <input id={`wf-name-${id}`} type="text" value={nextName} onChange={(e) => setNextName(e.target.value)} maxLength={80} required autoFocus />
          </div>
          <div className="field-sm">
            <label htmlFor={`wf-description-${id}`}>Description</label>
            <textarea id={`wf-description-${id}`} rows={3} value={nextDescription} onChange={(e) => setNextDescription(e.target.value)} maxLength={500} />
          </div>
          {error && <p className="error" role="alert" style={{ margin: 0 }}>{error}</p>}
          <div className="modal-actions">
            <button type="button" className="btn" onClick={close}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={busy || !nextName.trim()}>
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal open={mode === 'delete'} title="Delete workflow" onClose={close}>
        <div className="modal-form">
          <p style={{ margin: 0 }}>
            Delete <strong>{name}</strong>? This also deletes all its versions and its run history. You cannot undo this.
          </p>
          {error && <p className="error" role="alert" style={{ margin: 0 }}>{error}</p>}
          <div className="modal-actions">
            <button type="button" className="btn" onClick={close} autoFocus>Cancel</button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy}
              onClick={async () => {
                if (await send('DELETE', `/api/workflows/${id}`)) close();
              }}
            >
              {busy ? 'Deleting…' : 'Delete workflow'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
