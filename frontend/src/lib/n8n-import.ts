import {
  GraphError,
  canFail,
  validateGraph,
  workflowGraph,
  type Condition,
  type ConditionOp,
  type NodeType,
  type WorkflowGraph,
} from '@switchyard/shared';

export class N8nImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'N8nImportError';
  }
}

export type N8nConverted = { name: string; from: string; to: NodeType };
export type N8nMerged = { name: string; from: string; into: string };
export type N8nUnsupported = { name: string; from: string; reason: string };

export type N8nImport = {
  name: string;
  graph: WorkflowGraph;
  total: number;
  converted: N8nConverted[];
  merged: N8nMerged[];
  unsupported: N8nUnsupported[];
  warnings: string[];
};

type Json = Record<string, unknown>;
type Role = 'entry' | 'extra_entry' | 'node' | 'note' | 'bridge' | 'sub';
type OutputLabel = { route?: string; when?: 'error' } | null;

type Raw = {
  name: string;
  type: string;
  kind: string;
  x: number;
  y: number;
  parameters: Json;
  raw: Json;
  disabled: boolean;
  role: Role;
  to?: NodeType;
  id: string;
  reason?: string;
};

type Link = { from: string; output: number; to: string; channel: string };

const MAX_NODES = 300;
const ID = /^[a-z][a-z0-9_]{0,39}$/;
const KEY = /^[A-Za-z0-9_$-]+$/;

const AGENT_KINDS = new Set([
  'agent',
  'chainllm',
  'openai',
  'anthropic',
  'googlegemini',
  'ollama',
  'chainsummarization',
  'informationextractor',
  'sentimentanalysis',
]);

const MANUAL_TRIGGERS = new Set(['manualtrigger', 'start', 'chattrigger', 'manualchattrigger', 'executeworkflowtrigger']);
const WEBHOOK_TRIGGERS = new Set(['webhook', 'formtrigger']);
const SCHEDULE_TRIGGERS = new Set(['scheduletrigger', 'cron', 'interval']);

const BRIDGE_REASONS: Record<string, string> = {
  noop: 'The node does nothing. The connection goes around it.',
  merge: 'Switchyard joins branches without a merge node. The connection goes around it.',
  set: 'Switchyard has no node that edits fields. Put the values in the prompt or the template of the next node.',
  code: 'Switchyard does not run the code of an n8n node. Use an agent, an HTTP request or a custom tool in its place.',
  function: 'Switchyard does not run the code of an n8n node. Use an agent, an HTTP request or a custom tool in its place.',
  functionitem: 'Switchyard does not run the code of an n8n node. Use an agent, an HTTP request or a custom tool in its place.',
  wait: 'Switchyard has no wait node. Use an approval node if a person must continue the run.',
  splitinbatches: 'Use a for-each node in its place and connect the nodes of the loop again.',
  executeworkflow: 'Use a sub-workflow node in its place and select the workflow.',
};

const SUB_REASONS: Record<string, string> = {
  ai_tool: 'Add the tool as a custom tool or an MCP server on the Connectors page. Then select it in the agent node.',
  ai_memory: 'Switchyard agents have no memory node. Use the flow state to keep values.',
  ai_outputParser: 'Set the output schema in the agent node.',
};

const V2_OPS: Record<string, ConditionOp> = {
  equals: 'equals',
  notEquals: 'not_equals',
  contains: 'contains',
  notContains: 'not_contains',
  startsWith: 'starts_with',
  endsWith: 'ends_with',
  regex: 'matches',
  gt: 'gt',
  gte: 'gte',
  lt: 'lt',
  lte: 'lte',
  empty: 'is_empty',
  notEmpty: 'is_not_empty',
  exists: 'is_not_empty',
  notExists: 'is_empty',
};

const V1_OPS: Record<string, ConditionOp> = {
  equal: 'equals',
  notEqual: 'not_equals',
  contains: 'contains',
  notContains: 'not_contains',
  startsWith: 'starts_with',
  endsWith: 'ends_with',
  regex: 'matches',
  larger: 'gt',
  largerEqual: 'gte',
  smaller: 'lt',
  smallerEqual: 'lte',
  isEmpty: 'is_empty',
  isNotEmpty: 'is_not_empty',
};

const UNARY: ConditionOp[] = ['is_empty', 'is_not_empty'];

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const asObject = (v: unknown): Json => (isObject(v) ? v : {});
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asText = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '');
const cut = (text: string, max: number) => (text.length > max ? text.slice(0, max) : text);
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

export function isN8nWorkflow(input: unknown): boolean {
  if (!isObject(input) || 'format' in input) return false;
  if (!Array.isArray(input.nodes) || !isObject(input.connections)) return false;
  return input.nodes.every((n) => isObject(n) && typeof n.type === 'string');
}

function shortKind(type: string): string {
  return (type.split('.').pop() ?? type).toLowerCase();
}

function slug(name: string, taken: Set<string>, prefix = ''): string {
  let base = `${prefix}${name}`.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!/^[a-z]/.test(base)) base = `n_${base}`;
  base = base.slice(0, 34).replace(/_+$/g, '') || 'node';
  let id = base;
  for (let i = 2; taken.has(id) || !ID.test(id); i++) id = `${base}_${i}`;
  taken.add(id);
  return id;
}

function readNodes(input: Json): Raw[] {
  const names = new Set<string>();
  const nodes: Raw[] = [];
  for (const item of asArray(input.nodes)) {
    const raw = asObject(item);
    const type = asText(raw.type);
    const name = asText(raw.name).trim() || type;
    if (!type || names.has(name)) continue;
    names.add(name);
    const pos = asArray(raw.position);
    nodes.push({
      name,
      type,
      kind: shortKind(type),
      x: Number(pos[0]) || 0,
      y: Number(pos[1]) || 0,
      parameters: asObject(raw.parameters),
      raw,
      disabled: raw.disabled === true,
      role: 'bridge',
      id: '',
    });
  }
  return nodes;
}

function readLinks(input: Json, known: Set<string>): Link[] {
  const links: Link[] = [];
  for (const [from, channels] of Object.entries(asObject(input.connections))) {
    if (!known.has(from)) continue;
    for (const [channel, outputs] of Object.entries(asObject(channels))) {
      asArray(outputs).forEach((targets, output) => {
        for (const target of asArray(targets)) {
          const to = asText(asObject(target).node);
          if (known.has(to)) links.push({ from, output, to, channel });
        }
      });
    }
  }
  return links;
}

function cronFromInterval(rule: Json, warn: (text: string) => void): string {
  const minute = clamp(Number(rule.triggerAtMinute) || 0, 0, 59);
  const hour = clamp(Number(rule.triggerAtHour) || 0, 0, 23);
  const every = (value: unknown) => Math.max(1, Math.round(Number(value) || 1));
  const step = (n: number) => (n === 1 ? '*' : `*/${n}`);
  switch (asText(rule.field) || 'days') {
    case 'cronExpression': {
      const parts = asText(rule.expression).trim().split(/\s+/);
      return (parts.length === 6 ? parts.slice(1) : parts).join(' ');
    }
    case 'seconds':
      warn('The schedule ran more than one time each minute. Switchyard starts it one time each minute.');
      return '* * * * *';
    case 'minutes':
      return `${step(every(rule.minutesInterval))} * * * *`;
    case 'hours':
      return `${minute} ${step(every(rule.hoursInterval))} * * *`;
    case 'weeks': {
      const days = asArray(rule.triggerAtDay).map((d) => clamp(Number(d) || 0, 0, 6));
      return `${minute} ${hour} * * ${days.length ? [...new Set(days)].join(',') : '1'}`;
    }
    case 'months':
      return `${minute} ${hour} ${clamp(Number(rule.triggerAtDayOfMonth) || 1, 1, 31)} ${step(every(rule.monthsInterval))} *`;
    default:
      return `${minute} ${hour} ${step(every(rule.daysInterval))} * *`;
  }
}

function cronFromLegacy(item: Json): string | null {
  const minute = clamp(Number(item.minute) || 0, 0, 59);
  const hour = clamp(Number(item.hour) || 0, 0, 23);
  switch (asText(item.mode) || 'everyDay') {
    case 'everyMinute':
      return '* * * * *';
    case 'everyHour':
      return `${minute} * * * *`;
    case 'everyDay':
      return `${minute} ${hour} * * *`;
    case 'everyWeek':
      return `${minute} ${hour} * * ${clamp(Number(item.weekday) || 1, 0, 6)}`;
    case 'everyMonth':
      return `${minute} ${hour} ${clamp(Number(item.dayOfMonth) || 1, 1, 31)} * *`;
    case 'custom': {
      const parts = asText(item.cronExpression).trim().split(/\s+/);
      return (parts.length === 6 ? parts.slice(1) : parts).join(' ') || null;
    }
    default:
      return null;
  }
}

function scheduleCron(node: Raw, warn: (text: string) => void): string {
  const fallback = () => {
    warn(`"${node.name}": the import could not read the schedule. It uses each day at 09:00. Set the schedule in the node settings.`);
    return '0 9 * * *';
  };
  if (node.kind === 'scheduletrigger') {
    const intervals = asArray(asObject(node.parameters.rule).interval).map(asObject);
    if (intervals.length > 1) warn(`"${node.name}" had ${intervals.length} schedules. The import uses the first schedule.`);
    const cron = cronFromInterval(intervals[0] ?? {}, (text) => warn(`"${node.name}": ${text}`));
    return cron.split(' ').length === 5 ? cron : fallback();
  }
  if (node.kind === 'cron') {
    const items = asArray(asObject(node.parameters.triggerTimes).item).map(asObject);
    if (items.length > 1) warn(`"${node.name}" had ${items.length} schedules. The import uses the first schedule.`);
    const cron = items[0] ? cronFromLegacy(items[0]) : null;
    return cron && cron.split(' ').length === 5 ? cron : fallback();
  }
  const unit = asText(node.parameters.unit) || 'seconds';
  const value = Math.max(1, Math.round(Number(node.parameters.interval) || 1));
  if (unit === 'hours') return `0 ${value === 1 ? '*' : `*/${value}`} * * *`;
  if (unit === 'minutes') return `${value === 1 ? '*' : `*/${value}`} * * * *`;
  return fallback();
}

export function convertN8n(input: unknown): N8nImport {
  if (!isN8nWorkflow(input)) throw new N8nImportError('The file is not an n8n workflow. An n8n workflow has a "nodes" list and a "connections" object.');
  const file = input as Json;
  const nodes = readNodes(file);
  if (nodes.length === 0) throw new N8nImportError('The n8n workflow has no nodes.');
  if (nodes.length > MAX_NODES) throw new N8nImportError(`The n8n workflow has ${nodes.length} nodes. The import accepts a maximum of ${MAX_NODES} nodes.`);

  const byName = new Map(nodes.map((n) => [n.name, n]));
  const links = readLinks(file, new Set(byName.keys()));
  const warnings: string[] = [];
  const warn = (text: string) => {
    if (!warnings.includes(text)) warnings.push(text);
  };
  const converted: N8nConverted[] = [];
  const merged: N8nMerged[] = [];
  const unsupported: N8nUnsupported[] = [];

  const subChannel = new Map<string, Link>();
  for (const link of links) if (link.channel !== 'main' && !subChannel.has(link.from)) subChannel.set(link.from, link);

  const mainOut = (name: string) => links.filter((l) => l.from === name && l.channel === 'main');
  const mainIn = (name: string) => links.filter((l) => l.to === name && l.channel === 'main');

  for (const node of nodes) {
    const kind = node.kind;
    if (kind === 'stickynote') {
      node.role = 'note';
    } else if (subChannel.has(node.name)) {
      node.role = 'sub';
    } else if (node.disabled) {
      node.role = 'bridge';
      node.reason = 'The node was off in n8n. The connection goes around it.';
    } else if (MANUAL_TRIGGERS.has(kind) || WEBHOOK_TRIGGERS.has(kind) || SCHEDULE_TRIGGERS.has(kind) || kind.endsWith('trigger')) {
      node.role = 'extra_entry';
      node.to = SCHEDULE_TRIGGERS.has(kind) ? 'schedule' : 'trigger';
    } else if (kind === 'httprequest') {
      node.role = 'node';
      node.to = 'http';
    } else if (AGENT_KINDS.has(kind)) {
      node.role = 'node';
      node.to = 'agent';
    } else if (kind === 'textclassifier' && asArray(asObject(node.parameters.categories).categories).length > 0) {
      node.role = 'node';
      node.to = 'model_router';
    } else if (kind === 'if' || kind === 'switch' || kind === 'filter') {
      node.role = 'node';
      node.to = 'router';
    } else if (kind === 'respondtowebhook') {
      node.role = 'node';
      node.to = 'output';
    } else {
      node.role = 'bridge';
      node.reason = BRIDGE_REASONS[kind] ?? 'Use an HTTP request node or a custom tool in its place.';
    }
  }

  const entryRank = (n: Raw) => (n.to === 'schedule' ? 0 : WEBHOOK_TRIGGERS.has(n.kind) ? 1 : MANUAL_TRIGGERS.has(n.kind) ? 3 : 2);
  const entries = nodes.filter((n) => n.role === 'extra_entry').sort((a, b) => entryRank(a) - entryRank(b));
  const entry = entries[0];
  if (entry) entry.role = 'entry';
  const entryKind = entry?.kind ?? 'manualtrigger';
  const entryIsApp = Boolean(entry) && entry!.to === 'trigger' && !MANUAL_TRIGGERS.has(entryKind) && !WEBHOOK_TRIGGERS.has(entryKind);

  const taken = new Set<string>();
  const entryId = entry ? slug(entry.name, taken) : slug('start', taken);
  if (entry) entry.id = entryId;
  for (const node of nodes) if (node.role === 'node') node.id = slug(node.name, taken);

  const passesInput = (node: Raw) =>
    node.to === 'router' || node.to === 'model_router' || (node.role === 'bridge' && (node.kind === 'noop' || node.disabled));

  function refOf(name: string, seen = new Set<string>()): string | null {
    const node = byName.get(name);
    if (!node || seen.has(name)) return null;
    if (node.role === 'entry' || node.role === 'extra_entry') return '$input';
    if (passesInput(node)) return prevOf(node, new Set([...seen, name]));
    if (node.role === 'node') return `nodes.${node.id}.output`;
    return null;
  }

  function prevOf(node: Raw, seen = new Set<string>()): string | null {
    const refs = new Set(mainIn(node.name).map((l) => refOf(l.from, seen)));
    if (refs.size !== 1) return null;
    return [...refs][0] ?? null;
  }

  function pathOf(rest: string): string[] | null {
    const parts: string[] = [];
    let left = rest;
    while (left.length > 0) {
      const dot = /^\.([A-Za-z_$][A-Za-z0-9_$]*)/.exec(left);
      const bracket = /^\[\s*(?:"([^"]*)"|'([^']*)')\s*\]/.exec(left);
      const match = dot ?? bracket;
      if (!match) return null;
      const key = dot ? dot[1]! : (bracket![1] ?? bracket![2] ?? '');
      if (!KEY.test(key)) return null;
      parts.push(key);
      left = left.slice(match[0].length);
    }
    return parts;
  }

  function translateRef(inner: string, prev: string | null): string | null {
    const text = inner.trim();
    const vars = /^\$vars\.([A-Za-z_][A-Za-z0-9_]*)$/.exec(text);
    if (vars) return `$vars.${vars[1]}`;
    let base: string | null = null;
    let rest = '';
    const json = /^\$json(?![A-Za-z0-9_$])([\s\S]*)$/.exec(text) ?? /^\$input\.(?:item|first\(\))\.json(?![A-Za-z0-9_$])([\s\S]*)$/.exec(text);
    const named =
      /^\$\(\s*(?:"([^"]+)"|'([^']+)')\s*\)\.(?:item|first\(\)|last\(\))\.json(?![A-Za-z0-9_$])([\s\S]*)$/.exec(text) ??
      /^\$node\[\s*(?:"([^"]+)"|'([^']+)')\s*\]\.json(?![A-Za-z0-9_$])([\s\S]*)$/.exec(text);
    if (json) {
      base = prev;
      rest = json[1] ?? '';
    } else if (named) {
      base = refOf(named[1] ?? named[2] ?? '');
      rest = named[3] ?? '';
    }
    if (!base) return null;
    let parts = pathOf(rest);
    if (!parts) return null;
    if (base === '$input') {
      if (entryKind === 'chattrigger' || entryKind === 'manualchattrigger') {
        if (parts[0] === 'chatInput') parts = ['text', ...parts.slice(1)];
      } else if (WEBHOOK_TRIGGERS.has(entryKind)) {
        if (parts[0] === 'body') parts = parts.slice(1);
        else if (parts[0] === 'query' || parts[0] === 'headers' || parts[0] === 'params') return null;
      }
    }
    return [base, ...parts].join('.');
  }

  function translator(node: Raw) {
    const prev = prevOf(node);
    let lost = 0;
    const tr = (value: unknown): string => {
      if (isObject(value) || Array.isArray(value)) return JSON.stringify(value);
      const text = asText(value);
      if (!text.startsWith('=')) return text;
      return text.slice(1).replace(/\{\{([\s\S]*?)\}\}/g, (_all, inner: string) => {
        const ref = translateRef(inner, prev);
        if (ref) return `{{ ${ref} }}`;
        lost += 1;
        return `[n8n expression: ${inner.trim()}]`;
      });
    };
    const done = () => {
      if (lost > 0) {
        warn(
          `"${node.name}": ${lost === 1 ? 'one n8n expression has' : `${lost} n8n expressions have`} no equivalent. Find the text "[n8n expression" in the node settings and write a Switchyard template in its place.`,
        );
      }
    };
    return { tr, prev, done };
  }

  function retryPolicy(node: Raw): Json {
    const policy: Json = {};
    if (node.raw.retryOnFail === true) policy.retries = clamp(Math.round(Number(node.raw.maxTries) || 3) - 1, 0, 5);
    return policy;
  }

  function conditionsOf(source: Json, node: Raw, tr: (v: unknown) => string): { match: 'all' | 'any'; conditions: Condition[] } {
    const group = asObject(source.conditions);
    const out: Condition[] = [];
    let skipped = 0;
    let match: 'all' | 'any' = 'all';
    const add = (value: string, op: ConditionOp | undefined, compare: string, ignoreCase: boolean) => {
      if (!op) {
        skipped += 1;
        return;
      }
      const item: Condition = { value: cut(value, 2000), op };
      if (!UNARY.includes(op)) item.compare = cut(compare, 2000);
      if (ignoreCase) item.ignoreCase = true;
      out.push(item);
    };
    if (Array.isArray(group.conditions)) {
      match = group.combinator === 'or' ? 'any' : 'all';
      const ignoreCase = asObject(group.options).caseSensitive === false || asObject(source.options).ignoreCase === true;
      for (const item of group.conditions.map(asObject)) {
        const operation = asText(asObject(item.operator).operation);
        if (operation === 'true' || operation === 'false') add(tr(item.leftValue), 'equals', operation, false);
        else add(tr(item.leftValue), V2_OPS[operation], tr(item.rightValue), ignoreCase);
      }
    } else {
      match = source.combineOperation === 'any' ? 'any' : 'all';
      for (const [dataType, list] of Object.entries(group)) {
        const fallback = dataType === 'number' ? 'smaller' : 'equal';
        for (const item of asArray(list).map(asObject)) {
          add(tr(item.value1), dataType === 'dateTime' ? undefined : V1_OPS[asText(item.operation) || fallback], tr(item.value2), false);
        }
      }
    }
    if (skipped > 0) {
      warn(`"${node.name}": ${skipped === 1 ? 'one condition has' : `${skipped} conditions have`} no equivalent operator. Set the conditions again in the node settings.`);
    }
    if (out.length > 10) warn(`"${node.name}": a route can have 10 conditions. The import kept the first 10 conditions.`);
    return { match, conditions: out.slice(0, 10) };
  }

  const outputLabels = new Map<string, OutputLabel[]>();
  const built: Json[] = [];
  const position = new Map<string, { x: number; y: number }>();
  const laidOut = nodes.filter((n) => n.role !== 'sub');
  const minX = Math.min(...laidOut.map((n) => n.x), Infinity);
  const minY = Math.min(...laidOut.map((n) => n.y), Infinity);
  for (const node of laidOut) {
    position.set(node.name, { x: Math.round((node.y - minY) * 1.2), y: Math.round((node.x - minX) * 0.5) });
  }

  const routeName = (text: string, fallback: string, used: Set<string>) => {
    const base = cut(text.trim(), 50) || fallback;
    let name = base;
    for (let i = 2; used.has(name); i++) name = `${base} ${i}`;
    used.add(name);
    return name;
  };

  function buildRouter(node: Raw): Json {
    const { tr, done } = translator(node);
    const p = node.parameters;
    const used = new Set<string>();
    let config: Json;
    let labels: OutputLabel[];
    if (node.kind === 'if' || node.kind === 'filter') {
      const yes = node.kind === 'if' ? 'true' : 'kept';
      const no = node.kind === 'if' ? 'false' : 'discarded';
      const { match, conditions } = conditionsOf(p, node, tr);
      if (conditions.length === 0) warn(`"${node.name}": the import found no condition. Set the conditions of the route "${yes}" in the node settings.`);
      config = { value: '', routes: [{ route: yes, equals: yes, match, conditions }], defaultRoute: no };
      labels = node.kind === 'if' ? [{ route: yes }, { route: no }] : [{ route: yes }];
    } else if (asText(p.mode) === 'expression') {
      const count = Math.max(1, ...mainOut(node.name).map((l) => l.output + 1));
      const routes = Array.from({ length: count }, (_v, i) => ({ route: routeName(`output_${i}`, `output_${i}`, used), equals: String(i) }));
      config = { value: tr(p.output), routes, defaultRoute: routeName('no_match', 'no_match', used) };
      labels = routes.map((r) => ({ route: r.route }));
    } else if (Array.isArray(asObject(p.rules).values)) {
      const rules = asArray(asObject(p.rules).values).map(asObject);
      const routes = rules.map((rule, i) => {
        const { match, conditions } = conditionsOf(rule, node, tr);
        const key = rule.renameOutput === true ? tr(rule.outputKey) : '';
        return { route: routeName(key, `output_${i}`, used), equals: '', match, conditions };
      });
      labels = routes.map((r) => ({ route: r.route }));
      const options = asObject(p.options);
      const fallbackOutput = options.fallbackOutput;
      let defaultRoute: string;
      if (fallbackOutput === 'extra') {
        defaultRoute = routeName(tr(options.renameFallbackOutput), 'fallback', used);
        labels.push({ route: defaultRoute });
      } else if (typeof fallbackOutput === 'number' && routes[fallbackOutput]) {
        defaultRoute = routes[fallbackOutput]!.route;
      } else {
        defaultRoute = routeName('no_match', 'no_match', used);
      }
      config = { value: '', routes, defaultRoute };
    } else {
      const rules = asArray(asObject(p.rules).rules).map(asObject);
      const byOutput = new Map<number, Condition[]>();
      const fallback = asText(p.dataType) === 'number' ? 'smaller' : 'equal';
      rules.forEach((rule, i) => {
        const output = typeof rule.output === 'number' ? rule.output : i;
        const op = V1_OPS[asText(rule.operation) || fallback];
        if (!op) return warn(`"${node.name}": one rule has no equivalent operator. Set the conditions again in the node settings.`);
        const item: Condition = { value: cut(tr(p.value1), 2000), op };
        if (!UNARY.includes(op)) item.compare = cut(tr(rule.value2), 2000);
        byOutput.set(output, [...(byOutput.get(output) ?? []), item]);
      });
      const count = Math.max(1, ...[...byOutput.keys()].map((k) => k + 1), ...mainOut(node.name).map((l) => l.output + 1));
      const names = Array.from({ length: count }, (_v, i) => routeName(`output_${i}`, `output_${i}`, used));
      const routes = [...byOutput.entries()].map(([output, conditions]) => ({ route: names[output]!, equals: '', match: 'any', conditions: conditions.slice(0, 10) }));
      const fallbackOutput = typeof p.fallbackOutput === 'number' ? names[p.fallbackOutput] : undefined;
      config = {
        value: '',
        routes: routes.length > 0 ? routes : [{ route: names[0]!, equals: '' }],
        defaultRoute: fallbackOutput ?? routeName('no_match', 'no_match', used),
      };
      labels = names.map((route) => ({ route }));
      if (routes.length === 0) warn(`"${node.name}": the import found no rule. Set the routes in the node settings.`);
    }
    outputLabels.set(node.name, labels);
    done();
    return { type: 'router', config };
  }

  function modelHint(node: Raw): string {
    const p = node.parameters;
    const own = asText(asObject(p.modelId).value) || asText(p.modelId) || asText(asObject(p.model).value) || asText(p.model);
    const subs = links.filter((l) => l.to === node.name && l.channel === 'ai_languageModel').map((l) => byName.get(l.from)!);
    const sub = subs[0];
    const subModel = sub ? asText(asObject(sub.parameters.model).value) || asText(sub.parameters.model) || asText(sub.parameters.modelName) : '';
    const model = own || subModel;
    return model ? ` n8n used the model "${model}".` : '';
  }

  function buildAgent(node: Raw): Json {
    const { tr, prev, done } = translator(node);
    const p = node.parameters;
    const options = asObject(p.options);
    const input = prev === '$input' || prev === null ? '{{ $input.text }}' : `{{ ${prev} }}`;
    let prompt = '';
    let instructions = tr(options.systemMessage) || tr(options.systemPromptTemplate);
    const messages = [...asArray(asObject(p.messages).values), ...asArray(asObject(p.messages).messageValues)].map(asObject);
    for (const message of messages) {
      const text = tr(message.content ?? message.message);
      const role = asText(message.role) || asText(message.type);
      if (/system/i.test(role)) instructions = instructions ? `${instructions}\n${text}` : text;
      else if (node.kind !== 'chainllm' || /user|human/i.test(role)) prompt = prompt ? `${prompt}\n${text}` : text;
    }
    const text = tr(p.text) || tr(p.inputText);
    if (text && asText(p.promptType) !== 'auto') prompt = prompt ? `${text}\n${prompt}` : text;
    if (node.kind === 'chainsummarization' && !instructions) instructions = 'Write a short summary of the input.';
    if (node.kind === 'sentimentanalysis' && !instructions) instructions = 'Give the sentiment of the input: positive, neutral or negative.';
    if (node.kind === 'informationextractor' && !instructions) instructions = 'Extract the requested information from the input. Reply with JSON only.';
    warn(`"${node.name}": select a model in the node settings.${modelHint(node)}`);
    done();
    return { type: 'agent', config: { ...retryPolicy(node), instructions, prompt: prompt || input } };
  }

  function buildModelRouter(node: Raw): Json {
    const { tr, prev, done } = translator(node);
    const p = node.parameters;
    const options = asObject(p.options);
    const used = new Set<string>();
    const routes = asArray(asObject(p.categories).categories)
      .map(asObject)
      .slice(0, 19)
      .map((c, i) => ({ route: routeName(tr(c.category), `category_${i}`, used), description: cut(tr(c.description), 500) }));
    const labels: OutputLabel[] = routes.map((r) => ({ route: r.route }));
    const defaultRoute = routeName('other', 'other', used);
    if (asText(options.fallback) === 'other') labels.push({ route: defaultRoute });
    outputLabels.set(node.name, labels);
    warn(`"${node.name}": select a model in the node settings.${modelHint(node)}`);
    done();
    return {
      type: 'model_router',
      config: {
        ...retryPolicy(node),
        instructions: cut(tr(options.systemPromptTemplate), 10_000),
        input: cut(tr(p.inputText) || (prev && prev !== '$input' ? `{{ ${prev} }}` : '{{ $input.text }}'), 20_000),
        routes,
        defaultRoute,
      },
    };
  }

  function buildHttp(node: Raw): Json {
    const { tr, done } = translator(node);
    const p = node.parameters;
    const pairs = (group: unknown) =>
      asArray(asObject(group).parameters)
        .map(asObject)
        .map((item) => [tr(item.name).trim(), tr(item.value)] as const)
        .filter(([name]) => name.length > 0);
    let method = (asText(p.method) || asText(p.requestMethod) || 'GET').toUpperCase();
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      warn(`"${node.name}": Switchyard has no ${method} method. The import uses GET.`);
      method = 'GET';
    }
    let url = tr(p.url).trim();
    const query = p.sendQuery === true ? pairs(p.queryParameters) : [];
    if (query.length > 0) url += `${url.includes('?') ? '&' : '?'}${query.map(([k, v]) => `${k}=${v}`).join('&')}`;
    if (!url) {
      warn(`"${node.name}": the import found no URL. Set the URL in the node settings.`);
      url = 'https://';
    }
    const headers = p.sendHeaders === true ? Object.fromEntries(pairs(p.headerParameters)) : {};
    let body = '';
    if (p.sendBody === true) {
      if (asText(p.specifyBody) === 'json' || p.jsonBody !== undefined) body = tr(p.jsonBody);
      else if (asText(p.contentType) === 'raw') body = tr(p.body);
      else body = JSON.stringify(Object.fromEntries(pairs(p.bodyParameters)));
      const contentType = asText(p.contentType);
      if (contentType && contentType !== 'json' && contentType !== 'raw') {
        warn(`"${node.name}": the body type "${contentType}" has no equivalent. The import wrote the body as JSON.`);
      }
    }
    const authentication = asText(p.authentication);
    if ((authentication && authentication !== 'none') || isObject(node.raw.credentials)) {
      warn(`"${node.name}": the node used an n8n credential. Make a connection on the Connectors page and select it in the node settings.`);
    }
    const config: Json = { ...retryPolicy(node), method, url: cut(url, 2000), headers, body: cut(body, 100_000) };
    const timeout = Number(asObject(p.options).timeout);
    if (Number.isFinite(timeout) && timeout > 0) config.timeoutMs = clamp(Math.round(timeout), 100, 120_000);
    done();
    return { type: 'http', config };
  }

  function buildOutput(node: Raw): Json {
    const { tr, prev, done } = translator(node);
    const body = tr(node.parameters.responseBody);
    done();
    return { type: 'output', config: { template: body || `{{ ${prev ?? '$state'} }}` } };
  }

  function buildEntry(node: Raw): Json {
    if (node.to === 'schedule') {
      const zone = asText(asObject(file.settings).timezone);
      return { type: 'schedule', config: { cron: cut(scheduleCron(node, warn), 200), timezone: zone && zone !== 'DEFAULT' ? cut(zone, 64) : 'UTC', input: { text: '' } } };
    }
    if (entryIsApp) {
      warn(`"${node.name}": the trigger "${node.type}" has no equivalent. The import uses a webhook trigger. Send the event to the webhook of the workflow.`);
    }
    return { type: 'trigger', config: { kind: MANUAL_TRIGGERS.has(node.kind) ? 'manual' : 'webhook' } };
  }

  const base = (node: Raw) => ({ id: node.id, name: cut(node.name, 80), position: position.get(node.name) ?? { x: 0, y: 0 } });

  if (entry) {
    built.push({ ...base(entry), ...buildEntry(entry) });
    converted.push({ name: entry.name, from: entry.type, to: entry.to! });
  } else {
    built.push({ id: entryId, name: 'Start', position: { x: 0, y: -120 }, type: 'trigger', config: { kind: 'manual' } });
    warn('The n8n workflow had no trigger. The import added a manual start node.');
  }

  for (const node of nodes) {
    if (node.role !== 'node') continue;
    const body =
      node.to === 'http' ? buildHttp(node) : node.to === 'agent' ? buildAgent(node) : node.to === 'model_router' ? buildModelRouter(node) : node.to === 'router' ? buildRouter(node) : buildOutput(node);
    built.push({ ...base(node), ...body });
    converted.push({ name: node.name, from: node.type, to: node.to! });
    if (node.to && canFail(node.to) && node.raw.onError === 'continueErrorOutput') {
      const labels = outputLabels.get(node.name) ?? [{}];
      outputLabels.set(node.name, [...labels, { when: 'error' }]);
    } else if (node.raw.onError === 'continueRegularOutput' || node.raw.continueOnFail === true) {
      warn(`"${node.name}": the node continued after an error in n8n. In Switchyard, connect the "on error" output of the node.`);
    }
  }

  for (const node of entries.slice(1)) {
    unsupported.push({ name: node.name, from: node.type, reason: 'A workflow has one start node. The nodes after this trigger now start from the start node.' });
  }
  for (const node of nodes) {
    if (node.role === 'bridge') unsupported.push({ name: node.name, from: node.type, reason: node.reason! });
    if (node.role !== 'sub') continue;
    const link = subChannel.get(node.name)!;
    if (link.channel === 'ai_languageModel') merged.push({ name: node.name, from: node.type, into: link.to });
    else unsupported.push({ name: node.name, from: node.type, reason: SUB_REASONS[link.channel] ?? 'Switchyard agents do not use this type of node.' });
  }

  function targets(name: string, seen: Set<string>): string[] {
    const node = byName.get(name)!;
    if (node.role === 'node') return [node.id];
    if (node.role !== 'bridge' || seen.has(name)) return [];
    seen.add(name);
    return mainOut(name).flatMap((l) => targets(l.to, seen));
  }

  type Edge = { source: string; target: string; route?: string; when?: 'error' };
  const edges: Edge[] = [];
  const addEdge = (edge: Edge) => {
    if (edge.source === edge.target) return;
    if (edges.some((e) => e.source === edge.source && e.target === edge.target && e.route === edge.route && e.when === edge.when)) return;
    edges.push(edge);
  };

  for (const node of nodes) {
    if (node.role !== 'node' && node.role !== 'entry' && node.role !== 'extra_entry') continue;
    const labels = node.role === 'node' ? (outputLabels.get(node.name) ?? [{}]) : [{}];
    let ignored = false;
    for (const link of mainOut(node.name)) {
      const label = labels[link.output];
      if (!label) {
        ignored = true;
        continue;
      }
      for (const target of targets(link.to, new Set())) addEdge({ source: node.role === 'node' ? node.id : entryId, target, ...label });
    }
    if (ignored) warn(`"${node.name}": an output of the n8n node has no equivalent. The import removed its connections.`);
  }

  const state = new Map<string, 'open' | 'done'>();
  const dropped: Edge[] = [];
  const visit = (id: string) => {
    state.set(id, 'open');
    for (const edge of edges.filter((e) => e.source === id)) {
      if (dropped.includes(edge)) continue;
      const seen = state.get(edge.target);
      if (seen === 'open') dropped.push(edge);
      else if (!seen) visit(edge.target);
    }
    state.set(id, 'done');
  };
  visit(entryId);
  for (const item of built) if (!state.has(asText(item.id))) visit(asText(item.id));
  const nameOf = new Map(built.map((b) => [asText(b.id), asText(b.name)]));
  for (const edge of dropped) {
    warn(`The connection from "${nameOf.get(edge.source)}" to "${nameOf.get(edge.target)}" made a loop. The import removed it. Use a for-each node or a loop node to repeat steps.`);
  }
  const kept = edges.filter((e) => !dropped.includes(e));

  const hasInput = new Set(kept.map((e) => e.target));
  for (const item of built) {
    const id = asText(item.id);
    if (id !== entryId && !hasInput.has(id)) {
      if (entry) warn(`"${asText(item.name)}" has no connection from the start node. Connect it or delete it, because a node without an input runs at the start.`);
      else kept.push({ source: entryId, target: id });
    }
  }

  const noteIds = new Set(taken);
  const notes: Json[] = [];
  for (const node of nodes) {
    const at = position.get(node.name) ?? { x: 0, y: 0 };
    if (node.role === 'note') {
      notes.push({ id: slug(node.name, noteIds, 'note_'), name: 'Note', position: at, type: 'note', config: { text: cut(asText(node.parameters.content), 2000) } });
    } else if (node.role === 'bridge' || node.role === 'extra_entry') {
      const reason = node.role === 'bridge' ? node.reason! : 'A workflow has one start node.';
      notes.push({
        id: slug(node.name, noteIds, 'note_'),
        name: cut(node.name, 80),
        position: { x: at.x + 230, y: at.y },
        type: 'note',
        config: { text: `The n8n node "${node.name}" (${node.type}) has no equivalent. ${reason}` },
      });
    }
  }

  const checks = [...unsupported.filter((u) => byName.get(u.name)?.role === 'sub').map((u) => `"${u.name}" (${u.from}): ${u.reason}`), ...warnings];
  if (checks.length > 0) {
    const shown = checks.slice(0, 8).map((line) => `- ${line}`);
    if (checks.length > shown.length) shown.push(`- ${checks.length - shown.length} more items. Import the file again to see the full list.`);
    notes.push({
      id: slug('import_report', noteIds, 'note_'),
      name: 'Import report',
      position: { x: -260, y: 0 },
      type: 'note',
      config: { text: `This workflow came from n8n. Do these checks:\n${shown.join('\n')}` },
    });
  }

  const draft = {
    nodes: [...built, ...notes],
    edges: kept.map((e, i) => ({ id: `e${i + 1}`, ...e })),
    state: {},
  };
  const parsed = workflowGraph.safeParse(draft);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const index = issue?.path[0] === 'nodes' && typeof issue.path[1] === 'number' ? issue.path[1] : -1;
    const where = index >= 0 ? ` in the node "${asText(draft.nodes[index]?.name)}"` : '';
    throw new N8nImportError(`The import could not convert the n8n workflow${where}: ${issue?.message ?? 'unknown problem'}`);
  }
  try {
    validateGraph(parsed.data);
  } catch (err) {
    if (err instanceof GraphError) throw new N8nImportError(`The import could not convert the n8n workflow: ${err.message}`);
    throw err;
  }

  return {
    name: cut(asText(file.name).trim() || 'Workflow from n8n', 80),
    graph: parsed.data,
    total: nodes.filter((n) => n.role !== 'note').length,
    converted,
    merged,
    unsupported,
    warnings,
  };
}
