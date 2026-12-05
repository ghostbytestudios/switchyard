type Json = Record<string, unknown>;

export type ReferenceParameter = { name: string; in: string; required: boolean; type: string; description: string };

export type ReferenceResponse = { status: string; description: string; example?: string };

export type ReferenceOperation = {
  id: string;
  method: string;
  path: string;
  summary: string;
  description: string[];
  parameters: ReferenceParameter[];
  body?: { required: boolean; example: string };
  responses: ReferenceResponse[];
  curl: string;
};

export type ReferenceGroup = { tag: string; description: string; operations: ReferenceOperation[] };

export type ReferenceField = { name: string; type: string; required: boolean; description: string };

export type ReferenceSchema = { name: string; fields: ReferenceField[] };

export type Reference = {
  title: string;
  version: string;
  server: string;
  intro: string[];
  groups: ReferenceGroup[];
  schemas: ReferenceSchema[];
};

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

const paragraphs = (text: unknown) => (typeof text === 'string' ? text.split('\n\n').filter(Boolean) : []);

const pretty = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value, null, 2));

export function publicOrigin(headers: Headers, fallback: string): string {
  const host = headers.get('x-forwarded-host') ?? headers.get('host');
  if (!host) return fallback;
  const proto = headers.get('x-forwarded-proto')?.split(',')[0]?.trim() ?? new URL(fallback).protocol.replace(':', '');
  return `${proto}://${host}`;
}

export function typeName(schema: unknown): string {
  if (!schema || typeof schema !== 'object') return 'any';
  const s = schema as Json;
  if (typeof s.$ref === 'string') return s.$ref.split('/').at(-1) ?? 'object';
  if (Array.isArray(s.oneOf)) return s.oneOf.map(typeName).join(' or ');
  if (Array.isArray(s.enum)) return s.enum.map((item) => JSON.stringify(item)).join(' | ');
  if (s.type === 'array') return `${typeName(s.items)}[]`;
  if (Array.isArray(s.type)) return s.type.join(' or ');
  if (typeof s.type === 'string') return typeof s.format === 'string' ? `${s.type} (${s.format})` : s.type;
  return 'any';
}

function firstExample(content: unknown): unknown {
  if (!content || typeof content !== 'object') return undefined;
  const json = (content as Json)['application/json'] as Json | undefined;
  return json?.example;
}

function curlFor(server: string, method: string, path: string, parameters: Json[], body: unknown, withKey: boolean): string {
  let url = path;
  for (const parameter of parameters) {
    if (parameter.in === 'path' && parameter.example !== undefined) url = url.replace(`{${String(parameter.name)}}`, String(parameter.example));
  }
  const lines = [`curl${method === 'GET' ? '' : ` -X ${method}`} "${server}${url}"`];
  if (withKey) lines.push('  -H "Authorization: Bearer $SWITCHYARD_API_KEY"');
  for (const parameter of parameters) {
    if (parameter.in === 'header' && parameter.example !== undefined) lines.push(`  -H "${String(parameter.name)}: ${String(parameter.example)}"`);
  }
  if (body !== undefined) {
    lines.push('  -H "Content-Type: application/json"');
    lines.push(`  -d '${JSON.stringify(body)}'`);
  }
  return lines.join(' \\\n');
}

export function referenceModel(document: Json): Reference {
  const info = (document.info ?? {}) as Json;
  const server = String(((document.servers as Json[] | undefined)?.[0]?.url as string | undefined) ?? '');
  const tags = (document.tags as Json[] | undefined) ?? [];
  const groups: ReferenceGroup[] = tags.map((tag) => ({ tag: String(tag.name), description: String(tag.description ?? ''), operations: [] }));

  for (const [path, item] of Object.entries((document.paths ?? {}) as Record<string, Json>)) {
    for (const method of METHODS) {
      const operation = item[method] as Json | undefined;
      if (!operation) continue;
      const parameters = (operation.parameters as Json[] | undefined) ?? [];
      const requestBody = operation.requestBody as Json | undefined;
      const bodyExample = firstExample(requestBody?.content);
      const responses = Object.entries((operation.responses ?? {}) as Record<string, Json>).map(([status, response]) => {
        const example = firstExample(response.content);
        return { status, description: String(response.description ?? ''), example: example === undefined ? undefined : pretty(example) };
      });
      const entry: ReferenceOperation = {
        id: String(operation.operationId ?? `${method}-${path}`),
        method: method.toUpperCase(),
        path,
        summary: String(operation.summary ?? ''),
        description: paragraphs(operation.description),
        parameters: parameters.map((parameter) => ({
          name: String(parameter.name),
          in: String(parameter.in),
          required: parameter.required === true,
          type: typeName(parameter.schema),
          description: String(parameter.description ?? ''),
        })),
        body: requestBody ? { required: requestBody.required === true, example: pretty(bodyExample ?? {}) } : undefined,
        responses,
        curl: curlFor(
          server,
          method.toUpperCase(),
          path,
          parameters,
          requestBody ? bodyExample : undefined,
          !(Array.isArray(operation.security) && operation.security.length === 0),
        ),
      };
      const tag = String((operation.tags as string[] | undefined)?.[0] ?? 'Other');
      let group = groups.find((candidate) => candidate.tag === tag);
      if (!group) {
        group = { tag, description: '', operations: [] };
        groups.push(group);
      }
      group.operations.push(entry);
    }
  }

  const schemas = Object.entries((((document.components ?? {}) as Json).schemas ?? {}) as Record<string, Json>)
    .filter(([, schema]) => schema.type === 'object' && schema.properties)
    .map(([name, schema]) => {
      const required = (schema.required as string[] | undefined) ?? [];
      return {
        name,
        fields: Object.entries(schema.properties as Record<string, Json>).map(([field, value]) => ({
          name: field,
          type: typeName(value),
          required: required.includes(field),
          description: String(value.description ?? ''),
        })),
      };
    });

  return {
    title: String(info.title ?? 'API'),
    version: String(info.version ?? ''),
    server,
    intro: paragraphs(info.description),
    groups: groups.filter((group) => group.operations.length > 0),
    schemas,
  };
}
