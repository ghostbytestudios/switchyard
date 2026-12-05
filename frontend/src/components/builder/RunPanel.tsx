'use client';

import { useState, type ReactNode } from 'react';
import type { WorkflowNode } from '@switchyard/shared';
import type { RunView } from '@/lib/run-state';
import { StatusIcon } from '../icons';

type Props = {
  runId: string | null;
  view: RunView;
  nodes: WorkflowNode[];
  canApprove: boolean;
  onDecide: (nodeId: string, decision: 'approved' | 'rejected', comment: string) => Promise<void>;
  onCancel: () => Promise<void>;
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  settings: ReactNode;
  demo: boolean;
};

export const panelTabs = ['Output', 'Events', 'State', 'Node settings'] as const;
export type PanelTab = (typeof panelTabs)[number];
const tabs = panelTabs;

const statusLabel: Record<string, string> = {
  queued: 'Queued',
  running: 'Running',
  waiting: 'Waiting for approval',
  succeeded: 'Succeeded',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

export function RunPanel({ runId, view, nodes, canApprove, onDecide, onCancel, tab, onTab: setTab, settings, demo }: Props) {
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const name = (id?: string) => nodes.find((n) => n.id === id)?.name ?? id ?? '';
  const waitingId = Object.entries(view.nodes).find(([, n]) => n.status === 'waiting')?.[0];
  const textNode = view.lastTextNode;
  const streaming = textNode ? view.nodes[textNode] : undefined;
  const steps = Object.values(view.nodes).filter((n) => n.status === 'done').length;
  const active = view.status === 'queued' || view.status === 'running' || view.status === 'waiting';

  return (
    <aside className="panel" aria-label="Run and node settings">
      {!runId ? (
        <p className="empty" style={{ borderBottom: '1px solid var(--line)', margin: 0 }}>
          No runs yet. Press Run workflow to start one. Its steps stream in here.
        </p>
      ) : (
      <div className="panel-head">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <h2 style={{ fontSize: 15 }}>
            Run <span className="mono muted">{runId.slice(0, 8)}</span>
          </h2>
          <span className="pill">
            <StatusIcon status={view.status === 'succeeded' ? 'done' : view.status === 'queued' ? 'pending' : view.status} />
            {statusLabel[view.status]}
          </span>
          {active && (
            <button type="button" className="btn btn-sm btn-danger" onClick={onCancel}>
              Stop run
            </button>
          )}
        </div>
        <dl className="stats">
          <div><dt>Steps</dt><dd>{steps}/{nodes.length}</dd></div>
          <div><dt>Elapsed</dt><dd>{(view.t / 1000).toFixed(1)}s</dd></div>
          <div><dt>Tokens</dt><dd>{view.tokens.toLocaleString('en')}</dd></div>
          <div><dt>Cost</dt><dd>${view.costUsd.toFixed(4)}</dd></div>
        </dl>
        <p className="muted" style={{ margin: 0, fontSize: 12 }}>{demo ? 'Simulated model, so tokens and cost are estimates.' : 'The cost is an estimate.'}</p>
        {view.status === 'queued' && <p className="muted" style={{ margin: 0, fontSize: 13 }}>Waiting for the engine to pick this up…</p>}
        {view.error && <p className="error" role="alert" style={{ margin: 0 }}>{view.error}</p>}
      </div>
      )}

      {runId && waitingId && (
        <div style={{ padding: 16, borderBottom: '1px solid var(--line)' }}>
          <div className="approval">
            <strong>{name(waitingId)}</strong>
            <span style={{ fontSize: 13, color: 'var(--text-2)' }}>{view.nodes[waitingId]?.waitingMessage}</span>
            {canApprove ? (
              <>
                <label htmlFor="approval-comment" className="muted" style={{ fontSize: 12 }}>Comment (optional)</label>
                <textarea id="approval-comment" rows={2} value={comment} onChange={(e) => setComment(e.target.value)} />
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      await onDecide(waitingId, 'approved', comment);
                      setBusy(false);
                    }}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      await onDecide(waitingId, 'rejected', comment);
                      setBusy(false);
                    }}
                  >
                    Reject
                  </button>
                </div>
              </>
            ) : (
              <span className="muted" style={{ fontSize: 13 }}>Someone with the Approver role needs to decide.</span>
            )}
          </div>
        </div>
      )}

      <div role="tablist" aria-label="Run details and node settings" className="tabs">
        {tabs.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            id={`tab-${t.replace(' ', '-')}`}
            className="tab"
            aria-selected={tab === t}
            tabIndex={tab === t ? 0 : -1}
            onClick={() => setTab(t)}
            onKeyDown={(e) => {
              const i = tabs.indexOf(tab);
              if (e.key === 'ArrowRight') setTab(tabs[(i + 1) % tabs.length]!);
              if (e.key === 'ArrowLeft') setTab(tabs[(i + tabs.length - 1) % tabs.length]!);
            }}
          >
            {t}
          </button>
        ))}
      </div>

      <div role="tabpanel" aria-labelledby={`tab-${tab.replace(' ', '-')}`} tabIndex={0} style={{ overflowY: 'auto', flex: 1 }}>
        <div className="tabpanel-body">
          {tab === 'Output' && !runId && <p className="muted" style={{ margin: 0 }}>Agent output appears here as it streams.</p>}
          {tab === 'Output' && runId &&
            (streaming ? (
              <>
                <h3 style={{ fontSize: 13 }}>{name(textNode)}</h3>
                <p className="stream" aria-live="polite">
                  {streaming.text}
                  {streaming.status === 'running' && <span className="caret" />}
                </p>
                {view.output !== undefined && view.status === 'succeeded' && (
                  <>
                    <h3 style={{ fontSize: 13 }}>Final output</h3>
                    <p className="stream">{typeof view.output === 'string' ? view.output : JSON.stringify(view.output, null, 2)}</p>
                  </>
                )}
              </>
            ) : (
              <p className="muted" style={{ margin: 0 }}>Agent output appears here as it streams.</p>
            ))}
          {tab === 'Events' && <EventList view={view} name={name} />}
          {tab === 'State' && <pre className="state">{JSON.stringify(view.state, null, 2)}</pre>}
          {tab === 'Node settings' && settings}
        </div>
      </div>
    </aside>
  );
}

function EventList({ view, name }: { view: RunView; name: (id?: string) => string }) {
  const rows = Object.entries(view.nodes).flatMap(([id, n]) =>
    n.attempts.map((a, i) => ({ id, t: a.start, text: a.failed ? `attempt ${i + 1} failed: ${a.error}` : `attempt ${i + 1}${a.end !== undefined ? ` ${((a.end - a.start) / 1000).toFixed(2)}s` : ' running'}` })),
  );
  for (const [id, n] of Object.entries(view.nodes)) {
    for (const note of n.notes ?? []) rows.push({ id, t: note.t, text: note.text });
  }
  rows.sort((a, b) => b.t - a.t);
  return (
    <ul className="events">
      {rows.map((r, i) => (
        <li key={i}>
          {(r.t / 1000).toFixed(2)}s <b>{name(r.id)}</b> {r.text}
        </li>
      ))}
    </ul>
  );
}
