'use server';

import { signIn, signOut } from '@/auth';

export async function loginWithGitHub(): Promise<void> {
  await signIn('github', { redirectTo: '/workflows' });
}

export async function loginWithGoogle(): Promise<void> {
  await signIn('google', { redirectTo: '/workflows' });
}

export async function logout(): Promise<void> {
  await signOut({ redirectTo: '/login' });
}
