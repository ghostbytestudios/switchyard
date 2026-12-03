import {
  RetryableError,
  type ChaosSettings,
  type GenerateRequest,
  type ModelProvider,
  type StreamEvent,
} from '@switchyard/shared';
import { between, mulberry32, type Rng } from '../rng';

/**
 * A model that is not a model. It answers in character for a few personas,
 * calls tools the way a real model would, streams tokens, reports usage, and
 * fails on purpose when chaos settings ask it to.
 *
 * Given the same seed it produces the same run every time, which makes runs
 * replayable and the engine testable.
 */

export type SimulatedOptions = {
  chaos: ChaosSettings;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
};

const approxTokens = (s: string) => Math.max(1, Math.ceil(s.length / 4));

function lastUserText(req: GenerateRequest): string {
  for (let i = req.messages.length - 1; i >= 0; i--) {
    const m = req.messages[i];
    if (m?.role === 'user') return m.content;
  }
  return '';
}

function toolResults(req: GenerateRequest): unknown[] {
  return req.messages.flatMap((m) => {
    if (m.role !== 'tool') return [];
    try {
      return [JSON.parse(m.content)];
    } catch {
      return [m.content];
    }
  });
}

function classify(text: string) {
  const t = text.toLowerCase();
  const has = (...ws: string[]) => ws.some((w) => t.includes(w));
  const category = has('charge', 'refund', 'invoice', 'payment', 'billing', 'billed')
    ? 'billing'
    : has('error', 'bug', 'crash', 'login', 'api', '502', 'broken', 'outage')
      ? 'technical'
      : 'general';
  const urgency = has('urgent', 'asap', 'immediately', 'down', 'outage') ? 'high' : 'normal';
  const summary = (text.split(/(?<=[.!?])\s/)[0] ?? text).slice(0, 140).trim();
  return { category, urgency, summary };
}

function findCustomer(results: unknown[]): { name?: string; invoices?: { id: string; status: string }[] } {
  for (const r of results) {
    if (r && typeof r === 'object' && 'name' in r) return r as { name: string };
  }
  return {};
}

function compose(persona: string, req: GenerateRequest, rng: Rng): string {
  const prompt = lastUserText(req);
  const results = toolResults(req);
  switch (persona) {
    case 'triage':
      return JSON.stringify(classify(prompt));
    case 'researcher': {
      const found = results.flatMap((r) =>
        r && typeof r === 'object' && 'results' in r ? ((r as { results: { title: string }[] }).results ?? []) : [],
      );
      if (found.length === 0) return 'No matching help articles. This likely needs an engineer to look at it.';
      return `Found ${found.length} related article${found.length > 1 ? 's' : ''}: ${found.map((a) => a.title).join('; ')}.`;
    }
    case 'writer': {
      const customer = findCustomer(results.length ? results : [embeddedJson(prompt)]);
      const first = customer.name?.split(' ')[0] ?? 'there';
      const { category } = classify(prompt);
      const invoice = customer.invoices?.find((i) => i.status.includes('twice'));
      const openers = [`Hi ${first}, thanks for getting in touch.`, `Hi ${first}, thanks for flagging this.`];
      const bodies: Record<string, string[]> = {
        billing: [
          invoice
            ? `I can see invoice ${invoice.id} was paid twice, and I've opened a refund for the duplicate payment. It should reach your account within 5 business days.`
            : `I've checked your billing history and I'm looking into the charge you mentioned. I'll confirm the outcome by email today.`,
        ],
        technical: [
          `I've shared the details with our engineers and linked the most relevant help article below. I'll update you as soon as we have a fix.`,
        ],
        general: [`I've passed your note to the right team, and someone will follow up within one business day.`],
      };
      const opener = openers[Math.floor(rng() * openers.length)] ?? openers[0];
      const body = (bodies[category] ?? bodies.general)?.[0] ?? '';
      return `${opener} ${body}`;
    }
    case 'reviewer':
      return JSON.stringify({ score: Number((0.6 + rng() * 0.35).toFixed(2)), notes: 'Clear and polite. Check the refund timeline.' });
    default:
      return `Noted: ${prompt.slice(0, 200)}`;
  }
}

/** The first {...} block inside a prompt, e.g. a customer record a template pasted in. */
function embeddedJson(s: string): unknown {
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    return JSON.parse(s.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

/** Arguments a simulated model would pick for a tool, guessed from the prompt. */
function argsFor(tool: string, prompt: string): Record<string, unknown> {
  if (tool === 'crm.lookup_customer') {
    return { email: /[\w.+-]+@[\w-]+\.[\w.]+/.exec(prompt)?.[0] ?? 'dana@example.com' };
  }
  if (tool === 'kb.search') return { query: prompt.split(/\s+/).slice(0, 8).join(' ') };
  return {};
}

export function createSimulatedProvider(opts: SimulatedOptions): ModelProvider {
  return {
    id: 'simulated',
    async *generate(req: GenerateRequest): AsyncIterable<StreamEvent> {
      const rng = mulberry32(req.seed ?? 1);
      const { chaos, sleep } = opts;
      const [minLatency, maxLatency] = chaos.latencyMs;

      await sleep(between(rng, minLatency, maxLatency), req.signal);

      if (rng() < chaos.failureRate) {
        throw rng() < 0.7
          ? new RetryableError('Simulated rate limit (429)', 'rate_limited')
          : new RetryableError('Simulated provider error (503)', 'unavailable');
      }

      const prompt = lastUserText(req);
      const inputTokens = req.messages.reduce(
        (n, m) => n + approxTokens('content' in m ? m.content : ''),
        approxTokens(req.system),
      );

      const alreadyCalledTools = req.messages.some((m) => m.role === 'tool');
      if (req.tools.length > 0 && !alreadyCalledTools) {
        for (const [i, tool] of req.tools.entries()) {
          yield { type: 'tool_call', call: { id: `call_${i}`, name: tool.name, args: argsFor(tool.name, prompt) } };
        }
        yield { type: 'usage', inputTokens, outputTokens: 12 * req.tools.length };
        yield { type: 'done' };
        return;
      }

      let text = compose(req.persona, req, rng);
      if (text.startsWith('{') && rng() < chaos.malformedRate) {
        text = text.slice(0, Math.floor(text.length / 2)); // truncated JSON
      }

      const chunks = text.match(/\S+\s*/g) ?? [text];
      const perChunk = Math.round(between(rng, minLatency, maxLatency) / 20);
      for (const chunk of chunks) {
        if (perChunk > 0) await sleep(perChunk, req.signal);
        yield { type: 'text', text: chunk };
      }
      yield { type: 'usage', inputTokens, outputTokens: approxTokens(text) };
      yield { type: 'done' };
    },
  };
}
