import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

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
