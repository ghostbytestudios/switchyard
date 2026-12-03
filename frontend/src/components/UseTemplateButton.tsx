'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

export function UseTemplateButton({ slug, disabled }: { slug: string; disabled?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  return (
    <div>
      <button
        type="button"
        className="btn btn-sm"
        disabled={disabled || busy}
        onClick={async () => {
          setBusy(true);
          setError(undefined);
          const res = await fetch('/api/workflows', { method: 'POST', body: JSON.stringify({ template: slug }) });
          const body = await res.json();
          setBusy(false);
          if (!res.ok) return setError(body.error);
          router.push(`/workflows/${body.id}`);
        }}
      >
        {busy ? 'Creating…' : 'Use template'}
      </button>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}
