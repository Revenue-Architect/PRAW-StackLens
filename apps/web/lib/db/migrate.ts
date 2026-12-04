import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type pg from 'pg';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SCHEMA_SQL_PATH = path.resolve(here, '../../../../docs/DATABASE-SCHEMA.sql');
export const CATALOG_SEED_PATH = path.resolve(here, '../../data/integration-catalog.seed.json');

/** Applies docs/DATABASE-SCHEMA.sql to an empty database. Idempotent: skips when already applied. */
export async function pushSchema(client: pg.Pool | pg.Client): Promise<'applied' | 'up_to_date'> {
  const { rows } = await client.query(`select to_regclass('public.interview_turns') as t`);
  if (rows[0].t) return 'up_to_date';
  await client.query(readFileSync(SCHEMA_SQL_PATH, 'utf8'));
  return 'applied';
}

type CatalogEntry = {
  slug: string; name: string; vendor_domains: string[]; category: string; official_mcp_url: string | null;
  chatgpt_connector_available: boolean; claude_connector_available: boolean; hermes_skill_or_mcp: string | null;
  managed_aggregator_options: string[]; webhook_support: boolean; api_auth_type: string;
  read_capabilities: string[]; write_capabilities: string[]; recommended_guardrail: string; verified_at: string | null;
};

export function loadCatalog(): CatalogEntry[] {
  return JSON.parse(readFileSync(CATALOG_SEED_PATH, 'utf8'));
}

/** Upserts every catalog entry. Returns the number of rows written. */
export async function seedCatalog(client: pg.Pool | pg.Client): Promise<number> {
  const entries = loadCatalog();
  for (const e of entries) {
    await client.query(
      `insert into integration_catalog (slug, name, vendor_domains, category, official_mcp_url, chatgpt_connector_available,
         claude_connector_available, hermes_skill_or_mcp, managed_aggregator_options, webhook_support, api_auth_type,
         read_capabilities, write_capabilities, recommended_guardrail, verified_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15, now())
       on conflict (slug) do update set name = excluded.name, vendor_domains = excluded.vendor_domains,
         category = excluded.category, official_mcp_url = excluded.official_mcp_url,
         chatgpt_connector_available = excluded.chatgpt_connector_available,
         claude_connector_available = excluded.claude_connector_available, hermes_skill_or_mcp = excluded.hermes_skill_or_mcp,
         managed_aggregator_options = excluded.managed_aggregator_options, webhook_support = excluded.webhook_support,
         api_auth_type = excluded.api_auth_type, read_capabilities = excluded.read_capabilities,
         write_capabilities = excluded.write_capabilities, recommended_guardrail = excluded.recommended_guardrail,
         verified_at = excluded.verified_at, updated_at = now()`,
      [e.slug, e.name, e.vendor_domains, e.category, e.official_mcp_url, e.chatgpt_connector_available,
        e.claude_connector_available, e.hermes_skill_or_mcp, e.managed_aggregator_options, e.webhook_support,
        e.api_auth_type, e.read_capabilities, e.write_capabilities, e.recommended_guardrail, e.verified_at],
    );
  }
  return entries.length;
}
