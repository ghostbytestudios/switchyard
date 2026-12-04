'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { signIn, signOut } from '@/auth';
import { DEMO_COOKIE } from '@/lib/server';
import { issueEmailCode } from '@/lib/email-code';

export async function loginWithGitHub(): Promise<void> {
  await signIn('github', { redirectTo: '/workflows' });
}

export async function loginWithGoogle(): Promise<void> {
  await signIn('google', { redirectTo: '/workflows' });
}

export async function requestEmailCode(formData: FormData): Promise<void> {
  const email = String(formData.get('email') ?? '').trim();
  await issueEmailCode(email);
  redirect(`/login?sent=${encodeURIComponent(email)}`);
}

export async function loginWithEmailCode(formData: FormData): Promise<void> {
  const code = String(formData.get('code') ?? '').trim();
  await signIn('email-code', { code, redirectTo: '/workflows' });
}

export async function enterDemo(): Promise<void> {
  (await cookies()).set(DEMO_COOKIE, '1', {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: process.env.NODE_ENV === 'production',
  });
  redirect('/workflows');
}

export async function exitDemo(): Promise<void> {
  (await cookies()).delete(DEMO_COOKIE);
  redirect('/login');
}

export async function logout(): Promise<void> {
  (await cookies()).delete(DEMO_COOKIE);
  await signOut({ redirectTo: '/login' });
}
