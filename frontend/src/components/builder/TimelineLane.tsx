'use client';

import { useViewport } from '@xyflow/react';
import type { WorkflowNode } from '@switchyard/shared';
import type { RunView } from '@/lib/run-state';

const NODE_HEIGHT = 56;

/**
 * The signature view: each node's timing bars sit level with the node, so the
 * graph and the run trace read as one picture. Follows the canvas's pan and
 * zoom through the shared viewport.
 */
export function TimelineLane({ nodes, positions, view }: { nodes: WorkflowNode[]; positions: Record<string, { y: number }>; view: RunView }) {
  const { y: vy, zoom } = useViewport();
  const span = Math.max(view.t, 1000) * 1.15;
  const pct = (t: number) => `${Math.min(100, (t / span) * 100)}%`;
  const ticks = Array.from({ length: Math.floor(span / 1000) + 1 }, (_, i) => i * 1000).filter((t) => t <= span);
  const running = view.status === 'running' || view.status === 'queued';

  return (
    <div className="lane" aria-label="Run timeline" role="img">
      <div className="lane-axis">
        {ticks.map((t) => (
          <span key={t} className="mono muted" style={{ position: 'absolute', left: pct(t), fontSize: 10 }}>
            {t / 1000}s
          </span>
        ))}
      </div>
      {running && view.t > 0 && <div className="lane-now" style={{ left: `calc(16px + (100% - 32px) * ${Math.min(1, view.t / span)})` }} />}
      {nodes.map((node) => {
        const v = view.nodes[node.id];
        const y = ((positions[node.id]?.y ?? node.position.y) + NODE_HEIGHT / 2) * zoom + vy - 6;
        if (!v || y < 24) return null;
        const last = v.attempts.at(-1);
        const failed = v.attempts.filter((a) => a.failed).length;
        const label =
          v.status === 'skipped'
            ? { text: 'Not on this path', color: 'var(--muted)' }
            : v.status === 'waiting'
              ? { text: 'Waits for a person', color: 'var(--warn)' }
              : v.status === 'running'
                ? { text: v.text ? `Writing, ${v.text.split(/\s+/).length} words` : 'Running', color: 'var(--accent)' }
                : v.status === 'failed'
                  ? { text: v.error ?? 'Failed', color: 'var(--danger-text)' }
                  : failed > 0
                    ? { text: `${failed} failed, then ok`, color: 'var(--warn)' }
                    : last?.end !== undefined
                      ? { text: `${((last.end - last.start) / 1000).toFixed(1)}s`, color: 'var(--muted)' }
                      : null;
        return (
          <div key={node.id} className="lane-row" style={{ top: y }}>
            {v.attempts.map((a, i) => {
              const end = a.end ?? view.t;
              const color = a.failed ? 'var(--danger)' : a.end === undefined ? 'var(--accent)' : v.status === 'waiting' ? 'var(--warn)' : 'var(--ok)';
              return (
                <span
                  key={i}
                  className="lane-bar"
                  style={{ left: pct(a.start), width: `max(4px, ${pct(end - a.start)})`, background: color }}
                />
              );
            })}
            {v.status === 'skipped' && <span className="lane-bar" style={{ left: 0, width: 12, border: '1px dashed var(--line-muted)' }} />}
            {label && (
              <span className="lane-label" style={{ left: pct(last?.start ?? 0), color: label.color }}>
                {label.text}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
