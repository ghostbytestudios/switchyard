import { RetryableError } from '@switchyard/shared';
import type { ByokOptions } from '@switchyard/engine';

export type FetchLike = typeof globalThis.fetch;

export function fetchOf(opts?: ByokOptions): FetchLike {
  return opts?.fetch ?? globalThis.fetch;
}

export function baseUrlOf(opts: ByokOptions | undefined, fallback: string): string {
  const raw = opts?.baseUrl?.trim();
  const base = raw && raw.length > 0 ? raw : fallback;
  return base.replace(/\/+$/, '');
}

export async function ensureOk(res: Response, provider: string): Promise<void> {
  if (res.ok) return;
  const detail = (await res.text().catch(() => '')).slice(0, 500);
  const message = `${provider} returned ${res.status}${detail ? `: ${detail}` : ''}`;
  if (res.status === 429 || res.status === 529 || res.status >= 500) {
    throw new RetryableError(message, res.status === 429 ? 'rate_limited' : 'server_error');
  }
  throw new Error(message);
}

export async function* readSse(res: Response): AsyncGenerator<string> {
  const body = res.body;
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index: number;
      while ((index = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + 1);
        if (line.startsWith('data:')) {
          const data = line.slice(5).trim();
          if (data.length > 0) yield data;
        }
      }
    }
    const tail = buffer.replace(/\r$/, '');
    if (tail.startsWith('data:')) {
      const data = tail.slice(5).trim();
      if (data.length > 0) yield data;
    }
  } finally {
    reader.releaseLock();
  }
}
