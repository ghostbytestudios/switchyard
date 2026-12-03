import { redirect } from 'next/navigation';
import { Logo } from '@/components/icons';
import { demoAuthEnabled, providerIds } from '@/auth';
import { loginWithGitHub, loginWithGoogle } from '@/lib/actions';
import { tryGetSession } from '@/lib/server';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sign in' };

export default async function LoginPage() {
  const session = await tryGetSession();
  if (session) redirect('/workflows');

  const hasProvider = providerIds.github || providerIds.google;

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
              No sign-in provider is configured. Set `AUTH_GITHUB_ID` or `AUTH_GOOGLE_ID`.
            </p>
          )}
        </div>

        {demoAuthEnabled && (
          <div className="auth-demo">
            <span className="muted" style={{ fontSize: 12 }}>Local development</span>
            <a href="/workflows" className="btn btn-sm auth-btn">Continue as demo user</a>
          </div>
        )}
      </section>
    </main>
  );
}
