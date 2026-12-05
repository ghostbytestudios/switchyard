import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApiKey, ctxFor, ctxForApiKey, listApiKeys, provisionUser, revokeApiKey, sessionFor, type Ctx } from '@switchyard/api';
import { createDb } from '@switchyard/db';

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('workspace API keys against Postgres', () => {
  const { db, pool } = createDb(url);
  let owner: Ctx;
  let other: Ctx;
  let demo: Ctx;

  beforeAll(async () => {
    const stamp = Date.now();
    await provisionUser(db, { email: `keys-${stamp}@example.com`, name: 'Key Person' });
    await provisionUser(db, { email: `keys-other-${stamp}@example.com`, name: 'Other Person' });
    owner = ctxFor(db, await sessionFor(db, `keys-${stamp}@example.com`));
    other = ctxFor(db, await sessionFor(db, `keys-other-${stamp}@example.com`));
    demo = ctxFor(db, await sessionFor(db, 'demo@switchyard.dev', 'acme'));
  });

  afterAll(async () => {
    await pool.end();
  });

  it('lists a key with its prefix only, and a revoked key stops', async () => {
    const made = await createApiKey(owner, '  Short life  ');
    const listed = await listApiKeys(owner);
    const row = listed.find((item) => item.id === made.id);
    expect(row).toMatchObject({ name: 'Short life', prefix: made.key.slice(0, 7) });
    expect(JSON.stringify(listed)).not.toContain(made.key);
    await expect(ctxForApiKey(db, made.key)).resolves.toMatchObject({ tenantId: owner.tenantId, role: 'editor', via: 'api' });

    await revokeApiKey(owner, made.id);
    expect((await listApiKeys(owner)).some((item) => item.id === made.id)).toBe(false);
    await expect(ctxForApiKey(db, made.key)).rejects.toMatchObject({ status: 401 });
    await expect(revokeApiKey(owner, made.id)).rejects.toMatchObject({ status: 404 });
  });

  it('refuses a key with no name, a key from a different workspace and a request with no key', async () => {
    await expect(createApiKey(owner, '   ')).rejects.toMatchObject({ status: 400 });
    await expect(createApiKey(owner, 'x'.repeat(61))).rejects.toMatchObject({ status: 400 });
    const mine = await createApiKey(owner, 'Mine');
    await expect(revokeApiKey(other, mine.id)).rejects.toMatchObject({ status: 404 });
    await expect(revokeApiKey(owner, 'not-an-id')).rejects.toMatchObject({ status: 404 });
    await expect(ctxForApiKey(db, '')).rejects.toMatchObject({ status: 401 });
    await expect(ctxForApiKey(db, 'sy_wrong')).rejects.toMatchObject({ status: 401 });
    await revokeApiKey(owner, mine.id);
  });

  it('keeps API keys off in the demo workspace unless the environment turns them on', async () => {
    const before = process.env.SWITCHYARD_DEMO_EXTERNAL;
    try {
      delete process.env.SWITCHYARD_DEMO_EXTERNAL;
      await expect(createApiKey(demo, 'Demo key')).rejects.toMatchObject({ status: 403 });
    } finally {
      if (before !== undefined) process.env.SWITCHYARD_DEMO_EXTERNAL = before;
    }
  });
});
