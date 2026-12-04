'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { signIn, signOut } from '@/auth';
import { DEMO_COOKIE } from '@/lib/server';

export async function loginWithGitHub(): Promise<void> {
  await signIn('github', { redirectTo: '/workflows' });
}

export async function loginWithGoogle(): Promise<void> {
  await signIn('google', { redirectTo: '/workflows' });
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
