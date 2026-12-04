import { redirect } from 'next/navigation';
import { Logo } from '@/components/icons';
import { LegalLinks } from '@/components/LegalPage';
import { demoAuthEnabled, providerIds } from '@/auth';
import { loginWithEmailCode, loginWithGitHub, loginWithGoogle, requestEmailCode } from '@/lib/actions';
import { tryGetSession } from '@/lib/server';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sign in' };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ sent?: string }> }) {
  const session = await tryGetSession();
  if (session) redirect('/workflows');

  const sent = (await searchParams).sent;
  const hasProvider = providerIds.github || providerIds.google || providerIds.email;
  const hasOAuth = providerIds.github || providerIds.google;

  return (
    <main className="auth">
      <section className="auth-card" aria-labelledby="auth-h">
        <div className="auth-brand">
          <Logo size={28} />
          <span>switchyard</span>
        </div>
        <h1 id="auth-h" className="auth-title">Sign in</h1>
        <p className="muted auth-sub">Use a work account to open your workspaces.</p>

        <div className="auth-actions">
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
              No sign-in provider is configured. Set `AUTH_GITHUB_ID`, `AUTH_GOOGLE_ID` or `AUTH_RESEND_KEY`.
            </p>
          )}
        </div>

        {providerIds.email && (
          <div className="auth-email">
            {hasOAuth && <div className="auth-divider"><span>or</span></div>}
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
