import 'server-only';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { isEmailAllowed, normalizeEmail } from '@switchyard/api';

export const EMAIL_CODE_COOKIE = 'sy_ec';
export const emailAuthEnabled = Boolean(process.env.AUTH_RESEND_KEY);

const TTL_MS = 10 * 60 * 1000;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function secret(): string {
  const value = process.env.AUTH_SECRET;
  if (!value) throw new Error('AUTH_SECRET is not set.');
  return value;
}

function sign(email: string, expires: number, code: string): string {
  return createHmac('sha256', secret()).update(`${email}.${expires}.${code}`).digest('hex');
}

async function sendCode(to: string, code: string): Promise<void> {
  const from = process.env.EMAIL_FROM ?? 'SwitchYard <onboarding@resend.dev>';
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${process.env.AUTH_RESEND_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      from,
      to,
      subject: 'Your Switchyard sign-in code',
      text: `Your Switchyard sign-in code is ${code}. It is valid for 10 minutes. If you did not ask for it, ignore this message.`,
    }),
  });
  if (!res.ok) throw new Error('Could not send the sign-in email.');
}

export async function issueEmailCode(rawEmail: string): Promise<void> {
  if (!emailAuthEnabled) return;
  const email = normalizeEmail(rawEmail);
  if (!EMAIL_RE.test(email) || !isEmailAllowed(email)) return;
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const expires = Date.now() + TTL_MS;
  const token = `${Buffer.from(email).toString('base64url')}.${expires}.${sign(email, expires, code)}`;
  (await cookies()).set(EMAIL_CODE_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: Math.floor(TTL_MS / 1000),
    secure: process.env.NODE_ENV === 'production',
  });
  await sendCode(email, code);
}

export async function consumeEmailCode(code: string): Promise<string | null> {
  if (!emailAuthEnabled) return null;
  const jar = await cookies();
  const raw = jar.get(EMAIL_CODE_COOKIE)?.value;
  if (!raw) return null;
  const [encoded, expiresStr, mac] = raw.split('.');
  if (!encoded || !expiresStr || !mac) return null;
  const expires = Number(expiresStr);
  if (!Number.isFinite(expires) || Date.now() > expires) {
    jar.delete(EMAIL_CODE_COOKIE);
    return null;
  }
  let email: string;
  try {
    email = Buffer.from(encoded, 'base64url').toString('utf8');
  } catch {
    return null;
  }
  const expected = sign(email, expires, String(code).trim());
  const got = Buffer.from(mac);
  const want = Buffer.from(expected);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  jar.delete(EMAIL_CODE_COOKIE);
  return email;
}
