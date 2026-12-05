export type RunStatus = 'queued' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled';

export type Approval = { nodeId: string; name: string; message: string };

export type Run = {
  id: string;
  workflowId: string;
  status: RunStatus;
  input: Record<string, unknown>;
  output: unknown;
  error: string | null;
  tokens: number;
  costUsd: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  approvals: Approval[];
};

export type RunSummary = Pick<Run, 'id' | 'status' | 'tokens' | 'costUsd' | 'createdAt' | 'finishedAt'>;

export type Workflow = { id: string; name: string; description: string; version: number; updatedAt: string };

export type RunEvent = { id: number; seq: number; type: string; nodeId?: string; status?: RunStatus; [field: string]: unknown };

export type EventPage = { events: RunEvent[]; next: number; done: boolean };

export type RunInput = string | Record<string, unknown>;

export type ClientOptions = {
  baseUrl: string;
  apiKey: string;
  fetch?: typeof fetch;
  pollSeconds?: number;
};

export type RequestOptions = { signal?: AbortSignal };

export type StartOptions = RequestOptions & { wait?: number; seed?: number };

export type WaitOptions = RequestOptions & { timeoutMs?: number };

export type Decision = { nodeId: string; decision: 'approved' | 'rejected'; comment?: string };

export class SwitchyardError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'SwitchyardError';
    this.status = status;
    this.code = code;
  }
}

export class SwitchyardTimeoutError extends Error {
  readonly run: Run;

  constructor(run: Run, timeoutMs: number) {
    super(`The run ${run.id} did not end in ${timeoutMs} ms. Its status is ${run.status}.`);
    this.name = 'SwitchyardTimeoutError';
    this.run = run;
  }
}

const DEFAULT_POLL_SECONDS = 20;
const DEFAULT_TIMEOUT_MS = 300_000;
const RETRY_MS = 500;

export const isActive = (status: RunStatus) => status === 'queued' || status === 'running';

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

export class Switchyard {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetcher: typeof fetch;
  private readonly pollSeconds: number;

  constructor(options: ClientOptions) {
    if (!options.baseUrl) throw new Error('baseUrl is necessary, for example https://switchyard.example.com.');
    if (!options.apiKey) throw new Error('apiKey is necessary. Make a key on the API keys page.');
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.pollSeconds = options.pollSeconds ?? DEFAULT_POLL_SECONDS;
  }

  async listWorkflows(options: RequestOptions = {}): Promise<Workflow[]> {
    return (await this.json<{ workflows: Workflow[] }>('GET', '/workflows', undefined, options.signal)).workflows;
  }

  async listRuns(workflowId: string, options: RequestOptions & { limit?: number } = {}): Promise<RunSummary[]> {
    const query = options.limit === undefined ? '' : `?limit=${options.limit}`;
    return (await this.json<{ runs: RunSummary[] }>('GET', `/workflows/${encodeURIComponent(workflowId)}/runs${query}`, undefined, options.signal)).runs;
  }

  startRun(workflowId: string, input: RunInput = {}, options: StartOptions = {}): Promise<Run> {
    const body: Record<string, unknown> = { input };
    if (options.wait !== undefined) body.wait = options.wait;
    if (options.seed !== undefined) body.seed = options.seed;
    return this.json<Run>('POST', `/workflows/${encodeURIComponent(workflowId)}/runs`, body, options.signal);
  }

  getRun(runId: string, options: RequestOptions & { wait?: number } = {}): Promise<Run> {
    const query = options.wait === undefined ? '' : `?wait=${options.wait}`;
    return this.json<Run>('GET', `/runs/${encodeURIComponent(runId)}${query}`, undefined, options.signal);
  }

  async waitForRun(runId: string, options: WaitOptions = {}): Promise<Run> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const left = Math.max(0, deadline - Date.now());
      const started = Date.now();
      const run = await this.getRun(runId, { wait: Math.min(this.pollSeconds, left / 1000), signal: options.signal });
      if (!isActive(run.status)) return run;
      if (Date.now() >= deadline) throw new SwitchyardTimeoutError(run, timeoutMs);
      if (Date.now() - started < RETRY_MS) await sleep(RETRY_MS, options.signal);
      options.signal?.throwIfAborted();
    }
  }

  async run(workflowId: string, input: RunInput = {}, options: WaitOptions & { seed?: number } = {}): Promise<Run> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const started = Date.now();
    const first = await this.startRun(workflowId, input, {
      wait: Math.min(this.pollSeconds, timeoutMs / 1000),
      seed: options.seed,
      signal: options.signal,
    });
    if (!isActive(first.status)) return first;
    const left = timeoutMs - (Date.now() - started);
    if (left <= 0) throw new SwitchyardTimeoutError(first, timeoutMs);
    try {
      return await this.waitForRun(first.id, { timeoutMs: left, signal: options.signal });
    } catch (error) {
      if (error instanceof SwitchyardTimeoutError) throw new SwitchyardTimeoutError(error.run, timeoutMs);
      throw error;
    }
  }

  cancelRun(runId: string, options: RequestOptions = {}): Promise<Run> {
    return this.json<Run>('POST', `/runs/${encodeURIComponent(runId)}/cancel`, undefined, options.signal);
  }

  decideApproval(runId: string, decision: Decision, options: RequestOptions = {}): Promise<Run> {
    return this.json<Run>('POST', `/runs/${encodeURIComponent(runId)}/approvals`, decision, options.signal);
  }

  approve(runId: string, nodeId: string, comment?: string, options: RequestOptions = {}): Promise<Run> {
    return this.decideApproval(runId, { nodeId, decision: 'approved', comment }, options);
  }

  reject(runId: string, nodeId: string, comment?: string, options: RequestOptions = {}): Promise<Run> {
    return this.decideApproval(runId, { nodeId, decision: 'rejected', comment }, options);
  }

  listEvents(runId: string, options: RequestOptions & { after?: number; limit?: number } = {}): Promise<EventPage> {
    const query = new URLSearchParams();
    if (options.after !== undefined) query.set('after', String(options.after));
    if (options.limit !== undefined) query.set('limit', String(options.limit));
    const suffix = query.size > 0 ? `?${query}` : '';
    return this.json<EventPage>('GET', `/runs/${encodeURIComponent(runId)}/events${suffix}`, undefined, options.signal);
  }

  async *streamEvents(runId: string, options: RequestOptions & { after?: number } = {}): AsyncGenerator<RunEvent, void, void> {
    let after = options.after ?? 0;
    while (!options.signal?.aborted) {
      let seen = 0;
      for await (const event of this.readStream(runId, after, options.signal)) {
        after = event.id;
        seen += 1;
        yield event;
        if (event.type === 'run.completed' && event.status !== 'waiting') return;
      }
      if (seen > 0) continue;
      const run = await this.getRun(runId, { signal: options.signal });
      if (isActive(run.status) || run.status === 'waiting') {
        await sleep(RETRY_MS, options.signal);
        continue;
      }
      for (;;) {
        const page = await this.listEvents(runId, { after, signal: options.signal });
        for (const event of page.events) {
          after = event.id;
          yield event;
        }
        if (page.done || page.events.length === 0) return;
      }
    }
  }

  private async *readStream(runId: string, after: number, signal?: AbortSignal): AsyncGenerator<RunEvent, void, void> {
    const res = await this.send('GET', `/runs/${encodeURIComponent(runId)}/events?stream=1&after=${after}`, undefined, signal, 'text/event-stream');
    if (!res.body) return;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let end = buffer.indexOf('\n\n');
        while (end >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = block
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart())
            .join('\n');
          if (data) yield JSON.parse(data) as RunEvent;
          end = buffer.indexOf('\n\n');
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }

  private async send(method: string, path: string, body: unknown, signal: AbortSignal | undefined, accept: string): Promise<Response> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.apiKey}`, accept };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await this.fetcher(`${this.baseUrl}/api/v1${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    if (res.ok) return res;
    const text = await res.text();
    let code = 'error';
    let message = text || res.statusText;
    try {
      const parsed = JSON.parse(text) as { error?: { code?: string; message?: string } | string };
      if (typeof parsed.error === 'string') message = parsed.error;
      else if (parsed.error) {
        code = parsed.error.code ?? code;
        message = parsed.error.message ?? message;
      }
    } catch {
      message = text || res.statusText;
    }
    throw new SwitchyardError(res.status, code, message);
  }

  private async json<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const res = await this.send(method, path, body, signal, 'application/json');
    return (await res.json()) as T;
  }
}
