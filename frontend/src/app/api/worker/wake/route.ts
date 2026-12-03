import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * Pings the worker's /health. On Render's free plan this wakes a sleeping
 * worker; the builder calls it on page load so the engine is warm by the
 * time someone presses Run.
 */
export async function GET() {
  const url = process.env.WORKER_URL;
  if (!url) return NextResponse.json({ ok: false, reason: 'WORKER_URL is not set' }, { status: 503 });
  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/health`, { cache: 'no-store', signal: AbortSignal.timeout(8_000) });
    return NextResponse.json({ ok: res.ok, ...(res.ok ? await res.json() : {}) }, { status: res.ok ? 200 : 503 });
  } catch {
    return NextResponse.json({ ok: false, reason: 'waking' }, { status: 503 });
  }
}
