import 'server-only';
import { createDb, type Db } from '@switchyard/db';

const globalForDb = globalThis as unknown as { __switchyardDb?: Db };

export function getDb(): Db {
  globalForDb.__switchyardDb ??= createDb().db;
  return globalForDb.__switchyardDb;
}
