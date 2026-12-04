import { redirect } from 'next/navigation';
import { PASSWORD_MIN } from '@switchyard/api';
import { Logo } from '@/components/icons';
import { LegalLinks } from '@/components/LegalPage';
import { demoAuthEnabled, localSignupEnabled, oidcName, providerIds } from '@/auth';
import {
  loginWithEmailCode,
  loginWithGitHub,
  loginWithGoogle,
  loginWithOidc,
  loginWithPassword,
  registerWithPassword,
  requestEmailCode,
} from '@/lib/actions';
import { tryGetSession } from '@/lib/server';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sign in' };

const errors: Record<string, string> = {
  credentials: 'The email or the password is incorrect, or the account is locked for a short time.',
  email: 'Type a valid email address.',
  password: `The password must have ${PASSWORD_MIN} characters or more.`,
  'not-allowed': 'This email address cannot have an account here.',
  exists: 'An account with this email is already there. Sign in, or ask your administrator for a new password.',
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ sent?: string; error?: string; mode?: string }>;
}) {
  const session = await tryGetSession();
  if (session) redirect('/workflows');

  const params = await searchParams;
  const sent = params.sent;
  const error = params.error ? errors[params.error] : undefined;
  const signup = localSignupEnabled && params.mode === 'signup';
  const hasRedirectProvider = providerIds.github || providerIds.google || providerIds.oidc;
  const hasProvider = hasRedirectProvider || providerIds.email || providerIds.password;

  return (
    <main className="auth">
      <section className="auth-card" aria-labelledby="auth-h">
        <div className="auth-brand">
          <Logo size={28} />
          <span>switchyard</span>
        </div>
        <h1 id="auth-h" className="auth-title">{signup ? 'Create an account' : 'Sign in'}</h1>
        <p className="muted auth-sub">
          {signup ? 'You get a workspace of your own.' : 'Use a work account to open your workspaces.'}
        </p>

        {error && <p className="error" role="alert" style={{ margin: 0, fontSize: 13 }}>{error}</p>}

        {signup ? (
          <form action={registerWithPassword} className="auth-actions">
            <input className="auth-input" type="text" name="name" autoComplete="name" placeholder="Your name" aria-label="Name" maxLength={120} required />
            <input className="auth-input" type="email" name="email" autoComplete="email" placeholder="you@company.com" aria-label="Email address" required />
            <input
              className="auth-input"
              type="password"
              name="password"
              autoComplete="new-password"
              placeholder={`Password, ${PASSWORD_MIN} characters or more`}
              aria-label="Password"
              minLength={PASSWORD_MIN}
              required
            />
            <button type="submit" className="btn btn-primary auth-btn">Create account</button>
            <a href="/login" className="muted" style={{ fontSize: 12 }}>I have an account</a>
          </form>
        ) : (
          <>
            <div className="auth-actions">
              {providerIds.oidc && (
                <form action={loginWithOidc}>
                  <button type="submit" className="btn btn-primary auth-btn">Continue with {oidcName}</button>
                </form>
              )}
              {providerIds.github && (
                <form action={loginWithGitHub}>
                  <button type="submit" className="btn btn-primary auth-btn">Continue with GitHub</button>
                </form>
              )}
              {providerIds.google && (
                <form action={loginWithGoogle}>
                  <button type="submit" className="btn auth-btn">Continue with Google</button>
                </form>
              )}
              {!hasProvider && (
                <p className="muted" style={{ fontSize: 13 }}>
                  No sign-in method is configured. Set `AUTH_LOCAL`, `AUTH_OIDC_ISSUER`, `AUTH_GITHUB_ID`, `AUTH_GOOGLE_ID` or `AUTH_RESEND_KEY`.
                </p>
              )}
            </div>

            {providerIds.password && (
              <div className="auth-email">
                {hasRedirectProvider && <div className="auth-divider"><span>or</span></div>}
                <form action={loginWithPassword} className="auth-actions">
                  <input className="auth-input" type="email" name="email" autoComplete="username" placeholder="you@company.com" aria-label="Email address" required />
                  <input className="auth-input" type="password" name="password" autoComplete="current-password" placeholder="Password" aria-label="Password" required />
                  <button type="submit" className={hasRedirectProvider ? 'btn auth-btn' : 'btn btn-primary auth-btn'}>Sign in</button>
                  {localSignupEnabled && <a href="/login?mode=signup" className="muted" style={{ fontSize: 12 }}>Create an account</a>}
                </form>
              </div>
            )}

            {providerIds.email && (
              <div className="auth-email">
                {(hasRedirectProvider || providerIds.password) && <div className="auth-divider"><span>or</span></div>}
                {sent ? (
                  <form action={loginWithEmailCode} className="auth-actions">
                    <p className="muted" style={{ fontSize: 13, margin: 0 }}>
                      We sent a code to {sent}. Enter it below.
                    </p>
                    <input
                      className="auth-input"
                      type="text"
                      name="code"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      placeholder="6-digit code"
                      aria-label="Sign-in code"
                      required
                    />
                    <button type="submit" className="btn btn-primary auth-btn">Sign in</button>
                    <a href="/login" className="muted" style={{ fontSize: 12 }}>Use a different email</a>
                  </form>
                ) : (
                  <form action={requestEmailCode} className="auth-actions">
                    <input
                      className="auth-input"
                      type="email"
                      name="email"
                      autoComplete="email"
                      placeholder="you@company.com"
                      aria-label="Email address"
                      required
                    />
                    <button type="submit" className="btn auth-btn">Email me a code</button>
                  </form>
                )}
              </div>
            )}
          </>
        )}

        {demoAuthEnabled && (
          <div className="auth-demo">
            <span className="muted" style={{ fontSize: 12 }}>Just looking?</span>
            <a href="/demo" className="btn btn-sm auth-btn">Try the demo</a>
          </div>
        )}
      </section>
      <LegalLinks />
    </main>
  );
}
