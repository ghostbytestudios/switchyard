import 'server-only';
import { NextResponse } from 'next/server';
import { ApiError, ctxForApiKey, WAIT_DEFAULT_MAX_SECONDS, WAIT_HARD_MAX_SECONDS, type Ctx } from '@switchyard/api';
import { getDb } from '@/lib/db';

const codes: Record<number, string> = {
  400: 'invalid_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  413: 'too_large',
};

const MAX_BODY_BYTES = 256 * 1024;

export function v1Error(status: number, message: string) {
  return NextResponse.json({ error: { code: codes[status] ?? 'error', message } }, { status });
}

function bearer(req: Request): string {
  const header = req.headers.get('authorization') ?? '';
  return /^bearer /i.test(header) ? header.slice(7).trim() : '';
}

export function v1<P>(fn: (ctx: Ctx, req: Request, params: P) => Promise<Response | unknown>) {
  return async (req: Request, context: { params: Promise<P> }): Promise<Response> => {
    try {
      const ctx = await ctxForApiKey(getDb(), bearer(req));
      const result = await fn(ctx, req, await context.params);
      return result instanceof Response ? result : NextResponse.json(result);
    } catch (err) {
      if (err instanceof ApiError) return v1Error(err.status, err.message);
      console.error(err);
      return v1Error(500, 'The server could not complete the request.');
    }
  };
}

export async function v1Body(req: Request): Promise<unknown> {
  const text = await req.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) throw new ApiError(413, 'The request body is larger than 256 KB.');
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, 'The request body must be JSON.');
  }
}

export function maxWaitSeconds(): number {
  const raw = process.env.API_WAIT_MAX_SECONDS;
  const value = Number(raw);
  if (raw === undefined || raw.trim() === '' || !Number.isFinite(value) || value < 0) return WAIT_DEFAULT_MAX_SECONDS;
  return Math.min(value, WAIT_HARD_MAX_SECONDS);
}

export function numberParam(req: Request, name: string): number | undefined {
  const raw = new URL(req.url).searchParams.get(name);
  if (raw === null || raw.trim() === '') return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new ApiError(400, `${name} must be a number.`);
  return value;
}
