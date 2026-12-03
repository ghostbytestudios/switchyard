/**
 * Every model, simulated or real, sits behind this interface. Adding a real
 * provider (bring your own key) means writing one more adapter; the engine
 * never knows which one it is talking to.
 */

export type ChatMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string };

export type ToolCall = { id: string; name: string; args: Record<string, unknown> };

export type ToolSpec = { name: string; description: string };

export type GenerateRequest = {
  persona: string;
  system: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
  /** Deterministic seed for this call. Real providers ignore it. */
  seed?: number;
  signal?: AbortSignal;
};

export type StreamEvent =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; call: ToolCall }
  | { type: 'usage'; inputTokens: number; outputTokens: number }
  | { type: 'done' };

export interface ModelProvider {
  readonly id: string;
  generate(req: GenerateRequest): AsyncIterable<StreamEvent>;
}

/** Thrown by providers for failures worth retrying (rate limits, 5xx, timeouts). */
export class RetryableError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'RetryableError';
    this.code = code;
  }
}
