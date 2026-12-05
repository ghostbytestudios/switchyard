import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const finish = (payload) => writeFile('result.json', payload, 'utf8');
const fail = (message) => finish(JSON.stringify({ ok: false, error: message }));

try {
  const ctx = JSON.parse(await readFile('ctx.json', 'utf8'));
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
