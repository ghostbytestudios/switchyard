import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '@switchyard/shared';
import { anthropicProvider } from '../src';
import { captureFetch, sseResponse } from './sse';

async function collect(iter: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const ev of iter) out.push(ev);
  return out;
}

const textStream = [
  'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":12}}}\n\n',
  'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text"}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hel"}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"lo"}}\n\n',
  'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
  'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":5}}\n\n',
  'event: message_stop\ndata: {"type":"message_stop"}\n\n',
];

describe('anthropic adapter', () => {
  it('streams text and usage', async () => {
    const { fetchFn, calls } = captureFetch(sseResponse(textStream));
    const provider = anthropicProvider('sk-ant-test', 'claude-sonnet-5-5', { fetch: fetchFn });
    const events = await collect(provider.generate({ persona: 'generic', system: 'be brief', messages: [{ role: 'user', content: 'hi' }], tools: [] }));

    expect(events.filter((e) => e.type === 'text').map((e) => (e.type === 'text' ? e.text : ''))).toEqual(['Hel', 'lo']);
    expect(events.find((e) => e.type === 'usage')).toMatchObject({ type: 'usage', inputTokens: 12, outputTokens: 5 });
    expect(events.at(-1)).toEqual({ type: 'done' });
    expect(calls[0]?.url).toBe('https://api.anthropic.com/v1/messages');
    expect((calls[0]?.init.headers as Record<string, string>)['x-api-key']).toBe('sk-ant-test');
  });

  it('assembles a streamed tool call', async () => {
    const stream = [
      'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"tu_1","name":"search"}}\n\n',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"q\\":"}}\n\n',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"\\"logs\\"}"}}\n\n',
      'data: {"type":"content_block_stop","index":0}\n\n',
      'data: {"type":"message_stop"}\n\n',
    ];
    const { fetchFn } = captureFetch(sseResponse(stream));
    const provider = anthropicProvider('k', 'claude-sonnet-5-5', { fetch: fetchFn });
    const events = await collect(provider.generate({ persona: 'generic', system: '', messages: [], tools: [{ name: 'search', description: 'search' }] }));

    expect(events.find((e) => e.type === 'tool_call')).toEqual({ type: 'tool_call', call: { id: 'tu_1', name: 'search', args: { q: 'logs' } } });
  });

  it('raises a retryable error on 429', async () => {
    const { fetchFn } = captureFetch(sseResponse([], { status: 429, body: 'slow down' }));
    const provider = anthropicProvider('k', 'claude-sonnet-5-5', { fetch: fetchFn });
    await expect(collect(provider.generate({ persona: 'generic', system: '', messages: [], tools: [] }))).rejects.toMatchObject({ name: 'RetryableError', code: 'rate_limited' });
  });

  it('raises a plain error on 400', async () => {
    const { fetchFn } = captureFetch(sseResponse([], { status: 400, body: 'bad request' }));
    const provider = anthropicProvider('k', 'claude-sonnet-5-5', { fetch: fetchFn });
    await expect(collect(provider.generate({ persona: 'generic', system: '', messages: [], tools: [] }))).rejects.not.toMatchObject({ name: 'RetryableError' });
  });
});
