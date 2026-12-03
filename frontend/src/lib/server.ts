import 'server-only';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, ctxFor, sessionFor, type Ctx, type Session } from '@switchyard/api';
import { createDb, type Db } from '@switchyard/db';

/** One pool per server instance (and per serverless function instance). */
const globalForDb = globalThis as unknown as { __switchyardDb?: Db };
export function getDb(): Db {
  globalForDb.__switchyardDb ??= createDb().db;
  return globalForDb.__switchyardDb;
}

export const WORKSPACE_COOKIE = 'sy_ws';

/**
 * Demo sign-in: everyone is the seeded demo user, and a cookie picks the
 * workspace. Replace with real auth before inviting real users
 * (docs/decisions/0004-demo-auth.md).
 */
export async function getSession(): Promise<Session> {
  const email = process.env.DEMO_USER_EMAIL ?? 'demo@switchyard.dev';
  const slug = (await cookies()).get(WORKSPACE_COOKIE)?.value;
  return sessionFor(getDb(), email, slug);
}

export async function getCtx(): Promise<Ctx> {
  return ctxFor(getDb(), await getSession());
}

/** Wraps a route handler: ApiError becomes a JSON error with its status. */
export function route<A extends unknown[]>(fn: (...args: A) => Promise<Response | unknown>) {
  return async (...args: A): Promise<Response> => {
    try {
      const result = await fn(...args);
      return result instanceof Response ? result : NextResponse.json(result ?? { ok: true });
    } catch (err) {
      if (err instanceof ApiError) return NextResponse.json({ error: err.message }, { status: err.status });
      console.error(err);
      return NextResponse.json({ error: 'Something went wrong on our side.' }, { status: 500 });
    }
  };
}

export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    throw new ApiError(400, 'The request body must be JSON.');
  }
}
