import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema';
import { env } from '../env';

export type Db = NodePgDatabase<typeof schema>;
const g = globalThis as unknown as { __stacklensPool?: pg.Pool; __stacklensDb?: Db };

export function pool(): pg.Pool {
  if (!g.__stacklensPool) g.__stacklensPool = new pg.Pool({ connectionString: env().DATABASE_URL, max: 10 });
  return g.__stacklensPool;
}

export function db(): Db {
  if (!g.__stacklensDb) g.__stacklensDb = drizzle(pool(), { schema });
  return g.__stacklensDb;
}

export async function closeDb() {
  await g.__stacklensPool?.end();
  g.__stacklensPool = undefined;
  g.__stacklensDb = undefined;
}

export { schema };
