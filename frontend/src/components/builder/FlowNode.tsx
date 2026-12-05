'use client';

import { useEffect, useRef } from 'react';
import { Handle, Position, useUpdateNodeInternals, type NodeProps } from '@xyflow/react';
import { isFlowNode, type WorkflowNode } from '@switchyard/shared';
import type { NodeView } from '@/lib/run-state';
import { describeCron } from '@/lib/cron';
import { codeLanguageLabel, hasTarget, kindLabel, sourceHandles, type NoteNode, type SyNode } from '@/lib/graph-edit';
import { NodeIcon, StatusIcon } from '../icons';

export type { FlowNodeData, NoteNode, SyNode } from '@/lib/graph-edit';

function hostOf(url: string): string {
  const match = /^[a-z]+:\/\/([^/?#]+)/i.exec(url.trim());
  return match?.[1] && !match[1].includes('{{') ? match[1] : 'request';
}

function subtitle(node: WorkflowNode, view?: NodeView): { text: string; tone?: string } {
  const failedAttempts = view?.attempts.filter((a) => a.failed).length ?? 0;
  const kind = kindLabel[node.type];
  switch (view?.status) {
    case 'running':
      return { text: `${kind}, running`, tone: 'var(--accent)' };
    case 'waiting':
      return { text: 'Waiting for a person', tone: 'var(--warn)' };
    case 'failed':
      return { text: `${kind}, failed`, tone: 'var(--danger-text)' };
    case 'skipped':
      return { text: `${kind}, not on this path` };
    case 'done':
      if (failedAttempts > 0) return { text: `${kind}, ${failedAttempts} ${failedAttempts === 1 ? 'retry' : 'retries'}`, tone: 'var(--warn)' };
      if (node.type === 'router' || node.type === 'model_router') return { text: `${kind}, chose ${(view.output as { route?: string })?.route ?? '?'}` };
      if (node.type === 'foreach') {
        const out = view.output as { count?: number; index?: number } | undefined;
        if (typeof out?.index === 'number') return { text: `${kind}, item ${out.index + 1} of ${out.count ?? '?'}`, tone: 'var(--accent)' };
        return { text: `${kind}, ${out?.count ?? 0} ${out?.count === 1 ? 'item' : 'items'}` };
      }
      if (node.type === 'loop') {
        const out = view.output as { rounds?: number; index?: number } | undefined;
        if (typeof out?.index === 'number') return { text: `${kind}, round ${out.index + 1}`, tone: 'var(--accent)' };
        return { text: `${kind}, ${out?.rounds ?? 0} ${out?.rounds === 1 ? 'round' : 'rounds'}` };
      }
      return { text: kind };
    default:
      if (node.type === 'code') return { text: `${node.config.tool ? `Tool ${node.config.tool.name}` : 'Code'}, ${codeLanguageLabel[node.config.language]}` };
      if (node.type === 'subworkflow') return { text: node.config.items === undefined ? kind : `${kind}, for each item` };
      if (node.type === 'tool') return { text: node.config.tool ? `Tool, ${node.config.tool}` : 'Tool, none chosen' };
      if (node.type === 'http') return { text: `${node.config.method} ${hostOf(node.config.url)}` };
      if (node.type === 'trigger') return { text: `Trigger, ${node.config.kind}` };
      if (node.type === 'schedule') return { text: `${describeCron(node.config.cron)}, ${node.config.timezone}` };
      return { text: kind };
  }
}

export function FlowNode({ id, data, selected }: NodeProps<SyNode>) {
  const { node, view } = data;
  const status = view?.status ?? 'pending';
  const sub = subtitle(node, view);
  const outputs = sourceHandles(node);
  const handleKey = outputs.map((h) => h.id).join('|');
  const updateNodeInternals = useUpdateNodeInternals();
  const shownHandles = useRef(handleKey);

  useEffect(() => {
    if (shownHandles.current === handleKey) return;
    shownHandles.current = handleKey;
    updateNodeInternals(id);
  }, [id, handleKey, updateNodeInternals]);

  return (
    <div className="sy-node" data-status={status} data-selected={selected || undefined}>
      {hasTarget(node) && <Handle type="target" position={Position.Top} />}
      <NodeIcon type={node.type} color={status === 'running' ? 'var(--accent)' : 'var(--muted)'} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="name">{node.name}</div>
        <div className="sub" style={sub.tone ? { color: sub.tone } : undefined}>
          {sub.text}
        </div>
      </div>
      {isFlowNode(node) && <StatusIcon status={status} />}
      {outputs.map((h, i) => {
        const left = `${((i + 1) / (outputs.length + 1)) * 100}%`;
        return (
          <Handle key={h.id ?? 'out'} id={h.id ?? undefined} type="source" position={Position.Bottom} style={{ left }}>
            {h.label && <span className="handle-label">{h.label}</span>}
          </Handle>
        );
      })}
    </div>
  );
}

export function NoteFlowNode({ data, selected }: NodeProps<NoteNode>) {
  return (
    <div className="sy-note" data-selected={selected || undefined}>
      {data.node.type === 'note' ? data.node.config.text : ''}
    </div>
  );
}

export const nodeTypes = { sy: FlowNode, note: NoteFlowNode };
