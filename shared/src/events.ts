export type NodeStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'waiting';
export type RunStatus = 'queued' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled';

export type RunEventBody =
  | { type: 'run.started'; resumed: boolean }
  | { type: 'node.started'; nodeId: string; attempt: number }
  | { type: 'node.token'; nodeId: string; text: string }
  | { type: 'node.tool_call'; nodeId: string; tool: string; args: Record<string, unknown> }
  | { type: 'node.tool_result'; nodeId: string; tool: string; ok: boolean; ms: number }
  | { type: 'node.retrying'; nodeId: string; attempt: number; error: string; delayMs: number }
  | { type: 'node.fallback'; nodeId: string; index: number; error: string }
  | { type: 'node.completed'; nodeId: string; output: unknown; tokens: number; ms: number }
  | { type: 'node.failed'; nodeId: string; error: string; handled?: boolean }
  | { type: 'node.skipped'; nodeId: string; reason: string }
  | { type: 'node.waiting'; nodeId: string; message: string }
  | { type: 'loop.revise'; approvalId: string; targetId: string; revision: number }
  | { type: 'loop.iteration'; nodeId: string; index: number; count?: number }
  | { type: 'subworkflow.node'; nodeId: string; name: string; status: NodeStatus; index?: number }
  | { type: 'node.log'; nodeId: string; stream: 'stdout' | 'stderr'; text: string }
  | { type: 'state.updated'; key: string; value: unknown }
  | { type: 'run.completed'; status: RunStatus; output?: unknown; error?: string; tokens: number; costUsd: number };

export type RunEvent = RunEventBody & { t: number };

export type StoredRunEvent = RunEvent & { id: number; seq: number };
