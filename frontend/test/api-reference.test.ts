import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { openApiDocument } from '@switchyard/api';
import type { RunEventBody } from '@switchyard/shared';
import { publicOrigin, referenceModel, typeName } from '../src/lib/api-reference';

type Json = Record<string, unknown>;

const document = openApiDocument('https://switchyard.example.com/') as {
  servers: { url: string }[];
  paths: Record<string, Record<string, Json>>;
  components: { schemas: Record<string, Json> };
};

const routesDir = fileURLToPath(new URL('../src/app/api/v1', import.meta.url));

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return routeFiles(path);
    return name === 'route.ts' ? [path] : [];
  });
}

const shape = (path: string) => path.replace(/\{[^}]+\}|\[[^\]]+\]/g, '{}');

function refs(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(refs);
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, item]) => (key === '$ref' && typeof item === 'string' ? [item] : refs(item)));
}

describe('the OpenAPI document', () => {
  it('has each route of /api/v1 with the same methods, and no other path', () => {
    const fromRoutes = routeFiles(routesDir)
      .map((file) => ({ path: `/${relative(routesDir, file).replace(/\\/g, '/').replace(/\/?route\.ts$/, '')}`, source: readFileSync(file, 'utf8') }))
      .filter((route) => route.path !== '/openapi.json')
      .flatMap((route) => [...route.source.matchAll(/export (?:const|function|async function) (GET|POST|PUT|PATCH|DELETE)\b/g)].map((match) => `${match[1]} ${shape(route.path)}`))
      .sort();
    const fromDocument = Object.entries(document.paths)
      .flatMap(([path, item]) => Object.keys(item).map((method) => `${method.toUpperCase()} ${shape(path)}`))
      .sort();
    expect(fromRoutes.length).toBeGreaterThan(0);
    expect(fromDocument).toEqual(fromRoutes);
  });

  it('has a schema for each reference and puts /api/v1 in the server URL', () => {
    const names = Object.keys(document.components.schemas);
    for (const ref of refs(document)) expect(names).toContain(ref.replace('#/components/schemas/', ''));
    expect(document.servers[0]!.url).toBe('https://switchyard.example.com/api/v1');
  });

  it('lists each event type of the engine', () => {
    const types: Record<RunEventBody['type'], true> = {
      'run.started': true,
      'node.started': true,
      'node.token': true,
      'node.tool_call': true,
      'node.tool_result': true,
      'node.retrying': true,
      'node.fallback': true,
      'node.completed': true,
      'node.failed': true,
      'node.skipped': true,
      'node.waiting': true,
      'node.log': true,
      'loop.revise': true,
      'loop.iteration': true,
      'subworkflow.node': true,
      'state.updated': true,
      'run.completed': true,
    };
    const listed = ((document.components.schemas.RunEvent!.properties as Json).type as { enum: string[] }).enum;
    expect([...listed].sort()).toEqual(Object.keys(types).sort());
  });

  it('gives an example for each JSON response and each request body', () => {
    for (const [path, item] of Object.entries(document.paths)) {
      for (const [method, operation] of Object.entries(item)) {
        const label = `${method} ${path}`;
        expect(operation.operationId, label).toBeTruthy();
        const body = operation.requestBody as { content: Record<string, Json> } | undefined;
        if (body) expect(body.content['application/json']!.example, label).toBeDefined();
        for (const [status, response] of Object.entries(operation.responses as Record<string, { content: Record<string, Json> }>)) {
          expect(response.content['application/json']!.example, `${label} ${status}`).toBeDefined();
        }
      }
    }
  });
});

describe('the API reference page', () => {
  const reference = referenceModel(document as unknown as Json);

  it('groups the operations and gives a curl example with the key header', () => {
    expect(reference.groups.map((group) => group.tag)).toEqual(['Workflows', 'Runs', 'Approvals', 'Webhooks']);
    const start = reference.groups.flatMap((group) => group.operations).find((operation) => operation.id === 'startRun')!;
    expect(start.method).toBe('POST');
    expect(start.curl).toBe(
      [
        'curl -X POST "https://switchyard.example.com/api/v1/workflows/7c1f9f1e-2a55-4f0b-8f0a-1d2c3b4a5e6f/runs" \\',
        '  -H "Authorization: Bearer $SWITCHYARD_API_KEY" \\',
        '  -H "Content-Type: application/json" \\',
        `  -d '{"input":{"text":"Login is broken"},"wait":20}'`,
      ].join('\n'),
    );
    const read = reference.groups.flatMap((group) => group.operations).find((operation) => operation.id === 'getRun')!;
    expect(read.curl.startsWith('curl "https://switchyard.example.com/api/v1/runs/')).toBe(true);
    expect(read.parameters).toEqual([
      expect.objectContaining({ name: 'runId', in: 'path', required: true, type: 'string (uuid)' }),
      expect.objectContaining({ name: 'wait', in: 'query', required: false, type: 'number' }),
    ]);
    expect(start.responses.map((response) => response.status)).toEqual(['200', '202', '400', '401', '404', '413']);
  });

  it('gives the webhook example the signature header and no API key', () => {
    const hook = reference.groups.flatMap((group) => group.operations).find((operation) => operation.id === 'receiveWebhook')!;
    expect(hook.curl).toContain('-H "X-Hub-Signature-256: sha256=');
    expect(hook.curl).not.toContain('Authorization');
    expect(hook.curl).toContain('/api/v1/hooks/3f2b8c1d-9e4a-4b6f-a1c2-5d7e9f0a1b2c"');
  });

  it('lists the fields of the objects', () => {
    const run = reference.schemas.find((schema) => schema.name === 'Run')!;
    expect(run.fields.find((field) => field.name === 'status')).toMatchObject({ type: 'RunStatus', required: true });
    expect(run.fields.find((field) => field.name === 'approvals')).toMatchObject({ type: 'Approval[]' });
    expect(typeName({ type: ['string', 'null'] })).toBe('string or null');
    expect(typeName({ oneOf: [{ type: 'string' }, { type: 'object' }] })).toBe('string or object');
  });

  it('uses the address that the visitor sees', () => {
    expect(publicOrigin(new Headers({ host: 'localhost:3000' }), 'http://internal:3000')).toBe('http://localhost:3000');
    expect(publicOrigin(new Headers({ host: 'internal', 'x-forwarded-host': 'app.example.com', 'x-forwarded-proto': 'https, http' }), 'http://internal:3000')).toBe('https://app.example.com');
    expect(publicOrigin(new Headers(), 'http://fallback:3000')).toBe('http://fallback:3000');
  });
});
