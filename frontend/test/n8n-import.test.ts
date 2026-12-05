import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { NodeOf, NodeType, WorkflowGraph } from '@switchyard/shared';
import { convertN8n, isN8nWorkflow, N8nImportError } from '../src/lib/n8n-import';

const support = JSON.parse(readFileSync(new URL('./fixtures/n8n-support.json', import.meta.url), 'utf8'));

function nodeOf<T extends NodeType>(graph: WorkflowGraph, id: string, type: T): NodeOf<T> {
  const node = graph.nodes.find((n) => n.id === id);
  if (!node || node.type !== type) throw new Error(`no ${type} node ${id}`);
  return node as NodeOf<T>;
}

const edgesOf = (graph: WorkflowGraph) =>
  graph.edges.map((e) => `${e.source}>${e.target}${e.route ? `:${e.route}` : ''}${e.when ? `!${e.when}` : ''}`).sort();

const n8n = (nodes: object[], connections: object = {}, extra: object = {}) => ({ name: 'Test', nodes, connections, ...extra });
const main = (...outputs: string[][]) => ({ main: outputs.map((targets) => targets.map((node) => ({ node, type: 'main', index: 0 }))) });
const manual = { name: 'Start', type: 'n8n-nodes-base.manualTrigger', position: [0, 0], parameters: {} };

describe('isN8nWorkflow', () => {
  it('accepts an n8n file and refuses other files', () => {
    expect(isN8nWorkflow(support)).toBe(true);
    expect(isN8nWorkflow({ format: 'switchyard.workflow/v1', nodes: [], connections: {} })).toBe(false);
    expect(isN8nWorkflow({ nodes: [{ name: 'no type' }], connections: {} })).toBe(false);
    expect(isN8nWorkflow(null)).toBe(false);
    expect(() => convertN8n({ graph: {} })).toThrow(N8nImportError);
    expect(() => convertN8n({ nodes: [], connections: {} })).toThrow('no nodes');
  });
});

describe('convertN8n with a support workflow', () => {
  const result = convertN8n(support);
  const { graph } = result;

  it('keeps one start node and maps the nodes that have an equivalent', () => {
    expect(result.name).toBe('Support ticket reply');
    expect(result.total).toBe(11);
    expect(result.converted.map((c) => `${c.name}=${c.to}`)).toEqual([
      'Webhook=trigger',
      'Is urgent?=router',
      'Reply agent=agent',
      'Save reply=http',
      'Respond=output',
      'Respond with error=output',
    ]);
    expect(nodeOf(graph, 'webhook', 'trigger').config.kind).toBe('webhook');
    expect(graph.nodes.filter((n) => n.type === 'trigger' || n.type === 'schedule')).toHaveLength(1);
  });

  it('lists each node that has no equivalent and puts a note on the canvas', () => {
    expect(result.unsupported.map((u) => u.name).sort()).toEqual(['Calculator', 'Do nothing', 'Post to Slack', 'When clicking Test workflow']);
    expect(result.merged).toEqual([{ name: 'OpenAI Chat Model', from: '@n8n/n8n-nodes-langchain.lmChatOpenAi', into: 'Reply agent' }]);
    const slack = nodeOf(graph, 'note_post_to_slack', 'note');
    expect(slack.config.text).toContain('"Post to Slack" (n8n-nodes-base.slack) has no equivalent');
    expect(nodeOf(graph, 'note_sticky_note', 'note').config.text).toContain('Urgent tickets');
    const report = nodeOf(graph, 'note_import_report', 'note');
    expect(report.config.text).toContain('"Calculator"');
    expect(report.config.text).toContain('gpt-4o-mini');
  });

  it('connects around the nodes that have no equivalent and keeps the branches', () => {
    expect(edgesOf(graph)).toEqual([
      'is_urgent>reply_agent:true',
      'is_urgent>respond:false',
      'reply_agent>respond_with_error!error',
      'reply_agent>save_reply',
      'save_reply>respond',
      'webhook>is_urgent',
    ]);
  });

  it('converts the conditions of an IF node and reports the operator that has no equivalent', () => {
    const router = nodeOf(graph, 'is_urgent', 'router');
    expect(router.config.defaultRoute).toBe('false');
    expect(router.config.routes).toEqual([
      {
        route: 'true',
        equals: 'true',
        match: 'any',
        conditions: [
          { value: '{{ $input.priority }}', op: 'equals', compare: 'urgent', ignoreCase: true },
          { value: '{{ $input.subject }}', op: 'contains', compare: 'refund', ignoreCase: true },
        ],
      },
    ]);
    expect(result.warnings).toContain('"Is urgent?": one condition has no equivalent operator. Set the conditions again in the node settings.');
  });

  it('converts the prompt of an agent and marks an expression that has no equivalent', () => {
    const agent = nodeOf(graph, 'reply_agent', 'agent');
    expect(agent.config.instructions).toBe('You are a support agent.');
    expect(agent.config.prompt).toBe(
      'Write a reply to this ticket: {{ $input.text }} from {{ $input.email }} at [n8n expression: $now.toISO()]',
    );
    expect(agent.config.retries).toBe(3);
    expect(agent.config.model).toBe('simulated');
    expect(result.warnings.some((w) => w.startsWith('"Reply agent": one n8n expression has no equivalent.'))).toBe(true);
    expect(result.warnings).toContain('"Reply agent": select a model in the node settings. n8n used the model "gpt-4o-mini".');
  });

  it('converts an HTTP request and asks for a connection', () => {
    const http = nodeOf(graph, 'save_reply', 'http');
    expect(http.config).toMatchObject({
      method: 'POST',
      url: 'https://api.example.com/tickets?source=n8n',
      headers: { 'X-Team': 'support' },
      body: '{ "reply": "{{ nodes.reply_agent.output.output }}" }',
      timeoutMs: 5000,
    });
    expect(http.config.connectionId).toBeUndefined();
    expect(result.warnings.some((w) => w.startsWith('"Save reply": the node used an n8n credential.'))).toBe(true);
  });

  it('turns the n8n layout from left to right into top to bottom', () => {
    const at = (id: string) => graph.nodes.find((n) => n.id === id)!.position;
    expect(at('webhook').y).toBeLessThan(at('is_urgent').y);
    expect(at('is_urgent').y).toBeLessThan(at('reply_agent').y);
    expect(at('reply_agent').x).toBeLessThan(at('note_post_to_slack').x);
  });
});

describe('convertN8n with other node types', () => {
  it('converts a schedule trigger and the time zone of the workflow', () => {
    const schedule = (rule: object) =>
      nodeOf(
        convertN8n(
          n8n([{ name: 'Every', type: 'n8n-nodes-base.scheduleTrigger', position: [0, 0], parameters: { rule: { interval: [rule] } } }], {}, { settings: { timezone: 'America/New_York' } }),
        ).graph,
        'every',
        'schedule',
      ).config;
    expect(schedule({ field: 'cronExpression', expression: '0 30 9 * * 1-5' })).toMatchObject({ cron: '30 9 * * 1-5', timezone: 'America/New_York' });
    expect(schedule({ field: 'minutes', minutesInterval: 15 }).cron).toBe('*/15 * * * *');
    expect(schedule({ field: 'hours', hoursInterval: 2, triggerAtMinute: 5 }).cron).toBe('5 */2 * * *');
    expect(schedule({ triggerAtHour: 9 }).cron).toBe('0 9 * * *');
    expect(schedule({ field: 'weeks', triggerAtDay: [1, 3], triggerAtHour: 8, triggerAtMinute: 30 }).cron).toBe('30 8 * * 1,3');
    expect(schedule({ field: 'months', triggerAtDayOfMonth: 15, triggerAtHour: 6 }).cron).toBe('0 6 15 * *');
  });

  it('prefers a schedule to a manual trigger and starts the two flows from it', () => {
    const result = convertN8n(
      n8n(
        [
          manual,
          { name: 'Nightly', type: 'n8n-nodes-base.scheduleTrigger', position: [0, 200], parameters: { rule: { interval: [{ triggerAtHour: 2 }] } } },
          { name: 'Call A', type: 'n8n-nodes-base.httpRequest', position: [200, 0], parameters: { url: 'https://a.example.com' } },
          { name: 'Call B', type: 'n8n-nodes-base.httpRequest', position: [200, 200], parameters: { requestMethod: 'HEAD', url: 'https://b.example.com' } },
        ],
        { Start: main(['Call A']), Nightly: main(['Call B']) },
      ),
    );
    expect(edgesOf(result.graph)).toEqual(['nightly>call_a', 'nightly>call_b']);
    expect(result.unsupported.map((u) => u.name)).toEqual(['Start']);
    expect(nodeOf(result.graph, 'call_b', 'http').config.method).toBe('GET');
    expect(result.warnings).toContain('"Call B": Switchyard has no HEAD method. The import uses GET.');
  });

  it('converts a switch node with named outputs and a fallback output', () => {
    const rule = (key: string, value: string) => ({
      conditions: { options: {}, conditions: [{ leftValue: '={{ $json.topic }}', rightValue: value, operator: { type: 'string', operation: 'equals' } }], combinator: 'and' },
      renameOutput: true,
      outputKey: key,
    });
    const result = convertN8n(
      n8n(
        [
          manual,
          { name: 'Topic', type: 'n8n-nodes-base.switch', position: [200, 0], parameters: { rules: { values: [rule('billing', 'billing'), rule('tech', 'technical')] }, options: { fallbackOutput: 'extra' } } },
          { name: 'A', type: 'n8n-nodes-base.httpRequest', position: [400, 0], parameters: { url: 'https://a.example.com' } },
          { name: 'B', type: 'n8n-nodes-base.httpRequest', position: [400, 100], parameters: { url: 'https://b.example.com' } },
          { name: 'C', type: 'n8n-nodes-base.httpRequest', position: [400, 200], parameters: { url: 'https://c.example.com' } },
        ],
        { Start: main(['Topic']), Topic: main(['A'], ['B'], ['C']) },
      ),
    );
    const router = nodeOf(result.graph, 'topic', 'router');
    expect(router.config.routes.map((r) => r.route)).toEqual(['billing', 'tech']);
    expect(router.config.routes[1]!.conditions).toEqual([{ value: '{{ $input.topic }}', op: 'equals', compare: 'technical' }]);
    expect(router.config.defaultRoute).toBe('fallback');
    expect(edgesOf(result.graph)).toEqual(['start>topic', 'topic>a:billing', 'topic>b:tech', 'topic>c:fallback']);
  });

  it('converts the conditions of an old IF node', () => {
    const result = convertN8n(
      n8n(
        [
          manual,
          {
            name: 'Check',
            type: 'n8n-nodes-base.if',
            position: [200, 0],
            parameters: { conditions: { string: [{ value1: '={{$json["status"]}}', operation: 'notEqual', value2: 'closed' }], number: [{ value1: '={{$json.count}}', operation: 'larger', value2: 3 }] }, combineOperation: 'any' },
          },
        ],
        { Start: main(['Check']) },
      ),
    );
    expect(nodeOf(result.graph, 'check', 'router').config.routes[0]).toMatchObject({
      match: 'any',
      conditions: [
        { value: '{{ $input.status }}', op: 'not_equals', compare: 'closed' },
        { value: '{{ $input.count }}', op: 'gt', compare: '3' },
      ],
    });
  });

  it('converts a text classifier into a model router', () => {
    const result = convertN8n(
      n8n(
        [
          { name: 'Chat', type: '@n8n/n8n-nodes-langchain.chatTrigger', position: [0, 0], parameters: {} },
          {
            name: 'Classify',
            type: '@n8n/n8n-nodes-langchain.textClassifier',
            position: [200, 0],
            parameters: { inputText: '={{ $json.chatInput }}', categories: { categories: [{ category: 'sales', description: 'A question about prices' }, { category: 'support', description: 'A problem' }] }, options: { fallback: 'other' } },
          },
          { name: 'Sales', type: '@n8n/n8n-nodes-langchain.agent', position: [400, 0], parameters: { promptType: 'auto' } },
          { name: 'Other', type: 'n8n-nodes-base.respondToWebhook', position: [400, 200], parameters: {} },
          { name: 'Model', type: '@n8n/n8n-nodes-langchain.lmChatAnthropic', position: [200, 200], parameters: { model: 'claude-sonnet-4-5' } },
        ],
        { Chat: main(['Classify']), Classify: main(['Sales'], [], ['Other']), Model: { ai_languageModel: [[{ node: 'Classify', type: 'ai_languageModel', index: 0 }]] } },
      ),
    );
    const router = nodeOf(result.graph, 'classify', 'model_router');
    expect(router.config.input).toBe('{{ $input.text }}');
    expect(router.config.routes).toEqual([
      { route: 'sales', description: 'A question about prices' },
      { route: 'support', description: 'A problem' },
    ]);
    expect(router.config.defaultRoute).toBe('other');
    expect(edgesOf(result.graph)).toEqual(['chat>classify', 'classify>other:other', 'classify>sales:sales']);
    expect(nodeOf(result.graph, 'chat', 'trigger').config.kind).toBe('manual');
    expect(nodeOf(result.graph, 'sales', 'agent').config.prompt).toBe('{{ $input.text }}');
    expect(nodeOf(result.graph, 'other', 'output').config.template).toBe('{{ $input }}');
  });

  it('removes a connection that makes a loop and says so', () => {
    const result = convertN8n(
      n8n(
        [
          manual,
          { name: 'Loop Over Items', type: 'n8n-nodes-base.splitInBatches', position: [200, 0], parameters: {} },
          { name: 'Fetch', type: 'n8n-nodes-base.httpRequest', position: [400, 0], parameters: { url: 'https://a.example.com' } },
          { name: 'Check', type: 'n8n-nodes-base.if', position: [600, 0], parameters: {} },
        ],
        { Start: main(['Loop Over Items']), 'Loop Over Items': main([], ['Fetch']), Fetch: main(['Check']), Check: main(['Fetch'], ['Loop Over Items']) },
      ),
    );
    expect(edgesOf(result.graph)).toEqual(['fetch>check', 'start>fetch']);
    expect(result.warnings.filter((w) => w.includes('made a loop'))).toHaveLength(1);
    expect(result.unsupported).toEqual([
      { name: 'Loop Over Items', from: 'n8n-nodes-base.splitInBatches', reason: 'Use a for-each node in its place and connect the nodes of the loop again.' },
    ]);
  });

  it('adds a start node when the n8n workflow has no trigger', () => {
    const result = convertN8n(
      n8n(
        [
          { name: '1st call', type: 'n8n-nodes-base.httpRequest', position: [0, 0], parameters: { url: 'https://a.example.com' } },
          { name: '1st call!', type: 'n8n-nodes-base.httpRequest', position: [200, 0], parameters: { url: '' }, disabled: true },
          { name: 'Gmail', type: 'n8n-nodes-base.gmail', position: [400, 0], parameters: {} },
        ],
        { '1st call': main(['1st call!']), '1st call!': main(['Gmail']) },
      ),
    );
    expect(edgesOf(result.graph)).toEqual(['start>n_1st_call']);
    expect(result.warnings).toContain('The n8n workflow had no trigger. The import added a manual start node.');
    expect(result.unsupported.map((u) => u.reason)).toEqual([
      'The node was off in n8n. The connection goes around it.',
      'Use an HTTP request node or a custom tool in its place.',
    ]);
    expect(result.graph.nodes.filter((n) => n.type === 'note').map((n) => n.id).sort()).toEqual(['note_1st_call', 'note_gmail', 'note_import_report']);
  });

  it('uses a webhook trigger for an app trigger and warns about a node that has no input', () => {
    const result = convertN8n(
      n8n([
        { name: 'On new email', type: 'n8n-nodes-base.gmailTrigger', position: [0, 0], parameters: {} },
        { name: 'Alone', type: 'n8n-nodes-base.httpRequest', position: [0, 200], parameters: { url: 'https://a.example.com' } },
      ]),
    );
    expect(nodeOf(result.graph, 'on_new_email', 'trigger').config.kind).toBe('webhook');
    expect(result.warnings.some((w) => w.includes('"n8n-nodes-base.gmailTrigger" has no equivalent'))).toBe(true);
    expect(result.warnings.some((w) => w.startsWith('"Alone" has no connection from the start node.'))).toBe(true);
  });
});
