// Fails when lib/db/schema.ts and docs/DATABASE-SCHEMA.sql (as applied) disagree on tables, columns, types or nullability.
import pg from 'pg';
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as schema from '../../lib/db/schema';

const tables = (Object.values(schema) as unknown[]).filter((v): v is PgTable => !!v && typeof v === 'object' && Symbol.for('drizzle:IsDrizzleTable') in (v as object));

const normType = (t: string) => t
  .replace(/^timestamp with time zone$/, 'timestamptz').replace(/^character\((\d+)\)$/, 'char($1)')
  .replace(/^numeric\((\d+), ?(\d+)\)$/, 'numeric($1,$2)').replace(/^integer$/, 'int');

describe('schema drift', () => {
  it('Drizzle mirrors every table and column of the SQL schema', async () => {
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await c.connect();
    const { rows } = await c.query(`
      select c.table_name, c.column_name, c.is_nullable = 'YES' as nullable,
        format_type(a.atttypid, a.atttypmod) as type
      from information_schema.columns c
      join pg_attribute a on a.attrelid = (quote_ident(c.table_schema) || '.' || quote_ident(c.table_name))::regclass and a.attname = c.column_name
      where c.table_schema = 'public' order by 1, 2`);
    await c.end();

    const db = new Map<string, Map<string, { nullable: boolean; type: string }>>();
    for (const r of rows) {
      if (!db.has(r.table_name)) db.set(r.table_name, new Map());
      db.get(r.table_name)!.set(r.column_name, { nullable: r.nullable, type: normType(r.type) });
    }

    const drizzleTables = new Set<string>();
    const problems: string[] = [];
    for (const t of tables) {
      const cfg = getTableConfig(t);
      drizzleTables.add(cfg.name);
      const cols = db.get(cfg.name);
      if (!cols) { problems.push(`table ${cfg.name} missing in SQL`); continue; }
      const seen = new Set<string>();
      for (const col of cfg.columns) {
        seen.add(col.name);
        const d = cols.get(col.name);
        if (!d) { problems.push(`${cfg.name}.${col.name} missing in SQL`); continue; }
        if (d.nullable !== !col.notNull) problems.push(`${cfg.name}.${col.name} nullability: sql=${d.nullable} drizzle=${!col.notNull}`);
        const dt = normType(col.getSQLType());
        if (dt !== d.type) problems.push(`${cfg.name}.${col.name} type: sql=${d.type} drizzle=${dt}`);
      }
      for (const name of cols.keys()) if (!seen.has(name)) problems.push(`${cfg.name}.${name} missing in Drizzle`);
    }
    for (const name of db.keys()) if (!drizzleTables.has(name)) problems.push(`table ${name} missing in Drizzle`);
    expect(problems).toEqual([]);
    expect(drizzleTables.size).toBe(20);
  });
});
