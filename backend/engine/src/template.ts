/**
 * Resolves {{ ... }} references in node config strings.
 *
 * - A string that is exactly one reference returns the raw value, so
 *   "{{ nodes.crm.output }}" can pass an object to a tool.
 * - Anything else interpolates, turning objects into JSON.
 * - Unknown paths resolve to undefined / empty string, never throw: a skipped
 *   branch simply has no output.
 */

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

/** Every node id a template refers to through nodes.<id>; used for validation. */
export function referencedNodes(template: string): string[] {
  const ids: string[] = [];
  for (const match of template.matchAll(REF)) {
    const [head, id] = (match[1] ?? '').split('.');
    if (head === 'nodes' && id) ids.push(id);
  }
  return ids;
}
