import {
  bigserial,
  boolean,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import type { ChaosSettings, RunStatus, WorkflowGraph } from '@switchyard/shared';

const created = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  externalAccess: boolean('external_access').notNull().default(true),
  demo: boolean('demo').notNull().default(false),
  createdAt: created(),
});

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  createdAt: created(),
});

export const localCredentials = pgTable('local_credentials', {
  userId: uuid('user_id').primaryKey(),
  passwordHash: text('password_hash').notNull(),
  failedAttempts: integer('failed_attempts').notNull().default(0),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  createdAt: created(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type Role = 'owner' | 'editor' | 'approver' | 'viewer';

export const memberships = pgTable(
  'memberships',
  {
    tenantId: uuid('tenant_id').notNull(),
    userId: uuid('user_id').notNull(),
    role: text('role').$type<Role>().notNull(),
    createdAt: created(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.userId] })],
);

export const workflows = pgTable('workflows', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  currentVersion: integer('current_version').notNull().default(1),
  sampleInput: jsonb('sample_input').$type<{ text: string }>().notNull(),
  createdAt: created(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const workflowVersions = pgTable('workflow_versions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  workflowId: uuid('workflow_id').notNull(),
  version: integer('version').notNull(),
  graph: jsonb('graph').$type<WorkflowGraph>().notNull(),
  createdBy: uuid('created_by'),
  createdAt: created(),
});

export const runs = pgTable('runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  workflowId: uuid('workflow_id').notNull(),
  versionId: uuid('version_id').notNull(),
  status: text('status').$type<RunStatus>().notNull().default('queued'),
  input: jsonb('input').$type<Record<string, unknown>>().notNull(),
  seed: integer('seed').notNull(),
  chaos: jsonb('chaos').$type<ChaosSettings>().notNull(),
  snapshot: jsonb('snapshot'),
  output: jsonb('output'),
  error: text('error'),
  tokens: integer('tokens').notNull().default(0),
  costUsd: numeric('cost_usd', { precision: 12, scale: 6 }).notNull().default('0'),
  createdBy: uuid('created_by'),
  createdAt: created(),
  startedAt: timestamp('started_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
});

export const runEvents = pgTable('run_events', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  runId: uuid('run_id').notNull(),
  seq: integer('seq').notNull(),
  type: text('type').notNull(),
  nodeId: text('node_id'),
  t: integer('t').notNull(),
  body: jsonb('body').notNull(),
  createdAt: created(),
});

export const approvals = pgTable(
  'approvals',
  {
    runId: uuid('run_id').notNull(),
    tenantId: uuid('tenant_id').notNull(),
    nodeId: text('node_id').notNull(),
    iteration: integer('iteration').notNull().default(0),
    decision: text('decision').$type<'approved' | 'rejected'>().notNull(),
    comment: text('comment'),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.nodeId, t.iteration] })],
);

export const variables = pgTable(
  'variables',
  {
    tenantId: uuid('tenant_id').notNull(),
    key: text('key').notNull(),
    value: text('value').notNull(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.key] })],
);

export const providerKeys = pgTable('provider_keys', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  provider: text('provider').notNull(),
  label: text('label').notNull(),
  model: text('model'),
  baseUrl: text('base_url'),
  sealed: jsonb('sealed').notNull(),
  masked: text('masked').notNull(),
  createdBy: uuid('created_by'),
  createdAt: created(),
});

export type ConnectionKind = 'bearer' | 'header' | 'basic' | 'query';

export const connections = pgTable('connections', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  kind: text('kind').$type<ConnectionKind>().notNull(),
  host: text('host').notNull(),
  param: text('param'),
  sealed: jsonb('sealed').notNull(),
  masked: text('masked').notNull(),
  createdBy: uuid('created_by'),
  createdAt: created(),
});

export const customTools = pgTable('custom_tools', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull(),
  parameters: jsonb('parameters').$type<Record<string, unknown>>().notNull(),
  method: text('method').notNull(),
  url: text('url').notNull(),
  headers: jsonb('headers').$type<Record<string, string>>().notNull().default({}),
  body: text('body').notNull().default(''),
  connectionId: uuid('connection_id'),
  createdBy: uuid('created_by'),
  createdAt: created(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type McpToolInfo = { name: string; description: string; inputSchema: Record<string, unknown> };
export type McpServerStatus = 'pending' | 'syncing' | 'ready' | 'failed';

export const mcpServers = pgTable('mcp_servers', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  url: text('url').notNull(),
  connectionId: uuid('connection_id'),
  status: text('status').$type<McpServerStatus>().notNull().default('pending'),
  protocol: text('protocol'),
  tools: jsonb('tools').$type<McpToolInfo[]>().notNull().default([]),
  lastError: text('last_error'),
  syncedAt: timestamp('synced_at', { withTimezone: true }),
  createdBy: uuid('created_by'),
  createdAt: created(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const apiKeys = pgTable('api_keys', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  prefix: text('prefix').notNull(),
  hash: text('hash').notNull().unique(),
  createdBy: uuid('created_by'),
  createdAt: created(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
});

export type WebhookScheme = 'hmac-sha256' | 'stripe' | 'standard';

export const webhooks = pgTable('webhooks', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  workflowId: uuid('workflow_id').notNull(),
  name: text('name').notNull(),
  scheme: text('scheme').$type<WebhookScheme>().notNull(),
  header: text('header'),
  secret: text('secret').notNull(),
  createdBy: uuid('created_by'),
  createdAt: created(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
});

export const auditLog = pgTable('audit_log', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  actor: uuid('actor'),
  action: text('action').notNull(),
  target: text('target'),
  data: jsonb('data').notNull().default({}),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
});

export type JobStatus = 'queued' | 'running' | 'done' | 'dead';

export const jobs = pgTable('jobs', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  kind: text('kind').notNull(),
  payload: jsonb('payload').$type<{ runId: string }>().notNull(),
  status: text('status').$type<JobStatus>().notNull().default('queued'),
  runAt: timestamp('run_at', { withTimezone: true }).notNull().defaultNow(),
  attempts: integer('attempts').notNull().default(0),
  lockedAt: timestamp('locked_at', { withTimezone: true }),
  lastError: text('last_error'),
  createdAt: created(),
});

export const workflowSchedules = pgTable('workflow_schedules', {
  workflowId: uuid('workflow_id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  cron: text('cron').notNull(),
  timezone: text('timezone').notNull().default('UTC'),
  nextRunAt: timestamp('next_run_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
