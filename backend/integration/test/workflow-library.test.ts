import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, isNull } from 'drizzle-orm';
import {
  cancelRun,
  createBlank,
  createFromTemplate,
  ctxFor,
  deleteWorkflow,
  duplicateWorkflow,
  exportWorkflow,
  getVersion,
  getWorkflow,
  importWorkflow,
  listVersions,
  listWorkflows,
  provisionUser,
  renameWorkflow,
  saveVersion,
  sessionFor,
  startRun,
  type Ctx,
} from '@switchyard/api';
import { createDb, schema, withTenant } from '@switchyard/db';

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('the workflow list against Postgres', () => {
  const { db, pool } = createDb(url);
  let own: Ctx;
  let other: Ctx;
  let demo: Ctx;
  let approver: Ctx;

  beforeAll(async () => {
    const stamp = Date.now();
    await provisionUser(db, { email: `library-${stamp}@example.com`, name: 'Library Person' });
    await provisionUser(db, { email: `library-other-${stamp}@example.com`, name: 'Other Person' });
    own = ctxFor(db, await sessionFor(db, `library-${stamp}@example.com`));
    other = ctxFor(db, await sessionFor(db, `library-other-${stamp}@example.com`));
    demo = ctxFor(db, await sessionFor(db, 'demo@switchyard.dev', 'acme'));
    approver = ctxFor(db, await sessionFor(db, 'approver@switchyard.dev', 'acme'));
  });

  afterAll(async () => {
    await pool.end();
  });

  it('creates a blank workflow with one start node', async () => {
    const wf = await createBlank(own, { name: '  From scratch  ', description: 'Mine' });
    expect(wf.name).toBe('From scratch');
    const { version } = await getWorkflow(own, wf.id);
    expect(version.version).toBe(1);
    expect(version.graph.nodes.map((n) => n.type)).toEqual(['trigger']);
    expect(version.graph.edges).toEqual([]);
  });

  it('refuses a blank workflow without a name, with a long name, or from an approver', async () => {
    await expect(createBlank(own, { name: '   ' })).rejects.toMatchObject({ status: 400 });
    await expect(createBlank(own, { name: 'x'.repeat(81) })).rejects.toMatchObject({ status: 400 });
    await expect(createBlank(approver, { name: 'Not allowed' })).rejects.toMatchObject({ status: 403 });
  });

  it('imports the file that the export makes', async () => {
    const source = await createFromTemplate(demo, 'support-ticket-triage');
    const file = JSON.parse(JSON.stringify(await exportWorkflow(demo, source.id)));
    const copy = await importWorkflow(other, file);
    expect(copy.id).not.toBe(source.id);
    expect(copy.name).toBe(source.name);
    expect(copy.sampleInput).toEqual(source.sampleInput);
    const a = await getWorkflow(demo, source.id);
    const b = await getWorkflow(other, copy.id);
    expect(b.version.version).toBe(1);
    expect(b.version.graph).toEqual(a.version.graph);
  });

  it('refuses a file that is not a workflow export or has an incorrect graph', async () => {
    await expect(importWorkflow(own, null)).rejects.toMatchObject({ status: 400 });
    await expect(importWorkflow(own, { name: 'n8n', nodes: [], connections: {} })).rejects.toMatchObject({ status: 400 });
    await expect(
      importWorkflow(own, { format: 'switchyard.workflow/v1', name: 'Empty', graph: { nodes: [], edges: [] } }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      importWorkflow(own, {
        format: 'switchyard.workflow/v1',
        name: 'No start',
        graph: { nodes: [{ id: 'out', name: 'Out', type: 'output', position: { x: 0, y: 0 }, config: {} }], edges: [] },
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('refuses an imported HTTP request node in the demo workspace', async () => {
    const graph = {
      nodes: [
        { id: 'start', name: 'Start', type: 'trigger', position: { x: 0, y: 0 }, config: { kind: 'manual' } },
        { id: 'call', name: 'Call', type: 'http', position: { x: 0, y: 100 }, config: { url: 'https://api.example.com/' } },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'call' }],
    };
    await expect(importWorkflow(demo, { format: 'switchyard.workflow/v1', name: 'External', graph })).rejects.toMatchObject({ status: 403 });
  });

  it('duplicates the current version as version 1 of a new workflow', async () => {
    const source = await createBlank(own, { name: 'Original' });
    const { version } = await getWorkflow(own, source.id);
    const graph = structuredClone(version.graph);
    graph.nodes.push({ id: 'note_1', name: 'Note', type: 'note', position: { x: 200, y: 0 }, config: { text: 'Second version' } });
    await saveVersion(own, source.id, graph);

    const first = await duplicateWorkflow(own, source.id);
    const second = await duplicateWorkflow(own, source.id);
    const again = await duplicateWorkflow(own, first.id);
    expect(first.name).toBe('Original (copy)');
    expect(second.name).toBe('Original (copy 2)');
    expect(again.name).toBe('Original (copy 3)');
    const copy = await getWorkflow(own, first.id);
    expect(copy.workflow.currentVersion).toBe(1);
    expect(copy.version.graph.nodes.map((n) => n.id)).toEqual(['trigger_1', 'note_1']);
    await expect(duplicateWorkflow(other, source.id)).rejects.toMatchObject({ status: 404 });
  });

  it('renames a workflow and keeps the description when none is given', async () => {
    const wf = await createBlank(own, { name: 'Old name', description: 'Kept' });
    const renamed = await renameWorkflow(own, wf.id, { name: 'New name' });
    expect(renamed).toMatchObject({ name: 'New name', description: 'Kept' });
    const described = await renameWorkflow(own, wf.id, { name: 'New name', description: 'Changed' });
    expect(described.description).toBe('Changed');
    await expect(renameWorkflow(own, wf.id, { name: '' })).rejects.toMatchObject({ status: 400 });
    await expect(renameWorkflow(other, wf.id, { name: 'Stolen' })).rejects.toMatchObject({ status: 404 });
  });

  it('deletes a workflow with its versions and its runs', async () => {
    const wf = await createBlank(own, { name: 'With a run' });
    const run = await startRun(own, wf.id, { input: { text: 'An incident' } });
    await expect(deleteWorkflow(own, wf.id)).rejects.toMatchObject({ status: 409 });
    await cancelRun(own, run.id);
    await expect(deleteWorkflow(other, wf.id)).rejects.toMatchObject({ status: 404 });
    await deleteWorkflow(own, wf.id);
    await expect(getWorkflow(own, wf.id)).rejects.toMatchObject({ status: 404 });
    const left = await withTenant(db, own.tenantId, async (t) => ({
      versions: await t.select().from(schema.workflowVersions).where(eq(schema.workflowVersions.workflowId, wf.id)),
      runs: await t.select().from(schema.runs).where(eq(schema.runs.workflowId, wf.id)),
    }));
    expect(left).toEqual({ versions: [], runs: [] });
    expect((await listWorkflows(own)).map((w) => w.id)).not.toContain(wf.id);
  });

  it('checks a sub-workflow node on import and refuses to delete a workflow that a sub-workflow node runs', async () => {
    const child = await createBlank(own, { name: 'Child' });
    const graph = (workflowId: string) => ({
      nodes: [
        { id: 'start', name: 'Start', type: 'trigger', position: { x: 0, y: 0 }, config: { kind: 'manual' } },
        { id: 'call', name: 'Call child', type: 'subworkflow', position: { x: 0, y: 100 }, config: { workflowId } },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'call' }],
    });
    const file = { format: 'switchyard.workflow/v1', name: 'Parent', graph: graph(child.id) };
    await expect(importWorkflow(other, file)).rejects.toMatchObject({ status: 400 });
    const parent = await importWorkflow(own, file);
    await expect(deleteWorkflow(own, child.id)).rejects.toMatchObject({ status: 409, message: expect.stringContaining('"Parent"') });
    await deleteWorkflow(own, parent.id);
    await deleteWorkflow(own, child.id);
    await expect(getWorkflow(own, child.id)).rejects.toMatchObject({ status: 404 });
  });

  it('lists the versions of a workflow and gives the graph of an old version', async () => {
    const wf = await createBlank(own, { name: 'Versions' });
    const first = await getWorkflow(own, wf.id);
    const graph = structuredClone(first.version.graph);
    graph.nodes.push({ id: 'note_1', name: 'Note', type: 'note', position: { x: 200, y: 0 }, config: { text: 'Second version' } });
    await saveVersion(own, wf.id, graph);

    const history = await listVersions(own, wf.id);
    expect(history.currentVersion).toBe(2);
    expect(history.versions.map((v) => [v.version, v.nodes, v.createdBy])).toEqual([
      [2, 2, 'Library Person'],
      [1, 1, 'Library Person'],
    ]);
    const old = await getVersion(own, wf.id, 1);
    expect(old.graph).toEqual(first.version.graph);

    await saveVersion(own, wf.id, old.graph);
    const restored = await getWorkflow(own, wf.id);
    expect(restored.workflow.currentVersion).toBe(3);
    expect(restored.version.graph).toEqual(first.version.graph);
    expect((await listVersions(own, wf.id)).versions).toHaveLength(3);

    await expect(getVersion(own, wf.id, 9)).rejects.toMatchObject({ status: 404 });
    await expect(getVersion(own, wf.id, 1.5)).rejects.toMatchObject({ status: 400 });
    await expect(listVersions(other, wf.id)).rejects.toMatchObject({ status: 404 });
    await expect(getVersion(other, wf.id, 1)).rejects.toMatchObject({ status: 404 });
  });

  it('shows a seeded version without a user name', async () => {
    const [example] = await withTenant(db, demo.tenantId, (t) =>
      t
        .select({ id: schema.workflowVersions.workflowId })
        .from(schema.workflowVersions)
        .where(and(eq(schema.workflowVersions.version, 1), isNull(schema.workflowVersions.createdBy))),
    );
    const history = await listVersions(approver, example!.id);
    expect(history.versions.at(-1)).toMatchObject({ version: 1, createdBy: null });
  });

  it('keeps the examples of the demo workspace and lets a visitor delete a workflow that a visitor made', async () => {
    const [example] = await withTenant(db, demo.tenantId, (t) =>
      t
        .select({ id: schema.workflowVersions.workflowId })
        .from(schema.workflowVersions)
        .where(and(eq(schema.workflowVersions.version, 1), isNull(schema.workflowVersions.createdBy))),
    );
    await expect(deleteWorkflow(demo, example!.id)).rejects.toMatchObject({ status: 403, message: expect.stringContaining('example') });
    await expect(deleteWorkflow(approver, example!.id)).rejects.toMatchObject({ status: 403 });
    const made = await createBlank(demo, { name: 'Visitor workflow' });
    await deleteWorkflow(demo, made.id);
    await expect(getWorkflow(demo, made.id)).rejects.toMatchObject({ status: 404 });
  });
});
