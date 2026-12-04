import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { schema, type Db } from '@switchyard/db';
import { isEmailAllowed, normalizeEmail, provisionUser, type AuthUser } from './auth';

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 200;
export const MAX_FAILED_ATTEMPTS = 5;
export const LOCK_MINUTES = 15;

const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 3;
const KEY_LENGTH = 32;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function derive(password: string, salt: Buffer, n: number, r: number, p: number, length: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, length, { N: n, r, p, maxmem: 256 * n * r }, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P, KEY_LENGTH);
  return ['scrypt', SCRYPT_N, SCRYPT_R, SCRYPT_P, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, n, r, p, salt, key] = stored.split('$');
  if (scheme !== 'scrypt' || !n || !r || !p || !salt || !key) return false;
  const want = Buffer.from(key, 'base64');
  const cost = [Number(n), Number(r), Number(p)];
  if (cost.some((v) => !Number.isInteger(v) || v < 1) || cost[0]! > 1 << 20 || want.length === 0) return false;
  const got = await derive(password, Buffer.from(salt, 'base64'), cost[0]!, cost[1]!, cost[2]!, want.length);
  return timingSafeEqual(got, want);
}

export function isPasswordAcceptable(password: string): boolean {
  return password.length >= PASSWORD_MIN && password.length <= PASSWORD_MAX;
}

let decoy: Promise<string> | undefined;

async function spendVerifyTime(password: string): Promise<void> {
  decoy ??= hashPassword(randomBytes(16).toString('hex'));
  await verifyPassword(password.slice(0, PASSWORD_MAX), await decoy);
}

export type RegisterResult =
  | { ok: true; user: AuthUser }
  | { ok: false; reason: 'email' | 'password' | 'not-allowed' | 'exists' };

export async function registerLocalUser(
  db: Db,
  input: { email: string; name: string; password: string },
): Promise<RegisterResult> {
  const email = normalizeEmail(input.email);
  if (!EMAIL_RE.test(email) || email.length > 254) return { ok: false, reason: 'email' };
  if (!isPasswordAcceptable(input.password)) return { ok: false, reason: 'password' };
  if (!isEmailAllowed(email)) return { ok: false, reason: 'not-allowed' };
  const [existing] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email));
  if (existing) return { ok: false, reason: 'exists' };
  const passwordHash = await hashPassword(input.password);
  const user = await provisionUser(db, { email, name: input.name.slice(0, 120) });
  const added = await db
    .insert(schema.localCredentials)
    .values({ userId: user.id, passwordHash })
    .onConflictDoNothing()
    .returning({ userId: schema.localCredentials.userId });
  if (added.length === 0) return { ok: false, reason: 'exists' };
  return { ok: true, user };
}

export async function setLocalPassword(
  db: Db,
  input: { email: string; name?: string; password: string },
): Promise<AuthUser> {
  const email = normalizeEmail(input.email);
  if (!EMAIL_RE.test(email)) throw new Error('The email address is not valid.');
  if (!isPasswordAcceptable(input.password)) {
    throw new Error(`The password must have ${PASSWORD_MIN} to ${PASSWORD_MAX} characters.`);
  }
  const passwordHash = await hashPassword(input.password);
  const user = await provisionUser(db, { email, name: input.name ?? email });
  await db
    .insert(schema.localCredentials)
    .values({ userId: user.id, passwordHash })
    .onConflictDoUpdate({
      target: schema.localCredentials.userId,
      set: { passwordHash, failedAttempts: 0, lockedUntil: null, updatedAt: new Date() },
    });
  return user;
}

export async function checkLocalPassword(db: Db, rawEmail: string, password: string): Promise<AuthUser | null> {
  const email = normalizeEmail(rawEmail);
  if (!email || !password || password.length > PASSWORD_MAX) return null;
  const [row] = await db
    .select({
      id: schema.users.id,
      email: schema.users.email,
      name: schema.users.name,
      passwordHash: schema.localCredentials.passwordHash,
      lockedUntil: schema.localCredentials.lockedUntil,
    })
    .from(schema.localCredentials)
    .innerJoin(schema.users, eq(schema.users.id, schema.localCredentials.userId))
    .where(eq(schema.users.email, email));
  if (!row || (row.lockedUntil && row.lockedUntil.getTime() > Date.now())) {
    await spendVerifyTime(password);
    return null;
  }
  if (!(await verifyPassword(password, row.passwordHash))) {
    await db
      .update(schema.localCredentials)
      .set({
        failedAttempts: sql`${schema.localCredentials.failedAttempts} + 1`,
        lockedUntil: sql`case when ${schema.localCredentials.failedAttempts} + 1 >= ${MAX_FAILED_ATTEMPTS} then now() + make_interval(mins => ${LOCK_MINUTES}) else null end`,
      })
      .where(eq(schema.localCredentials.userId, row.id));
    return null;
  }
  await db
    .update(schema.localCredentials)
    .set({ failedAttempts: 0, lockedUntil: null })
    .where(eq(schema.localCredentials.userId, row.id));
  return { id: row.id, email: row.email, name: row.name };
}
