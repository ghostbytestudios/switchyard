import { Logo } from '@/components/icons';
import { LEGAL_UPDATED } from '@/lib/legal';

export function LegalPage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="legal">
      <article className="legal-doc" aria-labelledby="legal-h">
        <a href="/login" className="auth-brand legal-brand">
          <Logo size={28} />
          <span>switchyard</span>
        </a>
        <h1 id="legal-h" className="legal-title">{title}</h1>
        <p className="muted legal-date">Last updated: {LEGAL_UPDATED}</p>
        {children}
        <LegalLinks />
      </article>
    </main>
  );
}

export function LegalLinks() {
  return (
    <nav className="legal-links" aria-label="Legal">
      <a href="/privacy">Privacy policy</a>
      <a href="/terms">Terms of service</a>
    </nav>
  );
}
