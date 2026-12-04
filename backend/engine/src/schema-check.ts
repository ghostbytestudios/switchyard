type Json = unknown;

function typeOf(value: Json): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

function same(a: Json, b: Json): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => k in b && same((a as Record<string, Json>)[k], (b as Record<string, Json>)[k]));
  }
  return false;
}

function isRecord(value: Json): value is Record<string, Json> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function check(value: Json, schema: Json, path: string): string | undefined {
  if (!isRecord(schema)) return undefined;
  const actual = typeOf(value);
  const wanted = typeof schema.type === 'string' ? [schema.type] : Array.isArray(schema.type) ? schema.type : undefined;
  if (wanted && !wanted.some((t) => t === actual || (t === 'number' && actual === 'integer'))) {
    return `${path}: expected type ${wanted.join(' or ')}`;
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((option) => same(option, value))) {
    return `${path}: the value is not in the enum`;
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) return `${path}: the value is less than the minimum`;
    if (typeof schema.maximum === 'number' && value > schema.maximum) return `${path}: the value is greater than the maximum`;
  }
  if (isRecord(value)) {
    const properties = isRecord(schema.properties) ? schema.properties : {};
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key === 'string' && !(key in value)) return `${path}: the property "${key}" is missing`;
      }
    }
    for (const key of Object.keys(value)) {
      if (key in properties) {
        const error = check(value[key], properties[key], `${path}.${key}`);
        if (error) return error;
      } else if (schema.additionalProperties === false) {
        return `${path}: the property "${key}" is not permitted`;
      }
    }
  }
  if (Array.isArray(value) && schema.items !== undefined) {
    for (const [i, item] of value.entries()) {
      const error = check(item, schema.items, `${path}[${i}]`);
      if (error) return error;
    }
  }
  return undefined;
}

export function checkSchema(value: Json, schema: Json): string | undefined {
  return check(value, schema, '$');
}

export function stripCodeFence(text: string): string {
  let body = text.trim();
  if (!body.startsWith('```')) return body;
  const firstBreak = body.indexOf('\n');
  body = firstBreak === -1 ? '' : body.slice(firstBreak + 1);
  if (body.endsWith('```')) body = body.slice(0, -3);
  return body.trim();
}

export function schemaInstruction(schema: Json): string {
  return `Reply with one JSON value only. Do not add other text. The JSON value must match this JSON Schema:\n${JSON.stringify(schema)}`;
}
