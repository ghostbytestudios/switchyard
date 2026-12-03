import { describe, expect, it } from 'vitest';
import { generateKeyPair, loadPrivateKey, loadPublicKey, maskKey, open, redact, seal } from '../src';

const pair = generateKeyPair();
const pub = loadPublicKey(pair.publicKey);
const priv = loadPrivateKey(pair.privateKey);
const secret = 'sk-ant-api03-EXAMPLEEXAMPLEEXAMPLE1234';

describe('keyvault', () => {
  it('round-trips a secret for the same tenant', () => {
    const sealed = seal(secret, pub, 'tenant-a');
    expect(sealed.ct).not.toContain('sk-ant');
    expect(open(sealed, priv, 'tenant-a')).toBe(secret);
  });

  it('refuses to open a secret under another tenant', () => {
    const sealed = seal(secret, pub, 'tenant-a');
    expect(() => open(sealed, priv, 'tenant-b')).toThrow();
  });

  it('refuses a tampered ciphertext', () => {
    const sealed = seal(secret, pub, 'tenant-a');
    const ct = Buffer.from(sealed.ct, 'base64');
    ct[0] = (ct[0] ?? 0) ^ 1;
    expect(() => open({ ...sealed, ct: ct.toString('base64') }, priv, 'tenant-a')).toThrow();
  });

  it('refuses a different private key', () => {
    const sealed = seal(secret, pub, 'tenant-a');
    const other = loadPrivateKey(generateKeyPair().privateKey);
    expect(() => open(sealed, other, 'tenant-a')).toThrow();
  });

  it('masks and redacts keys', () => {
    expect(maskKey(secret)).toBe('sk-ant-…1234');
    expect(redact(`calling with ${secret} now`)).toBe('calling with [redacted] now');
  });
});
