import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  checkLocalPassword,
  hashPassword,
  MAX_FAILED_ATTEMPTS,
  registerLocalUser,
  setLocalPassword,
  verifyPassword,
} from '@switchyard/api';
import { createDb, schema, withTenant } from '@switchyard/db';

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;

const freshEmail = () => `local-${randomUUID()}@example.test`;
const password = 'correct horse battery';

describe('password hashes', () => {
  it('verifies the right password and refuses a wrong one', async () => {
    const hash = await hashPassword(password);
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(hash).not.toContain(password);
    expect(await verifyPassword(password, hash)).toBe(true);
    expect(await verifyPassword('wrong horse battery', hash)).toBe(false);
  });

  it('gives a different hash each time', async () => {
    expect(await hashPassword(password)).not.toBe(await hashPassword(password));
  });

  it('refuses a stored value that is not a hash', async () => {
    expect(await verifyPassword(password, 'plain')).toBe(false);
    expect(await verifyPassword(password, 'scrypt$0$8$3$AAAA$AAAA')).toBe(false);
  });
});

suite('local accounts against Postgres', () => {
  const { db, pool } = createDb(url);

  afterAll(async () => {
    await pool.end();
  });

  it('registers a user with a personal workspace and signs the user in', async () => {
    const email = freshEmail();
    const result = await registerLocalUser(db, { email: email.toUpperCase(), name: 'Local User', password });
    expect(result.ok).toBe(true);
    const user = await checkLocalPassword(db, email, password);
    expect(user?.email).toBe(email);
    const memberships = await db.select().from(schema.memberships).where(eq(schema.memberships.userId, user!.id));
    expect(memberships).toHaveLength(1);
    expect(memberships[0]!.role).toBe('owner');
  });

  it('refuses a short password, a bad email and an email that is already there', async () => {
    const email = freshEmail();
    expect(await registerLocalUser(db, { email, name: 'A', password: 'short' })).toEqual({ ok: false, reason: 'password' });
    expect(await registerLocalUser(db, { email: 'not-an-email', name: 'A', password })).toEqual({ ok: false, reason: 'email' });
    expect((await registerLocalUser(db, { email, name: 'A', password })).ok).toBe(true);
    expect(await registerLocalUser(db, { email, name: 'B', password: 'another long password' })).toEqual({ ok: false, reason: 'exists' });
    expect(await checkLocalPassword(db, email, 'another long password')).toBeNull();
  });

  it('does not let a sign-up take an account that came from a different sign-in method', async () => {
    expect(await registerLocalUser(db, { email: 'demo@switchyard.dev', name: 'Intruder', password })).toEqual({ ok: false, reason: 'exists' });
    expect(await checkLocalPassword(db, 'demo@switchyard.dev', password)).toBeNull();
  });

  it('refuses a wrong password and an unknown email', async () => {
    const email = freshEmail();
    await registerLocalUser(db, { email, name: 'A', password });
    expect(await checkLocalPassword(db, email, 'wrong horse battery')).toBeNull();
    expect(await checkLocalPassword(db, freshEmail(), password)).toBeNull();
    expect(await checkLocalPassword(db, email, password)).not.toBeNull();
  });

  it('locks the account after too many wrong passwords, and an administrator can set a new password', async () => {
    const email = freshEmail();
    await registerLocalUser(db, { email, name: 'A', password });
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i += 1) {
      expect(await checkLocalPassword(db, email, 'wrong horse battery')).toBeNull();
    }
    expect(await checkLocalPassword(db, email, password)).toBeNull();
    await setLocalPassword(db, { email, password: 'a new long password' });
    expect(await checkLocalPassword(db, email, password)).toBeNull();
    expect(await checkLocalPassword(db, email, 'a new long password')).not.toBeNull();
  });

  it('keeps the password hashes away from the tenant role', async () => {
    const email = freshEmail();
    const result = await registerLocalUser(db, { email, name: 'A', password });
    if (!result.ok) throw new Error('The registration failed.');
    const [membership] = await db.select().from(schema.memberships).where(eq(schema.memberships.userId, result.user.id));
    await expect(
      withTenant(db, membership!.tenantId, (t) => t.select().from(schema.localCredentials)),
    ).rejects.toThrow();
  });
});
