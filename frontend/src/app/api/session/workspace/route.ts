import { NextResponse } from 'next/server';
import { ApiError } from '@switchyard/api';
import { getSession, readJson, route, WORKSPACE_COOKIE } from '@/lib/server';

/** Switch the active workspace. Body: { slug }. Only workspaces you belong to. */
export const POST = route(async (req: Request) => {
  const { slug } = (await readJson(req)) as { slug?: string };
  const session = await getSession();
  if (!session.workspaces.some((w) => w.slug === slug)) throw new ApiError(403, 'You are not in that workspace.');
  const res = NextResponse.json({ ok: true });
  res.cookies.set(WORKSPACE_COOKIE, String(slug), { httpOnly: true, sameSite: 'lax', path: '/', secure: process.env.NODE_ENV === 'production' });
  return res;
});
