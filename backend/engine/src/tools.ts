import type { ToolSpec } from '@switchyard/shared';

export type ToolContext = { tenantId?: string; signal?: AbortSignal };

export type ToolDef = ToolSpec & {
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<unknown>;
};

export type ToolRegistry = {
  get(name: string): ToolDef | undefined;
  specs(names: string[]): ToolSpec[];
  list(): ToolSpec[];
};

export function createToolRegistry(defs: ToolDef[]): ToolRegistry {
  const byName = new Map(defs.map((d) => [d.name, d]));
  return {
    get: (name) => byName.get(name),
    specs: (names) =>
      names.flatMap((n) => {
        const d = byName.get(n);
        return d ? [{ name: d.name, description: d.description, parameters: d.parameters }] : [];
      }),
    list: () => defs.map(({ name, description, parameters }) => ({ name, description, parameters })),
  };
}

const customers = [
  { email: 'dana@example.com', name: 'Dana Reyes', plan: 'Team', invoices: [{ id: 'INV-2291', amount: 240, status: 'paid twice' }] },
  { email: 'sam@example.com', name: 'Sam Okafor', plan: 'Starter', invoices: [{ id: 'INV-2307', amount: 29, status: 'paid' }] },
  { email: 'lee@example.com', name: 'Lee Park', plan: 'Enterprise', invoices: [] },
];

const articles = [
  { id: 'kb-101', title: 'Resetting two-factor authentication', tags: ['login', '2fa', 'account'] },
  { id: 'kb-114', title: 'Fixing webhook signature errors', tags: ['api', 'webhook', 'error'] },
  { id: 'kb-120', title: 'Why the dashboard shows a 502', tags: ['error', 'outage', '502'] },
  { id: 'kb-131', title: 'Exporting data to CSV', tags: ['export', 'csv', 'data'] },
];

const deploys = [
  { id: 'dep-881', service: 'api', at: '2026-11-28T14:02:00Z', author: 'ci', change: 'Bump connection pool to 50' },
  { id: 'dep-882', service: 'web', at: '2026-11-28T15:40:00Z', author: 'ci', change: 'New billing page' },
];

const words = (v: unknown) => String(v ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

export const builtinTools: ToolDef[] = [
  {
    name: 'crm.lookup_customer',
    description: 'Find a customer by email and return their plan and recent invoices.',
    parameters: { type: 'object', required: ['email'], properties: { email: { type: 'string', description: 'The email address of the customer.' } } },
    async run(args) {
      const email = String(args.email ?? '').toLowerCase();
      return customers.find((c) => c.email === email) ?? { found: false, email };
    },
  },
  {
    name: 'kb.search',
    description: 'Search help-center articles by keywords.',
    parameters: { type: 'object', required: ['query'], properties: { query: { type: 'string', description: 'The keywords to search for.' } } },
    async run(args) {
      const q = new Set(words(args.query));
      const hits = articles.filter((a) => a.tags.some((t) => q.has(t)) || words(a.title).some((w) => q.has(w)));
      return { query: args.query, results: hits.slice(0, 3) };
    },
  },
  {
    name: 'deploys.recent',
    description: 'List deploys from the last 24 hours, optionally for one service.',
    parameters: { type: 'object', properties: { service: { type: 'string', description: 'The service name, for example api or web.' } } },
    async run(args) {
      const service = args.service ? String(args.service) : undefined;
      return { deploys: deploys.filter((d) => !service || d.service === service) };
    },
  },
];
