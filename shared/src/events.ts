/**
 * Everything that happens during a run is an event. The worker stores events
 * in `run_events`; the frontend streams them over SSE and rebuilds the graph
 * status, timeline and output from them. Times are ms since the run started.
 */

export type NodeStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'waiting';
export type RunStatus = 'queued' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled';

export type RunEventBody =
  | { type: 'run.started'; resumed: boolean }
  | { type: 'node.started'; nodeId: string; attempt: number }
  | { type: 'node.token'; nodeId: string; text: string }
  | { type: 'node.tool_call'; nodeId: string; tool: string; args: Record<string, unknown> }
  | { type: 'node.tool_result'; nodeId: string; tool: string; ok: boolean; ms: number }
  | { type: 'node.retrying'; nodeId: string; attempt: number; error: string; delayMs: number }
  | { type: 'node.completed'; nodeId: string; output: unknown; tokens: number; ms: number }
  | { type: 'node.failed'; nodeId: string; error: string }
  | { type: 'node.skipped'; nodeId: string; reason: string }
  | { type: 'node.waiting'; nodeId: string; message: string }
  | { type: 'state.updated'; key: string; value: unknown }
  | { type: 'run.completed'; status: RunStatus; output?: unknown; error?: string; tokens: number; costUsd: number };

export type RunEvent = RunEventBody & { t: number };

/** An event as stored and streamed, with its database id and sequence number. */
export type StoredRunEvent = RunEvent & { id: number; seq: number };
