export type ChatMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string };

export type ToolCall = { id: string; name: string; args: Record<string, unknown> };

export type ToolSpec = { name: string; description: string; parameters?: Record<string, unknown> };

export type GenerateRequest = {
  persona: string;
  system: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
  model?: string;
  temperature?: number;
  maxOutputTokens?: number;
  outputSchema?: Record<string, unknown>;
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

export class RetryableError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'RetryableError';
    this.code = code;
  }
}
