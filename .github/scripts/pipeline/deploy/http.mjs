export function createClient({ root, token, fetchImpl = fetch }) {
  return async function request(method, path, body) {
    const response = await fetchImpl(`${root}${path}`, {
      method,
      headers: {
        accept: "application/json",
        authorization: `Bearer ${token}`,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { message: text.slice(0, 300) };
      }
    }
    if (!response.ok) {
      throw new Error(`${method} ${path} gave ${response.status}: ${JSON.stringify(data)}`);
    }
    return data;
  };
}
