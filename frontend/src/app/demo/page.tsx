import { redirect } from 'next/navigation';
import { Logo } from '@/components/icons';
import { LegalLinks } from '@/components/LegalPage';
import { demoAuthEnabled } from '@/auth';
import { enterDemo } from '@/lib/actions';
import { isDemoSession } from '@/lib/server';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Demo' };

export default async function DemoPage() {
  if (!demoAuthEnabled) redirect('/login');
  if (await isDemoSession()) redirect('/workflows');

  return (
    <main className="auth">
      <section className="auth-card" aria-labelledby="demo-h">
        <div className="auth-brand">
          <Logo size={28} />
          <span>switchyard</span>
        </div>
        <h1 id="demo-h" className="auth-title">Try the demo</h1>
        <p className="muted auth-sub">
          Open a shared demo workspace. No account is needed. The data is shared with other visitors.
        </p>

        <div className="auth-actions">
          <form action={enterDemo}>
            <button type="submit" className="btn btn-primary auth-btn">Enter the demo</button>
          </form>
        </div>

        <div className="auth-demo">
          <span className="muted" style={{ fontSize: 12 }}>Have an account?</span>
          <a href="/login" className="btn btn-sm auth-btn">Sign in</a>
        </div>
      </section>
      <LegalLinks />
    </main>
  );
}
