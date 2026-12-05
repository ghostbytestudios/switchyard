import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Switchyard, SwitchyardError, SwitchyardTimeoutError, type Run, type RunEvent, type RunStatus } from '../src/index';

type Seen = { method: string; url: string; auth: string; accept: string; lastEventId: string; body: unknown };

const KEY = 'sy_test_key';

function run(status: RunStatus, extra: Partial<Run> = {}): Run {
  return {
    id: 'run-1',
    workflowId: 'wf-1',
    status,
    input: { text: '' },
    output: status === 'succeeded' ? { text: 'Done' } : null,
    error: null,
    tokens: 0,
    costUsd: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    startedAt: null,
    finishedAt: null,
    approvals: [],
    ...extra,
  };
}

const event = (id: number, type: string, extra: Record<string, unknown> = {}): RunEvent => ({ id, seq: id - 1, type, ...extra });

const sse = (events: RunEvent[]) => `retry: 500\n\n${events.map((e) => `id: ${e.id}\ndata: ${JSON.stringify(e)}\n\n`).join('')}`;

describe('the TypeScript client', () => {
  let server: Server;
  let client: Switchyard;
  let seen: Seen[];
  let handler: (req: Seen, res: ServerResponse) => void;

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  beforeEach(async () => {
    seen = [];
    handler = (_req, res) => json(res, 500, { error: { code: 'error', message: 'No handler.' } });
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      let text = '';
      req.on('data', (chunk) => (text += chunk));
      req.on('end', () => {
        const record: Seen = {
          method: req.method ?? '',
          url: req.url ?? '',
          auth: req.headers.authorization ?? '',
          accept: req.headers.accept ?? '',
          lastEventId: String(req.headers['last-event-id'] ?? ''),
          body: text ? JSON.parse(text) : undefined,
        };
        seen.push(record);
        handler(record, res);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    client = new Switchyard({ baseUrl: `http://127.0.0.1:${port}/`, apiKey: KEY, pollSeconds: 1 });
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it('needs a base URL and an API key', () => {
    expect(() => new Switchyard({ baseUrl: '', apiKey: KEY })).toThrow(/baseUrl/);
    expect(() => new Switchyard({ baseUrl: 'http://localhost', apiKey: '' })).toThrow(/apiKey/);
  });

  it('sends the key and reads the list of workflows', async () => {
    handler = (_req, res) => json(res, 200, { workflows: [{ id: 'wf-1', name: 'Triage', description: '', version: 2, updatedAt: 'now' }] });
    expect(await client.listWorkflows()).toEqual([{ id: 'wf-1', name: 'Triage', description: '', version: 2, updatedAt: 'now' }]);
    expect(seen).toEqual([expect.objectContaining({ method: 'GET', url: '/api/v1/workflows', auth: `Bearer ${KEY}`, accept: 'application/json' })]);
  });

  it('starts a run with text or an object as the input', async () => {
    handler = (_req, res) => json(res, 202, run('queued'));
    await client.startRun('wf-1', 'Login is broken');
    await client.startRun('wf-1', { ticket: 42 }, { wait: 5, seed: 7 });
    await client.startRun('wf-1');
    expect(seen.map((item) => item.body)).toEqual([{ input: 'Login is broken' }, { input: { ticket: 42 }, wait: 5, seed: 7 }, { input: {} }]);
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/api/v1/workflows/wf-1/runs' });
  });

  it('gives the error of the API as a SwitchyardError', async () => {
    handler = (_req, res) => json(res, 404, { error: { code: 'not_found', message: 'Run not found.' } });
    const error = await client.getRun('nope').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SwitchyardError);
    expect(error).toMatchObject({ status: 404, code: 'not_found', message: 'Run not found.' });

    handler = (_req, res) => {
      res.writeHead(502, { 'content-type': 'text/plain' });
      res.end('Bad gateway');
    };
    await expect(client.getRun('nope')).rejects.toMatchObject({ status: 502, code: 'error', message: 'Bad gateway' });
  });

  it('run() starts a run and waits until the run ends', async () => {
    const answers = [run('queued'), run('running'), run('succeeded')];
    handler = (_req, res) => {
      const next = answers.shift()!;
      json(res, next.status === 'succeeded' ? 200 : 202, next);
    };
    const done = await client.run('wf-1', { text: 'hello' });
    expect(done).toMatchObject({ status: 'succeeded', output: { text: 'Done' } });
    expect(seen.map((item) => `${item.method} ${item.url}`)).toEqual([
      'POST /api/v1/workflows/wf-1/runs',
      expect.stringMatching(/^GET \/api\/v1\/runs\/run-1\?wait=/),
      expect.stringMatching(/^GET \/api\/v1\/runs\/run-1\?wait=/),
    ]);
    expect(seen[0]!.body).toEqual({ input: { text: 'hello' }, wait: 1 });
  });

  it('run() returns a run that waits for an approval', async () => {
    const waiting = run('waiting', { approvals: [{ nodeId: 'check', name: 'Check', message: 'OK?' }] });
    handler = (_req, res) => json(res, 200, waiting);
    expect(await client.run('wf-1')).toEqual(waiting);
    expect(seen).toHaveLength(1);
  });

  it('run() stops with a timeout error that has the last state of the run', async () => {
    handler = (_req, res) => json(res, 202, run('running'));
    const error = await client.run('wf-1', {}, { timeoutMs: 700 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SwitchyardTimeoutError);
    expect((error as SwitchyardTimeoutError).run.status).toBe('running');
    expect((error as SwitchyardTimeoutError).message).toContain('700 ms');
  });

  it('sends a decision and a cancel request', async () => {
    handler = (_req, res) => json(res, 200, run('queued'));
    await client.approve('run-1', 'check', 'Good');
    await client.reject('run-1', 'check');
    await client.cancelRun('run-1');
    expect(seen.map((item) => [item.url, item.body])).toEqual([
      ['/api/v1/runs/run-1/approvals', { nodeId: 'check', decision: 'approved', comment: 'Good' }],
      ['/api/v1/runs/run-1/approvals', { nodeId: 'check', decision: 'rejected' }],
      ['/api/v1/runs/run-1/cancel', undefined],
    ]);
  });

  it('reads the events in pages', async () => {
    handler = (_req, res) => json(res, 200, { events: [event(4, 'node.started')], next: 4, done: false });
    expect(await client.listEvents('run-1', { after: 3, limit: 1 })).toEqual({ events: [event(4, 'node.started')], next: 4, done: false });
    expect(seen[0]!.url).toBe('/api/v1/runs/run-1/events?after=3&limit=1');
  });

  it('streams the events, connects again after the stream closes and stops when the run ends', async () => {
    const parts = [
      [event(1, 'run.started'), event(2, 'node.started', { nodeId: 'a' })],
      [event(3, 'run.completed', { status: 'waiting' })],
      [event(4, 'node.completed', { nodeId: 'b' }), event(5, 'run.completed', { status: 'succeeded' }), event(6, 'never')],
    ];
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const text = sse(parts.shift() ?? []);
      res.write(text.slice(0, 30));
      setTimeout(() => res.end(text.slice(30)), 20);
    };
    const got: RunEvent[] = [];
    for await (const item of client.streamEvents('run-1')) got.push(item);
    expect(got.map((item) => item.id)).toEqual([1, 2, 3, 4, 5]);
    expect(seen.map((item) => item.url)).toEqual([
      '/api/v1/runs/run-1/events?stream=1&after=0',
      '/api/v1/runs/run-1/events?stream=1&after=2',
      '/api/v1/runs/run-1/events?stream=1&after=3',
    ]);
    expect(seen[0]!.accept).toBe('text/event-stream');
  });

  it('stops a stream when the run was cancelled and no more events come', async () => {
    handler = (req, res) => {
      if (req.url.includes('stream=1')) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(req.url.endsWith('after=0') ? sse([event(1, 'run.started')]) : ': keep-alive\n\n');
      } else if (req.url.includes('/events')) {
        json(res, 200, { events: [], next: 1, done: true });
      } else {
        json(res, 200, run('cancelled'));
      }
    };
    const got: RunEvent[] = [];
    for await (const item of client.streamEvents('run-1')) got.push(item);
    expect(got.map((item) => item.id)).toEqual([1]);
  });
});
