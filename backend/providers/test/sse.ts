export function sseResponse(chunks: string[], init?: { status?: number; body?: string }): Response {
  const status = init?.status ?? 200;
  if (status >= 400) {
    return new Response(init?.body ?? 'error', { status });
  }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status, headers: { 'content-type': 'text/event-stream' } });
}

export function captureFetch(response: Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return response;
  }) as typeof globalThis.fetch;
  return { fetchFn, calls };
}
