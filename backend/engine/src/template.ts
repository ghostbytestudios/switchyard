export type TemplateScope = {
  $input: unknown;
  $state: Record<string, unknown>;
  $vars: Record<string, unknown>;
  nodes: Record<string, { output?: unknown }>;
  output?: unknown;
};

const REF = /\{\{\s*([$\w][\w.$-]*)\s*\}\}/g;
const WHOLE = /^\s*\{\{\s*([$\w][\w.$-]*)\s*\}\}\s*$/;

export function lookup(scope: TemplateScope, path: string): unknown {
  let current: unknown = scope;
  for (const key of path.split('.')) {
    if (current === null || current === undefined || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function stringify(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

export function resolveTemplate(template: string, scope: TemplateScope): unknown {
  const whole = WHOLE.exec(template);
  if (whole?.[1]) return lookup(scope, whole[1]);
  return template.replace(REF, (_, path: string) => stringify(lookup(scope, path)));
}

export function resolveString(template: string, scope: TemplateScope): string {
  return stringify(resolveTemplate(template, scope));
}

function resolveDeep(value: unknown, scope: TemplateScope): unknown {
  if (typeof value === 'string') return resolveTemplate(value, scope) ?? null;
  if (Array.isArray(value)) return value.map((v) => resolveDeep(v, scope));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveDeep(v, scope)]));
  }
  return value;
}

export function resolveBody(template: string, scope: TemplateScope): unknown {
  if (!template.trim()) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(template);
  } catch {
    return resolveTemplate(template, scope) ?? undefined;
  }
  return resolveDeep(parsed, scope);
}

export function referencedNodes(template: string): string[] {
  const ids: string[] = [];
  for (const match of template.matchAll(REF)) {
    const [head, id] = (match[1] ?? '').split('.');
    if (head === 'nodes' && id) ids.push(id);
  }
  return ids;
}
