import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '@switchyard/shared';
import { openaiProvider } from '../src';
import { captureFetch, sseResponse } from './sse';

async function collect(iter: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const ev of iter) out.push(ev);
  return out;
}

const textStream = [
  'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
  'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n',
  'data: {"choices":[{"delta":{}}],"usage":{"prompt_tokens":9,"completion_tokens":4}}\n\n',
  'data: [DONE]\n\n',
];

describe('openai adapter', () => {
  it('streams text and usage', async () => {
    const { fetchFn, calls } = captureFetch(sseResponse(textStream));
    const provider = openaiProvider('sk-test', 'gpt-4o', { fetch: fetchFn });
    const events = await collect(provider.generate({ persona: 'generic', system: 'be brief', messages: [{ role: 'user', content: 'hi' }], tools: [] }));

    expect(events.filter((e) => e.type === 'text').map((e) => (e.type === 'text' ? e.text : ''))).toEqual(['Hel', 'lo']);
    expect(events.find((e) => e.type === 'usage')).toMatchObject({ type: 'usage', inputTokens: 9, outputTokens: 4 });
    expect(events.at(-1)).toEqual({ type: 'done' });
    expect(calls[0]?.url).toBe('https://api.openai.com/v1/chat/completions');
    expect((calls[0]?.init.headers as Record<string, string>).authorization).toBe('Bearer sk-test');
  });

  it('reaches a local server through the base URL', async () => {
    const { fetchFn, calls } = captureFetch(sseResponse(['data: [DONE]\n\n']));
    const provider = openaiProvider('ignored', 'llama3.1', { fetch: fetchFn, baseUrl: 'http://localhost:11434/v1/' });
    await collect(provider.generate({ persona: 'generic', system: '', messages: [], tools: [] }));

    expect(calls[0]?.url).toBe('http://localhost:11434/v1/chat/completions');
    expect(JSON.parse(String(calls[0]?.init.body)).model).toBe('llama3.1');
  });

  it('assembles streamed tool calls across chunks', async () => {
    const stream = [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"search","arguments":"{\\"q\\":"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"logs\\"}"}}]}}]}\n\n',
      'data: [DONE]\n\n',
    ];
    const { fetchFn } = captureFetch(sseResponse(stream));
    const provider = openaiProvider('k', 'gpt-4o', { fetch: fetchFn });
    const events = await collect(provider.generate({ persona: 'generic', system: '', messages: [], tools: [{ name: 'search', description: 'search' }] }));

    expect(events.find((e) => e.type === 'tool_call')).toEqual({ type: 'tool_call', call: { id: 'call_1', name: 'search', args: { q: 'logs' } } });
  });

  it('raises a retryable error on 503', async () => {
    const { fetchFn } = captureFetch(sseResponse([], { status: 503, body: 'unavailable' }));
    const provider = openaiProvider('k', 'gpt-4o', { fetch: fetchFn });
    await expect(collect(provider.generate({ persona: 'generic', system: '', messages: [], tools: [] }))).rejects.toMatchObject({ name: 'RetryableError', code: 'server_error' });
  });
});
