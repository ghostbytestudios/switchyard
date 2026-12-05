'use client';

import { useEffect, useState } from 'react';
import type { WorkflowGraph } from '@switchyard/shared';
import { Modal } from '../Modal';

type VersionRow = { version: number; createdAt: string; createdBy: string | null; nodes: number };

type Props = {
  workflowId: string;
  open: boolean;
  canEdit: boolean;
  onClose: () => void;
  onLoad: (graph: WorkflowGraph, version: number) => void;
};

const fmt = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });

export function VersionHistory({ workflowId, open, canEdit, onClose, onLoad }: Props) {
  const [rows, setRows] = useState<VersionRow[]>();
  const [current, setCurrent] = useState(0);
  const [busy, setBusy] = useState<number>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setRows(undefined);
    setError(undefined);
    (async () => {
      try {
        const res = await fetch(`/api/workflows/${workflowId}/versions`);
        const body = await res.json();
        if (cancelled) return;
        if (!res.ok) return setError(String(body.error));
        setCurrent(body.currentVersion);
        setRows(body.versions);
      } catch {
        if (!cancelled) setError('The request did not complete. Try again.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, workflowId]);

  async function load(version: number) {
    setBusy(version);
    setError(undefined);
    try {
      const res = await fetch(`/api/workflows/${workflowId}/versions/${version}`);
      const body = await res.json();
      if (!res.ok) return setError(String(body.error));
      onLoad(body.graph as WorkflowGraph, version);
    } catch {
      setError('The request did not complete. Try again.');
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <Modal open={open} title="Version history" wide onClose={onClose}>
      <div className="modal-form">
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>
          {canEdit
            ? 'Each save makes a new version. Put an old version on the canvas to look at it. To restore it, select Save version. The history keeps all versions.'
            : 'Each save makes a new version. Put an old version on the canvas to look at it.'}
        </p>
        {error && <p className="error" role="alert" style={{ margin: 0 }}>{error}</p>}
        {!rows && !error && <p className="muted" role="status" style={{ margin: 0 }}>Loading the versions…</p>}
        {rows && (
          <ul className="version-list">
            {rows.map((row) => (
              <li key={row.version}>
                <span className="chip">v{row.version}</span>
                <span className="version-meta">
                  <span>{fmt.format(new Date(row.createdAt))}</span>
                  <span className="muted">
                    {row.createdBy ?? 'Example data'}, {row.nodes} {row.nodes === 1 ? 'node' : 'nodes'}
                    {row.version === current ? ', current version' : ''}
                  </span>
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy !== undefined}
                  aria-label={`Put version ${row.version} on the canvas`}
                  onClick={() => load(row.version)}
                >
                  {busy === row.version ? 'Loading…' : 'Put on canvas'}
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Close</button>
        </div>
      </div>
    </Modal>
  );
}
