import { randomBytes } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { createDb, schema } from '@switchyard/db';
import { setLocalPassword } from './local-auth';

const usage = `Usage:
  user set-password <email> [name]   Make a local account or set a new password.
                                     The password comes from SWITCHYARD_PASSWORD.
                                     If it is not set, the tool makes a password and shows it.
  user list                          Show the accounts.`;

const [command, email, ...nameParts] = process.argv.slice(2);

if (command !== 'list' && !(command === 'set-password' && email)) {
  console.error(usage);
  process.exit(command ? 1 : 0);
}

const { db, pool } = createDb();
try {
  if (command === 'list') {
    const rows = await db
      .select({ email: schema.users.email, name: schema.users.name, local: schema.localCredentials.userId })
      .from(schema.users)
      .leftJoin(schema.localCredentials, eq(schema.localCredentials.userId, schema.users.id))
      .orderBy(asc(schema.users.email));
    for (const row of rows) console.log(`${row.email}\t${row.name}\t${row.local ? 'password' : 'no password'}`);
  } else {
    const supplied = process.env.SWITCHYARD_PASSWORD;
    const password = supplied || randomBytes(15).toString('base64url');
    const user = await setLocalPassword(db, { email: email!, name: nameParts.join(' ') || undefined, password });
    console.log(`The password is set for ${user.email}.`);
    if (!supplied) console.log(`Password: ${password}`);
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
