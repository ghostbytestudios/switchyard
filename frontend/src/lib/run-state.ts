import type { NodeStatus, RunStatus, StoredRunEvent } from '@switchyard/shared';

export type Attempt = { start: number; end?: number; failed?: boolean; error?: string };

export type NodeNote = { t: number; text: string };

export type NodeView = {
  status: NodeStatus;
  attempts: Attempt[];
  notes?: NodeNote[];
  text: string;
  output?: unknown;
  error?: string;
  waitingMessage?: string;
};

export type RunView = {
  status: RunStatus;
  nodes: Record<string, NodeView>;
  state: Record<string, unknown>;
  tokens: number;
  costUsd: number;
  t: number;
  output?: unknown;
  error?: string;
  lastTextNode?: string;
  lastId: number;
  resumeOffset: number;
};

export const emptyRun = (): RunView => ({
  status: 'queued',
  nodes: {},
  state: {},
  tokens: 0,
  costUsd: 0,
  t: 0,
  lastId: 0,
  resumeOffset: 0,
});

const node = (v: RunView, id: string): NodeView =>
  (v.nodes[id] ??= { status: 'pending', attempts: [], text: '' });

function closeAttempt(n: NodeView, t: number, failed = false, error?: string) {
  const last = n.attempts.at(-1);
  if (last && last.end === undefined) Object.assign(last, { end: t, failed, error });
}

export function applyEvent(prev: RunView, e: StoredRunEvent): RunView {
  if (e.id <= prev.lastId) return prev;
  const v: RunView = structuredClone(prev);
  v.lastId = e.id;
  if (e.type === 'run.started' && e.resumed) v.resumeOffset = v.t;
  const t = e.t + v.resumeOffset;
  v.t = Math.max(v.t, t);
  switch (e.type) {
    case 'run.started':
      v.status = 'running';
      break;
    case 'node.started': {
      const n = node(v, e.nodeId);
      if (e.attempt > 1 || n.attempts.length > 0) n.text = '';
      n.status = 'running';
      n.attempts.push({ start: t });
      break;
    }
    case 'loop.revise':
      break;
    case 'loop.iteration': {
      const n = node(v, e.nodeId);
      (n.notes ??= []).push({ t, text: e.count === undefined ? `round ${e.index + 1} starts` : `item ${e.index + 1} of ${e.count} starts` });
      break;
    }
    case 'node.log': {
      const n = node(v, e.nodeId);
      (n.notes ??= []).push({ t, text: `${e.stream === 'stderr' ? 'error log' : 'log'}: ${e.text}` });
      break;
    }
    case 'subworkflow.node': {
      const n = node(v, e.nodeId);
      const where = e.index === undefined ? '' : `item ${e.index + 1}, `;
      (n.notes ??= []).push({ t, text: `${where}${e.name} ${e.status === 'failed' ? 'failed' : 'is done'}` });
      break;
    }
    case 'node.token': {
      node(v, e.nodeId).text += e.text;
      v.lastTextNode = e.nodeId;
      break;
    }
    case 'node.retrying':
      closeAttempt(node(v, e.nodeId), t, true, e.error);
      break;
    case 'node.fallback': {
      const n = node(v, e.nodeId);
      n.text = '';
      (n.notes ??= []).push({ t, text: `fallback model ${e.index} gets the request: ${e.error}` });
      break;
    }
    case 'node.completed': {
      const n = node(v, e.nodeId);
      closeAttempt(n, t);
      n.status = 'done';
      n.output = e.output;
      v.tokens = e.tokens;
      break;
    }
    case 'node.failed': {
      const n = node(v, e.nodeId);
      closeAttempt(n, t, true, e.error);
      n.status = 'failed';
      n.error = e.error;
      break;
    }
    case 'node.skipped':
      node(v, e.nodeId).status = 'skipped';
      break;
    case 'node.waiting': {
      const n = node(v, e.nodeId);
      closeAttempt(n, t);
      n.status = 'waiting';
      n.waitingMessage = e.message;
      break;
    }
    case 'state.updated':
      v.state[e.key] = e.value;
      break;
    case 'run.completed':
      v.status = e.status;
      v.tokens = e.tokens;
      v.costUsd = e.costUsd;
      v.output = e.output;
      v.error = e.error;
      break;
  }
  return v;
}

export const isTerminal = (s: RunStatus) => s === 'succeeded' || s === 'failed' || s === 'cancelled';
