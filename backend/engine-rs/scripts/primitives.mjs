import { mulberry32, deriveSeed, between } from '@switchyard/engine';
const out = { mulberry32: [], deriveSeed: [], between: [] };
for (const seed of [0, 1, 4812, 0x811c9dc5 >>> 0, 123456789, 4294967295]) {
  const r = mulberry32(seed);
  out.mulberry32.push({ seed, vals: Array.from({ length: 6 }, () => r()) });
}
const cases = [
  [4812, ['triage', 1, 0]],
  [4812, ['writer', 2, 1, 3]],
  [4812, ['crm_lookup', 1, 'tool', 0]],
  [1, ['approve', 3, 'jitter']],
  [999, ['a', 0]],
];
for (const [seed, parts] of cases) out.deriveSeed.push({ seed, parts, h: deriveSeed(seed, ...parts) });
for (const [seed, lo, hi] of [[4812, 0, 100], [1, 0, 50], [7, 10, 10], [3, 0, 0]]) {
  const r = mulberry32(seed);
  out.between.push({ seed, lo, hi, vals: Array.from({ length: 4 }, () => between(r, lo, hi)) });
}
process.stdout.write(JSON.stringify(out, null, 2));
