// Zero-dependency validator for the StackLens starter pack (v2).
// Run from the repository root: node scripts/validate-starter-pack.mjs
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const errors = [];
const warnings = [];
const P = (...p) => path.join(root, ...p);

function readJson(rel) {
  if (!fs.existsSync(P(rel))) { errors.push(`Missing file: ${rel}`); return null; }
  try { return JSON.parse(fs.readFileSync(P(rel), 'utf8')); }
  catch (e) { errors.push(`Invalid JSON in ${rel}: ${e.message}`); return null; }
}
function readText(rel) {
  if (!fs.existsSync(P(rel))) { errors.push(`Missing file: ${rel}`); return ''; }
  return fs.readFileSync(P(rel), 'utf8');
}
const isHttps = (u) => typeof u === 'string' && /^https:\/\/[^\s#]+$/.test(u) && u.length <= 1024;

const plugin = readJson('plugin-chatgpt/plugin.json');
const mcp = readJson('plugin-chatgpt/mcp.json');
const contracts = readJson('docs/MCP-TOOL-CONTRACTS.json');
const catalog = readJson('apps/web/data/integration-catalog.seed.json');
const sql = readText('docs/DATABASE-SCHEMA.sql');
const skill = readText('plugin-chatgpt/skills/workspace-audit/SKILL.md');
for (const f of ['docs/ARCHITECTURE-SPEC.md', 'docs/CODEX-MILESTONES.md',
  'plugin-chatgpt/skills/workspace-audit/references/memory-extraction-rubric.md',
  'plugin-chatgpt/skills/workspace-audit/references/roadmap-output-template.md']) readText(f);

// ---- SQL enums -------------------------------------------------------------
function sqlEnum(column, table) {
  const start = sql.indexOf(`CREATE TABLE ${table}`);
  const end = sql.indexOf(');\n', start);
  const body = start >= 0 ? sql.slice(start, end) : '';
  const m = body.match(new RegExp(`CHECK \\(${column} IN \\(([^)]*)\\)\\)`, 's'));
  if (!m) { errors.push(`Could not find CHECK enum for ${table}.${column} in DATABASE-SCHEMA.sql`); return new Set(); }
  return new Set([...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
}
const sqlCategories = sqlEnum('category', 'integration_catalog');
const sqlAuthTypes = sqlEnum('api_auth_type', 'integration_catalog');
const sqlProviders = sqlEnum('provider', 'connector_grants');
const sqlToolCategories = sqlEnum('category', 'discovered_tools');
if ([...sqlCategories].join() !== [...sqlToolCategories].join()) {
  errors.push('discovered_tools.category enum differs from integration_catalog.category enum.');
}
if ([...sqlEnum('risk_tier', 'discovered_tools')].sort().join() !== [...sqlEnum('risk_tier', 'discovered_workflows')].sort().join()) {
  errors.push('risk_tier enums differ between discovered_tools and discovered_workflows.');
}

// ---- Contracts -------------------------------------------------------------
const toolNames = new Set();
if (contracts) {
  const tools = contracts.tools || [];
  tools.forEach((t) => toolNames.add(t.name));
  if ((contracts.initialization_instructions || '').length > 512) errors.push('Server instructions exceed 512 characters.');
  const uiUris = new Set((contracts.ui_resources || []).map((r) => r.uri));
  // Tools that persist audit state must not claim readOnlyHint: true.
  const stateWriting = ['invite_workspace_member', 'generate_automation_handoff', 'start_or_resume_audit', 'ingest_agent_context', 'record_business_activity', 'start_connector_scan', 'get_export_upload_link',
    'get_next_interview_batch', 'submit_interview_answers', 'build_integration_roadmap'];
  let threadEntrypoints = 0;
  for (const t of tools) {
    const a = t.annotations || {};
    for (const k of ['readOnlyHint', 'destructiveHint', 'openWorldHint']) {
      if (typeof a[k] !== 'boolean') errors.push(`Tool ${t.name} missing boolean annotation ${k}.`);
    }
    if (stateWriting.includes(t.name) && a.readOnlyHint !== false) errors.push(`Tool ${t.name} persists state but has readOnlyHint !== false.`);
    if ('taskSupport' in t) errors.push(`Tool ${t.name} uses non-spec field taskSupport.`);
    const uri = t._meta?.ui?.resourceUri;
    if (uri && !uiUris.has(uri)) errors.push(`Tool ${t.name} links unknown UI resource ${uri}.`);
    if ((t._meta?.['openai/ui']?.entrypoints || []).some((e) => e.type === 'thread')) threadEntrypoints++;
    if (t.inputSchema?.type !== 'object' || t.outputSchema?.type !== 'object') errors.push(`Tool ${t.name} schemas must be type object.`);
    const prov = t.inputSchema?.properties?.providers?.items?.enum;
    if (prov && [...prov].sort().join() !== [...sqlProviders].sort().join()) {
      errors.push(`Tool ${t.name} provider enum does not match connector_grants.provider in SQL.`);
    }
  }
  if (threadEntrypoints !== 1) errors.push(`Expected exactly 1 tool with _meta["openai/ui"] thread entrypoint, found ${threadEntrypoints}.`);
  for (const r of contracts.ui_resources || []) {
    for (const n of r.linked_tools || []) if (!toolNames.has(n)) errors.push(`UI resource links unknown tool ${n}.`);
  }
}

// ---- plugin.json -----------------------------------------------------------
function checkRelPath(label, p, dir = 'plugin-chatgpt') {
  if (typeof p !== 'string' || !p.startsWith('./')) { errors.push(`${label} must be a ./ relative path.`); return null; }
  const full = P(dir, p);
  if (!fs.existsSync(full)) { errors.push(`${label} points to missing file ${p}.`); return null; }
  return full;
}
function pngSize(file) {
  const b = fs.readFileSync(file);
  if (b.length < 24 || b.toString('ascii', 1, 4) !== 'PNG') return null;
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), bytes: b.length };
}
if (plugin) {
  if (plugin.$schema !== 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json') errors.push('plugin.json $schema must be the Agent Plugins 1.0.0 plugin schema URL.');
  if (!/^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(plugin.name || '') || plugin.name.length > 64) errors.push('plugin.json name fails the Agent Plugins name pattern.');
  const allowedRoot = new Set(['$schema', 'name', 'version', 'description', 'homepage', 'repository', 'license', 'author', 'keywords', 'extensions']);
  for (const k of Object.keys(plugin)) if (!allowedRoot.has(k)) errors.push(`plugin.json root has unknown property "${k}".`);
  if ((plugin.keywords || []).length > 25) errors.push('plugin.json keywords exceed 25.');
  const oa = plugin.extensions?.['com.openai'] || {};
  if (oa.apps || oa.hooks) errors.push('plugin.json must not reference apps or hooks for public submission.');
  const i = oa.interface || {};
  const req = { displayName: 30, shortDescription: 30, longDescription: 4000, developerName: 80, category: 200 };
  for (const [k, max] of Object.entries(req)) {
    if (typeof i[k] !== 'string' || !i[k].trim()) errors.push(`interface.${k} is required.`);
    else if (i[k].length > max) errors.push(`interface.${k} exceeds ${max} characters (${i[k].length}).`);
  }
  for (const k of ['websiteURL', 'supportURL', 'privacyPolicyURL', 'termsOfServiceURL']) {
    if (!isHttps(i[k])) errors.push(`interface.${k} must be an HTTPS URL (required for MCP review).`);
    else if (/yourdomain\.com/.test(i[k])) warnings.push(`interface.${k} is still a placeholder.`);
  }
  const dp = i.defaultPrompt || [];
  if (dp.length > 3 || new Set(dp).size !== dp.length || dp.some((s) => s.length > 128)) errors.push('interface.defaultPrompt: up to 3 unique strings of <= 128 chars.');
  const logo = checkRelPath('interface.logo', i.logo);
  if (logo) {
    const s = pngSize(logo);
    if (!s) errors.push('interface.logo must be a PNG (validator only inspects PNG).');
    else if (s.w !== s.h || s.w < 48 || s.w > 4096 || s.bytes > 5 * 1024 * 1024) errors.push(`interface.logo must be square, 48-4096px, <= 5 MiB (got ${s.w}x${s.h}).`);
  }
  const rv = oa.review || {};
  if (!isHttps(rv.demo_recording_url)) errors.push('review.demo_recording_url must be an HTTPS URL.');
  else if (/yourdomain\.com/.test(rv.demo_recording_url)) warnings.push('review.demo_recording_url is still a placeholder.');
  const pos = rv.test_cases?.positive || [];
  const neg = rv.test_cases?.negative || [];
  if (pos.length !== 5) errors.push(`review.test_cases.positive must have exactly 5 cases (has ${pos.length}).`);
  if (neg.length !== 3) errors.push(`review.test_cases.negative must have exactly 3 cases (has ${neg.length}).`);
  pos.forEach((c, n) => {
    for (const k of ['description', 'prompt', 'tools_triggered', 'expected_behavior']) if (!c[k]) errors.push(`positive test case ${n + 1} missing ${k}.`);
    for (const t of String(c.tools_triggered || '').split(',').map((s) => s.trim()).filter(Boolean)) {
      if (!toolNames.has(t)) errors.push(`positive test case ${n + 1} names unknown tool ${t}.`);
    }
  });
  neg.forEach((c, n) => { for (const k of ['description', 'prompt']) if (!c[k]) errors.push(`negative test case ${n + 1} missing ${k}.`); });
}
if (fs.existsSync(P('plugin-chatgpt/hooks')) || fs.existsSync(P('plugin-chatgpt/.app.json'))) {
  errors.push('plugin-chatgpt must not contain hooks/ or .app.json for public submission.');
}

// ---- mcp.json --------------------------------------------------------------
if (mcp) {
  if (mcp.$schema !== 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json') errors.push('mcp.json $schema must be the Agent Plugins 1.0.0 mcp schema URL.');
  const servers = Object.entries(mcp.mcpServers || {});
  if (servers.length !== 1) errors.push(`mcp.json must declare exactly 1 server, found ${servers.length}.`);
  for (const [name, s] of servers) {
    if (s.type !== 'streamable-http') errors.push(`Server ${name} type must be "streamable-http".`);
    if (!isHttps(s.url)) errors.push(`Server ${name} url must be HTTPS.`);
    else if (/yourdomain\.com/.test(s.url)) warnings.push(`Server ${name} url is still a placeholder.`);
    if (s.headers && Object.keys(s.headers).length) errors.push(`Server ${name} must not set headers for public submission.`);
    const auth = s.extensions?.['com.openai']?.auth;
    if (!auth || !['none', 'oauth', 'mixed'].includes(auth.type)) errors.push(`Server ${name} auth.type must be none, oauth or mixed (portal has no API-key flow).`);
    const c = auth?.client;
    if (c) {
      if (!['provided', 'dcr', 'cimd'].includes(c.mode)) errors.push(`Server ${name} auth.client.mode invalid.`);
      if (c.mode !== 'provided' && c.clientId) errors.push(`Server ${name}: clientId only allowed with mode "provided".`);
    }
    if (/clientSecret|client_secret"/.test(JSON.stringify(s))) errors.push(`Server ${name} must not contain a client secret.`);
  }
}

// ---- Catalog ---------------------------------------------------------------
if (Array.isArray(catalog)) {
  const slugs = new Set();
  let unverified = 0;
  for (const e of catalog) {
    if (!e.slug || slugs.has(e.slug)) errors.push(`Duplicate or missing catalog slug: ${e.slug}`);
    slugs.add(e.slug);
    if (!Array.isArray(e.vendor_domains) || e.vendor_domains.length === 0) errors.push(`Catalog "${e.slug}" needs vendor_domains.`);
    if (!e.recommended_guardrail) errors.push(`Catalog "${e.slug}" missing recommended_guardrail.`);
    if (!sqlCategories.has(e.category)) errors.push(`Catalog "${e.slug}" category "${e.category}" not in SQL enum.`);
    if (!sqlAuthTypes.has(e.api_auth_type)) errors.push(`Catalog "${e.slug}" api_auth_type "${e.api_auth_type}" not in SQL enum.`);
    if (e.official_mcp_url && !isHttps(e.official_mcp_url)) errors.push(`Catalog "${e.slug}" official_mcp_url must be HTTPS.`);
    if (!('verified_at' in e)) errors.push(`Catalog "${e.slug}" missing verified_at (null until checked).`);
    else if (!e.verified_at) unverified++;
  }
  for (const p of sqlProviders) if (!slugs.has(p)) errors.push(`Connector provider "${p}" has no catalog entry with the same slug.`);
  if (unverified) warnings.push(`${unverified}/${catalog.length} catalog entries not yet verified against vendor docs.`);
  console.log(`Checked ${catalog.length} integration catalog entries.`);
}

// ---- Skill -----------------------------------------------------------------
for (const m of skill.matchAll(/`([a-z_]+)`/g)) {
  const n = m[1];
  if (/^(start|ingest|record|get|submit|build|open)_/.test(n) && !toolNames.has(n)) errors.push(`SKILL.md references unknown tool ${n}.`);
}
for (const m of skill.matchAll(/`(references\/[^`]+)`/g)) {
  if (!fs.existsSync(P('plugin-chatgpt/skills/workspace-audit', m[1]))) errors.push(`SKILL.md references missing file ${m[1]}.`);
}

for (const w of warnings) console.warn('WARN', w);
if (errors.length) {
  console.error(`Starter pack validation FAILED (${errors.length} errors):`);
  for (const e of errors) console.error(' -', e);
  process.exit(1);
}
console.log(`Starter pack validation PASSED (${warnings.length} warnings).`);
