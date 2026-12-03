import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadPrivateKey, open, type SealedSecret } from '../src';

type Case = {
  name: string;
  plaintext: string;
  tenantId: string;
  sealed: SealedSecret;
};

type RustVectors = {
  publicKey: string;
  privateKey: string;
  wrongTenant: string;
  cases: Case[];
};

const here = dirname(fileURLToPath(import.meta.url));
const path = join(here, '..', '..', 'keyvault-rs', 'vectors', 'rust-sealed.json');
const vectors = JSON.parse(readFileSync(path, 'utf8')) as RustVectors;
const priv = loadPrivateKey(vectors.privateKey);

describe('node opens rust-sealed secrets', () => {
  it('has cases to check', () => {
    expect(vectors.cases.length).toBeGreaterThan(0);
  });

  for (const c of vectors.cases) {
    it(`opens ${c.name} for the right tenant`, () => {
      expect(open(c.sealed, priv, c.tenantId)).toBe(c.plaintext);
    });

    it(`refuses ${c.name} for the wrong tenant`, () => {
      expect(() => open(c.sealed, priv, vectors.wrongTenant)).toThrow();
    });
  }
});
