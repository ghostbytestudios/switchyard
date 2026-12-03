import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { generateKeyPair, loadPrivateKey, loadPublicKey, seal } from '../../keyvault/src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));

const pair = generateKeyPair();
const pub = loadPublicKey(pair.publicKey);
const priv = loadPrivateKey(pair.privateKey);

const cases = [
  { name: 'anthropic-key', plaintext: 'sk-ant-api03-EXAMPLEEXAMPLEEXAMPLE1234', tenantId: 'tenant-a' },
  { name: 'openai-key', plaintext: 'sk-proj-ABCDEFGHIJKLMNOPQRSTUVWX', tenantId: 'tenant-b' },
  { name: 'empty-string', plaintext: '', tenantId: 'tenant-a' },
  { name: 'unicode', plaintext: 'schlüssel-🔑-значение', tenantId: 'tenant-с-unicode' },
  { name: 'long-blob', plaintext: 'x'.repeat(4096), tenantId: 'tenant-long' },
];

const vectors = {
  scheme: 'switchyard-keyvault-v1',
  publicKey: pair.publicKey,
  privateKey: pair.privateKey,
  wrongTenant: 'tenant-wrong',
  cases: cases.map((c) => ({
    name: c.name,
    plaintext: c.plaintext,
    tenantId: c.tenantId,
    sealed: seal(c.plaintext, pub, c.tenantId),
  })),
};

writeFileSync(join(here, 'vectors.json'), `${JSON.stringify(vectors, null, 2)}\n`);
console.log(`wrote ${vectors.cases.length} vectors`);
