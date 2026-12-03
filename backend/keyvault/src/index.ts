import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  type KeyObject,
} from 'node:crypto';

/**
 * Sealed-box encryption for tenants' model API keys (bring your own key).
 *
 * The web tier only holds the PUBLIC key: it can seal a key when a user saves
 * it, but it can never open one. Only the worker holds the PRIVATE key, and it
 * opens a sealed key in memory right before calling the model provider.
 *
 *   X25519 (ephemeral) + HKDF-SHA256 -> AES-256-GCM
 *
 * The tenant id is bound in as additional authenticated data, so a sealed key
 * copied into another tenant's row fails to open.
 */

export type SealedSecret = {
  v: 1;
  /** Ephemeral public key, base64 DER (SPKI). */
  epk: string;
  iv: string;
  ct: string;
  tag: string;
};

const INFO = Buffer.from('switchyard-keyvault-v1');

function deriveKey(shared: Buffer, epk: Buffer, recipient: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', shared, Buffer.concat([epk, recipient]), INFO, 32));
}

const spki = (key: KeyObject) => key.export({ type: 'spki', format: 'der' });

export function loadPublicKey(base64Der: string): KeyObject {
  return createPublicKey({ key: Buffer.from(base64Der, 'base64'), format: 'der', type: 'spki' });
}

export function loadPrivateKey(base64Der: string): KeyObject {
  return createPrivateKey({ key: Buffer.from(base64Der, 'base64'), format: 'der', type: 'pkcs8' });
}

export function generateKeyPair(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  return {
    publicKey: spki(publicKey).toString('base64'),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  };
}

export function seal(plaintext: string, recipient: KeyObject, tenantId: string): SealedSecret {
  const eph = generateKeyPairSync('x25519');
  const epk = spki(eph.publicKey);
  const shared = diffieHellman({ privateKey: eph.privateKey, publicKey: recipient });
  const key = deriveKey(shared, epk, spki(recipient));
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(tenantId));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    v: 1,
    epk: epk.toString('base64'),
    iv: iv.toString('base64'),
    ct: ct.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

export function open(sealed: SealedSecret, privateKey: KeyObject, tenantId: string): string {
  const epkDer = Buffer.from(sealed.epk, 'base64');
  const epk = createPublicKey({ key: epkDer, format: 'der', type: 'spki' });
  const shared = diffieHellman({ privateKey, publicKey: epk });
  const key = deriveKey(shared, epkDer, spki(createPublicKey(privateKey)));
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'));
  decipher.setAAD(Buffer.from(tenantId));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(sealed.ct, 'base64')), decipher.final()]).toString('utf8');
}

/** What the UI may show about a stored key: never the key itself. */
export function maskKey(plaintext: string): string {
  const tail = plaintext.slice(-4);
  const head = plaintext.slice(0, Math.min(7, Math.max(0, plaintext.length - 8)));
  return `${head}…${tail}`;
}

/** Patterns that must never appear in logs, events or error messages. */
export const SECRET_PATTERNS = [/sk-ant-[A-Za-z0-9_-]{10,}/, /sk-(proj-)?[A-Za-z0-9]{20,}/];

export function redact(text: string): string {
  return SECRET_PATTERNS.reduce((t, re) => t.replace(new RegExp(re.source, 'g'), '[redacted]'), text);
}
