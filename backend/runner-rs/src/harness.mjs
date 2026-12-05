import { appendFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const finish = (payload) => writeFile('result.json', payload, 'utf8');
const fail = (message) => finish(JSON.stringify({ ok: false, error: message }));

const emit = (event) => appendFileSync('events.jsonl', `${JSON.stringify(event)}\n`);
const count = (value) => Math.max(0, Math.trunc(Number(value) || 0));

try {
  const data = JSON.parse(await readFile('ctx.json', 'utf8'));
  const ctx = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  Object.defineProperties(ctx, {
    stream: { value: (text) => emit({ type: 'text', text: String(text) }) },
    usage: { value: (use = {}) => emit({ type: 'usage', inputTokens: count(use.inputTokens), outputTokens: count(use.outputTokens) }) },
  });
  const code = await import(pathToFileURL(process.argv[2]).href);
  const main = typeof code.main === 'function' ? code.main : code.default;
  if (typeof main !== 'function') {
    await fail('The code has no function with the name main.');
  } else {
    const value = await main(ctx);
    let payload;
    try {
      payload = JSON.stringify({ ok: true, output: value === undefined ? null : value });
    } catch (error) {
      payload = undefined;
      await fail(`The value that main returned cannot be JSON. ${error?.message ?? error}`);
    }
    if (payload !== undefined) await finish(payload);
  }
} catch (error) {
  console.error(error?.stack ?? error);
  await fail(`${error?.name ?? 'Error'}: ${error?.message ?? String(error)}`);
}
