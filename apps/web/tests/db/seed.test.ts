import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { loadCatalog, pushSchema, seedCatalog } from '../../lib/db/migrate';

describe('db:push and db:seed', () => {
  it('loads all 40 catalog tools and is idempotent', async () => {
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await c.connect();
    try {
      expect(await pushSchema(c)).toBe('up_to_date');
      expect(loadCatalog()).toHaveLength(40);
      expect(await seedCatalog(c)).toBe(40);
      const { rows } = await c.query('select count(*)::int as n, count(*) filter (where verified_at is null)::int as unverified from integration_catalog');
      expect(rows[0]).toEqual({ n: 40, unverified: 40 });
    } finally { await c.end(); }
  });

  it('enforces the 10-question ceiling in the database', async () => {
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await c.connect();
    try {
      const { rows: [ws] } = await c.query(`insert into workspaces (owner_sub) values ('usr_ceiling_${Date.now()}') returning id`);
      const { rows: [run] } = await c.query('insert into audit_runs (workspace_id) values ($1) returning id', [ws.id]);
      await expect(c.query('update audit_runs set questions_asked = 11 where id = $1', [run.id])).rejects.toThrow(/check constraint/);
      await expect(c.query(`insert into interview_turns (audit_run_id, question_number, dimension, question_key, question_text) values ($1, 11, 'software', 'x', 'x')`, [run.id])).rejects.toThrow(/check constraint/);
    } finally { await c.end(); }
  });
});
