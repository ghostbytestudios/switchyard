import NextAuth, { type NextAuthConfig } from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import GitHub from 'next-auth/providers/github';
import Google from 'next-auth/providers/google';
import { isEmailAllowed, provisionUser } from '@switchyard/api';
import { getDb } from '@/lib/db';
import { consumeEmailCode, emailAuthEnabled } from '@/lib/email-code';

const providers: NextAuthConfig['providers'] = [];
if (process.env.AUTH_GITHUB_ID) providers.push(GitHub);
if (process.env.AUTH_GOOGLE_ID) providers.push(Google);
if (emailAuthEnabled) {
  providers.push(
    Credentials({
      id: 'email-code',
      name: 'Email',
      credentials: { code: {} },
      authorize: async (creds) => {
        const email = await consumeEmailCode(String(creds?.code ?? ''));
        return email ? { id: email, email, name: email } : null;
      },
    }),
  );
}

export const providerIds = {
  github: Boolean(process.env.AUTH_GITHUB_ID),
  google: Boolean(process.env.AUTH_GOOGLE_ID),
  email: emailAuthEnabled,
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
