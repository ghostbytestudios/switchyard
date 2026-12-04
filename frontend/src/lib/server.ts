import 'server-only';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, ctxFor, normalizeEmail, sessionFor, type Ctx, type Session } from '@switchyard/api';
import { auth, demoAuthEnabled } from '@/auth';
import { getDb } from '@/lib/db';

export { getDb };

export const WORKSPACE_COOKIE = 'sy_ws';
export const DEMO_COOKIE = 'sy_demo';

type Jar = Awaited<ReturnType<typeof cookies>>;

function demoEmail(jar: Jar): string | undefined {
  if (!demoAuthEnabled) return undefined;
  if (jar.get(DEMO_COOKIE)?.value !== '1') return undefined;
  return process.env.DEMO_USER_EMAIL ?? 'demo@switchyard.dev';
}

export async function getSession(): Promise<Session> {
  const authed = (await auth())?.user?.email;
  const jar = await cookies();
  const email = authed ?? demoEmail(jar);
  if (!email) throw new ApiError(401, 'Sign in to continue.');
  const slug = jar.get(WORKSPACE_COOKIE)?.value;
  return sessionFor(getDb(), normalizeEmail(email), slug);
}

export async function isDemoSession(): Promise<boolean> {
  if ((await auth())?.user?.email) return false;
  return demoEmail(await cookies()) !== undefined;
}

export async function tryGetSession(): Promise<Session | null> {
  try {
    return await getSession();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err;
  }
}

export async function getCtx(session?: Session): Promise<Ctx> {
  return ctxFor(getDb(), session ?? (await getSession()));
}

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
