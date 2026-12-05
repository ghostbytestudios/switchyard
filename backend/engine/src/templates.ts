import type { WorkflowGraph } from '@switchyard/shared';

export type WorkflowTemplate = {
  slug: string;
  name: string;
  description: string;
  sampleInput: { text: string };
  graph: WorkflowGraph;
};

export const supportTriage: WorkflowTemplate = {
  slug: 'support-ticket-triage',
  name: 'Support ticket triage',
  description: 'Classify a ticket, look up the customer or help articles, draft a reply, and wait for a lead to approve it. A rejection sends the draft back to the writer for up to two revisions.',
  sampleInput: {
    text: 'Hi, I was charged twice for invoice INV-2291 this month. Can you refund the extra payment? — dana@example.com',
  },
  graph: {
    state: { category: null, urgency: null },
    nodes: [
      { id: 'ticket', name: 'Ticket received', type: 'trigger', position: { x: 160, y: 0 }, config: { kind: 'webhook' } },
      {
        id: 'triage',
        name: 'Triage',
        type: 'agent',
        position: { x: 160, y: 110 },
        config: {
          persona: 'triage',
          instructions: 'Classify the ticket as billing, technical or general and rate urgency. Reply with JSON only.',
          prompt: '{{ $input.text }}',
          tools: [],
          model: 'simulated',
          retries: 2,
          timeoutMs: 20_000,
          writeState: { category: '{{ output.category }}', urgency: '{{ output.urgency }}' },
        },
      },
      {
        id: 'category',
        name: 'Category',
        type: 'router',
        position: { x: 160, y: 220 },
        config: {
          value: '{{ $state.category }}',
          routes: [
            { route: 'billing', equals: 'billing' },
            { route: 'technical', equals: 'technical' },
          ],
          defaultRoute: 'technical',
        },
      },
      {
        id: 'crm_lookup',
        name: 'CRM lookup',
        type: 'tool',
        position: { x: 30, y: 330 },
        config: { tool: 'crm.lookup_customer', args: { email: 'dana@example.com' }, retries: 2, timeoutMs: 10_000, writeState: {} },
      },
      {
        id: 'kb_search',
        name: 'Knowledge base search',
        type: 'tool',
        position: { x: 290, y: 330 },
        config: { tool: 'kb.search', args: { query: '{{ $input.text }}' }, retries: 2, timeoutMs: 10_000, writeState: {} },
      },
      {
        id: 'writer',
        name: 'Reply writer',
        type: 'agent',
        position: { x: 160, y: 440 },
        config: {
          persona: 'writer',
          instructions: 'Write a short, warm reply. Never promise a refund amount.',
          prompt:
            'Ticket: {{ $input.text }}\nCategory: {{ $state.category }}\nCustomer: {{ nodes.crm_lookup.output }}\nArticles: {{ nodes.kb_search.output }}',
          tools: [],
          model: 'simulated',
          retries: 2,
          timeoutMs: 30_000,
          writeState: { draft: '{{ output.text }}' },
        },
      },
      {
        id: 'approve',
        name: 'Lead approves reply',
        type: 'approval',
        position: { x: 160, y: 550 },
        config: { message: 'Check the draft before it goes to the customer.', role: 'approver', maxRevisions: 2 },
      },
      {
        id: 'send',
        name: 'Send reply',
        type: 'output',
        position: { x: 160, y: 660 },
        config: { template: '{{ $state.draft }}' },
      },
      {
        id: 'note_1',
        name: 'Note',
        type: 'note',
        position: { x: 420, y: 100 },
        config: { text: 'Turn up fault injection to watch retries recover the run.' },
      },
    ],
    edges: [
      { id: 'e1', source: 'ticket', target: 'triage' },
      { id: 'e2', source: 'triage', target: 'category' },
      { id: 'e3', source: 'category', target: 'crm_lookup', route: 'billing' },
      { id: 'e4', source: 'category', target: 'kb_search', route: 'technical' },
      { id: 'e5', source: 'crm_lookup', target: 'writer' },
      { id: 'e6', source: 'kb_search', target: 'writer' },
      { id: 'e7', source: 'writer', target: 'approve' },
      { id: 'e8', source: 'approve', target: 'send', when: 'approved' },
      { id: 'e9', source: 'approve', target: 'writer', when: 'rejected', loop: true },
    ],
  },
};

export const incidentSummary: WorkflowTemplate = {
  slug: 'incident-summary',
  name: 'Incident summary',
  description: 'On an alert, check recent deploys and help articles in parallel, then write a summary for the on-call channel.',
  sampleInput: { text: 'Alert: api error rate above 5% for 10 minutes, users see 502 errors.' },
  graph: {
    state: {},
    nodes: [
      { id: 'alert', name: 'Alert received', type: 'trigger', position: { x: 160, y: 0 }, config: { kind: 'webhook' } },
      {
        id: 'deploys',
        name: 'Recent deploys',
        type: 'tool',
        position: { x: 30, y: 110 },
        config: { tool: 'deploys.recent', args: { service: 'api' }, retries: 2, timeoutMs: 10_000, writeState: {} },
      },
      {
        id: 'research',
        name: 'Known issues',
        type: 'agent',
        position: { x: 290, y: 110 },
        config: {
          persona: 'researcher',
          instructions: 'Find help articles that match the alert.',
          prompt: '{{ $input.text }}',
          tools: ['kb.search'],
          model: 'simulated',
          retries: 2,
          timeoutMs: 20_000,
          writeState: {},
        },
      },
      {
        id: 'summary',
        name: 'Write summary',
        type: 'agent',
        position: { x: 160, y: 220 },
        config: {
          persona: 'generic',
          instructions: 'Summarise for on-call engineers in three lines.',
          prompt: 'Alert: {{ $input.text }} Deploys: {{ nodes.deploys.output }} Research: {{ nodes.research.output.text }}',
          tools: [],
          model: 'simulated',
          retries: 2,
          timeoutMs: 20_000,
          writeState: {},
        },
      },
      {
        id: 'post',
        name: 'Post to on-call',
        type: 'output',
        position: { x: 160, y: 330 },
        config: { template: '{{ nodes.summary.output.text }}' },
      },
    ],
    edges: [
      { id: 'e1', source: 'alert', target: 'deploys' },
      { id: 'e2', source: 'alert', target: 'research' },
      { id: 'e3', source: 'deploys', target: 'summary' },
      { id: 'e4', source: 'research', target: 'summary' },
      { id: 'e5', source: 'summary', target: 'post' },
    ],
  },
};

export const dailyIncidentDigest: WorkflowTemplate = {
  slug: 'daily-incident-digest',
  name: 'Daily incident digest',
  description: 'Every weekday at 09:00, check recent deploys and known issues, then post a short digest for the on-call team.',
  sampleInput: { text: 'Daily digest for the api service.' },
  graph: {
    state: {},
    nodes: [
      {
        id: 'every_morning',
        name: 'Weekdays at 09:00',
        type: 'schedule',
        position: { x: 160, y: 0 },
        config: { cron: '0 9 * * 1-5', timezone: 'UTC', input: { text: 'Daily digest for the api service.' } },
      },
      {
        id: 'deploys',
        name: 'Recent deploys',
        type: 'tool',
        position: { x: 30, y: 110 },
        config: { tool: 'deploys.recent', args: { service: 'api' }, retries: 2, timeoutMs: 10_000, writeState: {} },
      },
      {
        id: 'research',
        name: 'Known issues',
        type: 'agent',
        position: { x: 290, y: 110 },
        config: {
          persona: 'researcher',
          instructions: 'Find help articles about open issues for the api service.',
          prompt: '{{ $input.text }}',
          tools: ['kb.search'],
          model: 'simulated',
          retries: 2,
          timeoutMs: 20_000,
          writeState: {},
        },
      },
      {
        id: 'digest',
        name: 'Write digest',
        type: 'agent',
        position: { x: 160, y: 220 },
        config: {
          persona: 'generic',
          instructions: 'Write a digest for on-call engineers in three lines.',
          prompt: 'Deploys: {{ nodes.deploys.output }} Known issues: {{ nodes.research.output.text }}',
          tools: [],
          model: 'simulated',
          retries: 2,
          timeoutMs: 20_000,
          writeState: {},
        },
      },
      {
        id: 'post',
        name: 'Post digest',
        type: 'output',
        position: { x: 160, y: 330 },
        config: { template: '{{ nodes.digest.output.text }}' },
      },
    ],
    edges: [
      { id: 'e1', source: 'every_morning', target: 'deploys' },
      { id: 'e2', source: 'every_morning', target: 'research' },
      { id: 'e3', source: 'deploys', target: 'digest' },
      { id: 'e4', source: 'research', target: 'digest' },
      { id: 'e5', source: 'digest', target: 'post' },
    ],
  },
};

export const ticketBatchRouting: WorkflowTemplate = {
  slug: 'ticket-batch-routing',
  name: 'Ticket batch routing',
  description: 'For each ticket in a list, a model selects a queue. A technical ticket also gets a help article search. The output has one line for each ticket.',
  sampleInput: {
    text: '["I was charged twice for invoice INV-2291. Please refund the extra payment.", "The dashboard shows a 502 error after login.", "Where is your office?"]',
  },
  graph: {
    state: {},
    nodes: [
      { id: 'start', name: 'Tickets received', type: 'trigger', position: { x: 160, y: 0 }, config: { kind: 'manual' } },
      { id: 'each', name: 'For each ticket', type: 'foreach', position: { x: 160, y: 110 }, config: { items: '{{ $input.text }}', maxItems: 50 } },
      {
        id: 'queue',
        name: 'Select a queue',
        type: 'model_router',
        position: { x: 160, y: 230 },
        config: {
          model: 'simulated',
          instructions: 'Select the queue for the support ticket.',
          input: '{{ nodes.each.output.item }}',
          routes: [
            { route: 'billing', description: 'An invoice, a refund, a charge or a payment' },
            { route: 'technical', description: 'An error, an outage, a login problem or the dashboard' },
          ],
          defaultRoute: 'general',
          retries: 2,
          timeoutMs: 20_000,
          writeState: {},
        },
      },
      {
        id: 'articles',
        name: 'Help articles',
        type: 'tool',
        position: { x: 30, y: 360 },
        config: { tool: 'kb.search', args: { query: '{{ nodes.each.output.item }}' }, retries: 2, timeoutMs: 10_000, writeState: {} },
      },
      {
        id: 'line',
        name: 'Ticket line',
        type: 'output',
        position: { x: 160, y: 470 },
        config: { template: '{{ nodes.queue.output.route }}: {{ nodes.each.output.item }}' },
      },
      { id: 'report', name: 'Routing report', type: 'output', position: { x: 440, y: 230 }, config: { template: '{{ nodes.each.output.results }}' } },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'each' },
      { id: 'e2', source: 'each', target: 'queue', route: 'each' },
      { id: 'e3', source: 'queue', target: 'articles', route: 'technical' },
      { id: 'e4', source: 'queue', target: 'line', route: 'billing' },
      { id: 'e5', source: 'queue', target: 'line', route: 'general' },
      { id: 'e6', source: 'articles', target: 'line' },
      { id: 'e7', source: 'line', target: 'each', loop: true },
      { id: 'e8', source: 'each', target: 'report', route: 'done' },
    ],
  },
};

export const templates: WorkflowTemplate[] = [supportTriage, incidentSummary, dailyIncidentDigest, ticketBatchRouting];
