import type { GenerateRequest, StreamEvent } from '@switchyard/shared';
import type { ByokFactory } from '@switchyard/engine';
import { baseUrlOf, ensureOk, fetchOf, readSse } from './http';
import { DEFAULT_MODELS, pickModel } from './defaults';
import { parseArgs, safeParse } from './json';

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';

function toMessages(req: GenerateRequest) {
  const out: Record<string, unknown>[] = [];
  if (req.system) out.push({ role: 'system', content: req.system });
  for (const m of req.messages) {
    if (m.role === 'user') {
      out.push({ role: 'user', content: m.content });
    } else if (m.role === 'assistant') {
      const message: Record<string, unknown> = { role: 'assistant', content: m.content || null };
      if (m.toolCalls && m.toolCalls.length > 0) {
        message.tool_calls = m.toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.args) },
        }));
      }
      out.push(message);
    } else {
      out.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content });
    }
  }
  return out;
}

export const openaiProvider: ByokFactory = (apiKey, model, opts) => {
  const fetchFn = fetchOf(opts);
  const baseUrl = baseUrlOf(opts, DEFAULT_BASE_URL);
  const modelId = pickModel(model, DEFAULT_MODELS.openai);
  return {
    id: `openai:${modelId}`,
    async *generate(req: GenerateRequest): AsyncIterable<StreamEvent> {
      const tools = req.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: { type: 'object', properties: {}, additionalProperties: true },
        },
      }));
      const res = await fetchFn(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: modelId,
          messages: toMessages(req),
          tools: tools.length > 0 ? tools : undefined,
          stream: true,
          stream_options: { include_usage: true },
        }),
        signal: req.signal,
      });
      await ensureOk(res, 'OpenAI');

      const calls = new Map<number, { id: string; name: string; args: string }>();
      let usage: { inputTokens: number; outputTokens: number } | null = null;
      for await (const data of readSse(res)) {
        if (data === '[DONE]') break;
        const ev = safeParse(data);
        if (!ev) continue;
        const delta = ev.choices?.[0]?.delta;
        if (delta?.content) yield { type: 'text', text: delta.content };
        for (const tc of delta?.tool_calls ?? []) {
          const index = tc.index ?? 0;
          const current = calls.get(index) ?? { id: '', name: '', args: '' };
          if (tc.id) current.id = tc.id;
          if (tc.function?.name) current.name = tc.function.name;
          if (tc.function?.arguments) current.args += tc.function.arguments;
          calls.set(index, current);
        }
        if (ev.usage) usage = { inputTokens: ev.usage.prompt_tokens ?? 0, outputTokens: ev.usage.completion_tokens ?? 0 };
      }

      for (const [, current] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
        if (current.name) {
          yield { type: 'tool_call', call: { id: current.id || current.name, name: current.name, args: parseArgs(current.args) } };
        }
      }
      if (usage) yield { type: 'usage', inputTokens: usage.inputTokens, outputTokens: usage.outputTokens };
      yield { type: 'done' };
    },
  };
};
