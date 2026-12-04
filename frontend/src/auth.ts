import NextAuth, { CredentialsSignin, type NextAuthConfig } from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import GitHub from 'next-auth/providers/github';
import Google from 'next-auth/providers/google';
import { checkLocalPassword, isEmailAllowed, provisionUser } from '@switchyard/api';
import { getDb } from '@/lib/db';
import { consumeEmailCode, emailAuthEnabled } from '@/lib/email-code';

export const oidcName = process.env.AUTH_OIDC_NAME?.trim() || 'single sign-on';
const oidcEnabled = Boolean(process.env.AUTH_OIDC_ISSUER && process.env.AUTH_OIDC_ID);
const localEnabled = process.env.AUTH_LOCAL === '1';

const providers: NextAuthConfig['providers'] = [];
if (process.env.AUTH_GITHUB_ID) providers.push(GitHub);
if (process.env.AUTH_GOOGLE_ID) providers.push(Google);
if (oidcEnabled) {
  providers.push({
    id: 'oidc',
    name: oidcName,
    type: 'oidc',
    issuer: process.env.AUTH_OIDC_ISSUER,
    clientId: process.env.AUTH_OIDC_ID,
    clientSecret: process.env.AUTH_OIDC_SECRET,
  });
}
if (localEnabled) {
  providers.push(
    Credentials({
      id: 'password',
      name: 'Password',
      credentials: { email: {}, password: {} },
      authorize: async (creds) => {
        const user = await checkLocalPassword(getDb(), String(creds?.email ?? ''), String(creds?.password ?? ''));
        return user ? { id: user.id, email: user.email, name: user.name } : null;
      },
    }),
  );
}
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
  oidc: oidcEnabled,
  email: emailAuthEnabled,
  password: localEnabled,
};

export const localSignupEnabled =
  localEnabled &&
  process.env.AUTH_LOCAL_SIGNUP === '1' &&
  !providerIds.github &&
  !providerIds.google &&
  !providerIds.oidc &&
  !providerIds.email;

export const demoAuthEnabled = process.env.SWITCHYARD_DEMO_AUTH === '1';

export const { handlers, auth, signIn, signOut } = NextAuth({
  trustHost: true,
  session: { strategy: 'jwt' },
  providers,
  pages: { signIn: '/login' },
  logger: {
    error(error) {
      if (!(error instanceof CredentialsSignin)) console.error(error);
    },
  },
  callbacks: {
    async signIn({ user, profile, account }) {
      const email = user.email ?? profile?.email;
      if (!email) return false;
      if (account?.provider === 'oidc' && profile?.email_verified === false) return false;
      if (!isEmailAllowed(email)) return false;
      const name = user.name ?? (profile?.name as string | undefined) ?? email;
      await provisionUser(getDb(), { email, name });
      return true;
    },
  },
});
