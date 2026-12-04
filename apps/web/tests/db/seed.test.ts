import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { loadCatalog, pushSchema, seedCatalog } from '../../lib/db/migrate';

describe('db:push and db:seed', () => {
  it('keeps merchant Shopify separate from the developer MCP and uses current vendor URLs in the roadmap catalog', () => {
    const catalog = new Map(loadCatalog().map((entry) => [entry.slug, entry]));
    expect(catalog.get('shopify')).toMatchObject({ official_mcp_url: null, chatgpt_connector_available: true });
    expect(catalog.get('anydb')).toMatchObject({ official_mcp_url: 'https://mcp.anydb.com', chatgpt_connector_available: true, claude_connector_available: true });
    for (const [slug, url] of Object.entries({
      salesforce: 'https://api.salesforce.com/platform/mcp/v1/platform/headless-360',
      jira: 'https://mcp.atlassian.com/v2/mcp', loom: 'https://mcp.atlassian.com/v2/mcp',
      airtable: 'https://mcp.airtable.com/mcp', mailchimp: 'https://mailchimp.com/developer/_mcp/server',
      calendly: 'https://mcp.calendly.com/', zoom: 'https://mcp.zoom.us/mcp/zoom/streamable',
      docusign: 'https://mcp.docusign.com/mcp', pandadoc: 'https://mcp.pandadoc.com/v1/mcp',
    })) expect(catalog.get(slug)?.official_mcp_url).toBe(url);
    expect(catalog.get('jobber')).toMatchObject({ chatgpt_connector_available: true, claude_connector_available: true });
  });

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
