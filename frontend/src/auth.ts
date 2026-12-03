import NextAuth, { type NextAuthConfig } from 'next-auth';
import GitHub from 'next-auth/providers/github';
import Google from 'next-auth/providers/google';
import { isEmailAllowed, provisionUser } from '@switchyard/api';
import { getDb } from '@/lib/db';

const providers: NextAuthConfig['providers'] = [];
if (process.env.AUTH_GITHUB_ID) providers.push(GitHub);
if (process.env.AUTH_GOOGLE_ID) providers.push(Google);

export const providerIds = {
  github: Boolean(process.env.AUTH_GITHUB_ID),
  google: Boolean(process.env.AUTH_GOOGLE_ID),
};

export const demoAuthEnabled = process.env.SWITCHYARD_DEMO_AUTH === '1';

export const { handlers, auth, signIn, signOut } = NextAuth({
  trustHost: true,
  session: { strategy: 'jwt' },
  providers,
  pages: { signIn: '/login' },
  callbacks: {
    async signIn({ user, profile }) {
      const email = user.email ?? profile?.email;
      if (!email) return false;
      if (!isEmailAllowed(email)) return false;
      const name = user.name ?? (profile?.name as string | undefined) ?? email;
      await provisionUser(getDb(), { email, name });
      return true;
    },
  },
});
