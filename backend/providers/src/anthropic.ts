import type { ChatMessage, GenerateRequest, StreamEvent } from '@switchyard/shared';
import type { ByokFactory } from '@switchyard/engine';
import { baseUrlOf, ensureOk, fetchOf, readSse } from './http';
import { DEFAULT_MODELS, pickModel } from './defaults';
import { parseArgs, safeParse } from './json';

const MAX_TOKENS = 4096;
const DEFAULT_BASE_URL = 'https://api.anthropic.com';

function toMessages(messages: ChatMessage[]) {
  return messages.map((m) => {
    if (m.role === 'user') return { role: 'user', content: m.content };
    if (m.role === 'assistant') {
      const content: unknown[] = [];
      if (m.content) content.push({ type: 'text', text: m.content });
      for (const call of m.toolCalls ?? []) content.push({ type: 'tool_use', id: call.id, name: call.name, input: call.args });
      return { role: 'assistant', content };
    }
    return { role: 'user', content: [{ type: 'tool_result', tool_use_id: m.toolCallId, content: m.content }] };
  });
}

export const anthropicProvider: ByokFactory = (apiKey, model, opts) => {
  const fetchFn = fetchOf(opts);
  const baseUrl = baseUrlOf(opts, DEFAULT_BASE_URL);
  const modelId = pickModel(model, DEFAULT_MODELS.anthropic);
  return {
    id: `anthropic:${modelId}`,
    async *generate(req: GenerateRequest): AsyncIterable<StreamEvent> {
      const tools = req.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: { type: 'object', additionalProperties: true },
      }));
      const res = await fetchFn(`${baseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: modelId,
          max_tokens: MAX_TOKENS,
          system: req.system || undefined,
          messages: toMessages(req.messages),
          tools: tools.length > 0 ? tools : undefined,
          stream: true,
        }),
        signal: req.signal,
      });
      await ensureOk(res, 'Anthropic');

      const blocks = new Map<number, { type: string; id?: string; name?: string; json: string }>();
      let inputTokens = 0;
      let outputTokens = 0;
      for await (const data of readSse(res)) {
        const ev = safeParse(data);
        if (!ev) continue;
        if (ev.type === 'message_start') {
          inputTokens = ev.message?.usage?.input_tokens ?? inputTokens;
        } else if (ev.type === 'content_block_start') {
          blocks.set(ev.index, { type: ev.content_block?.type, id: ev.content_block?.id, name: ev.content_block?.name, json: '' });
        } else if (ev.type === 'content_block_delta') {
          if (ev.delta?.type === 'text_delta' && ev.delta.text) {
            yield { type: 'text', text: ev.delta.text };
          } else if (ev.delta?.type === 'input_json_delta') {
            const block = blocks.get(ev.index);
            if (block) block.json += ev.delta.partial_json ?? '';
          }
        } else if (ev.type === 'content_block_stop') {
          const block = blocks.get(ev.index);
          if (block?.type === 'tool_use' && block.id && block.name) {
            yield { type: 'tool_call', call: { id: block.id, name: block.name, args: parseArgs(block.json) } };
          }
        } else if (ev.type === 'message_delta') {
          outputTokens = ev.usage?.output_tokens ?? outputTokens;
        }
      }
      yield { type: 'usage', inputTokens, outputTokens };
      yield { type: 'done' };
    },
  };
};
