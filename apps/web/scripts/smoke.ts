// Live smoke test against a running server: real HTTP OAuth (DCR + PKCE + consent) then a text-only audit over MCP 2026-07-28.
// Usage: BASE=http://localhost:3000 pnpm smoke   (server must run with AUTH_MODE=dev)
import { createHash, randomBytes } from 'node:crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const BASE = process.env.BASE ?? 'http://localhost:3000';
const REDIRECT = 'http://127.0.0.1:8976/callback';
const ok = (cond: unknown, msg: string) => { if (!cond) throw new Error(`FAIL: ${msg}`); console.log(`ok  ${msg}`); };

const unauth = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
ok(unauth.status === 401 && unauth.headers.get('www-authenticate')?.includes('resource_metadata='), '401 + resource_metadata challenge');
const prm = await (await fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`)).json();
const asm = await (await fetch(`${BASE}/.well-known/oauth-authorization-server`)).json();
ok(prm.resource === `${BASE}/mcp` && asm.client_id_metadata_document_supported, 'discovery metadata');
ok((await fetch(`${BASE}/mcp`)).status === 405, 'GET /mcp is 405');
ok((await fetch(`${BASE}/mcp`, { method: 'POST', headers: { origin: 'https://evil.example' } })).status === 403, 'untrusted Origin is 403');

const reg = await (await fetch(asm.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ client_name: 'Smoke', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] }) })).json();
const verifier = randomBytes(32).toString('base64url');
const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: REDIRECT, state: 's1', resource: prm.resource,
  code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', scope: 'stacklens.audit' });
const a1 = await fetch(`${asm.authorization_endpoint}?${q}`, { redirect: 'manual' });
const signinPath = a1.headers.get('location')!;
const returnTo = new URL(signinPath, BASE).searchParams.get('return_to')!;
const form = new URLSearchParams({ email: `smoke-${Date.now()}@example.com`, name: 'Smoke', return_to: returnTo });
const s = await fetch(`${BASE}/api/auth/dev-signin`, { method: 'POST', body: form, redirect: 'manual' });
const cookie = s.headers.get('set-cookie')!.split(';')[0];
const consent = await (await fetch(new URL(s.headers.get('location')!, BASE), { headers: { cookie } })).text();
const pick = (n: string) => new RegExp(`name="${n}" value="([^"]+)"`).exec(consent)![1].replace(/&amp;/g, '&');
const allow = await fetch(asm.authorization_endpoint, { method: 'POST', redirect: 'manual', headers: { cookie },
  body: new URLSearchParams({ q: pick('q'), csrf: pick('csrf'), decision: 'allow' }) });
const cb = new URL(allow.headers.get('location')!);
ok(cb.searchParams.get('iss') === asm.issuer && cb.searchParams.get('code'), 'authorization response carries code and iss');
const tok = await (await fetch(asm.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type: 'authorization_code', client_id: reg.client_id, code: cb.searchParams.get('code')!, redirect_uri: REDIRECT, code_verifier: verifier, resource: prm.resource }) })).json();
ok(tok.access_token && tok.refresh_token, 'token exchange');

const client = new Client({ name: 'smoke', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } } as any);
await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${tok.access_token}` } } }));
ok(client.getNegotiatedProtocolVersion() === '2026-07-28' && client.getInstructions(), 'server/discover: 2026-07-28 + instructions');
const call = async (name: string, args: Record<string, unknown>) => {
  const r: any = await client.callTool({ name, arguments: args });
  if (r.isError) throw new Error(`${name}: ${r.content[0].text}`);
  return r;
};
const start = await call('start_or_resume_audit', { host_agent: 'chatgpt', workspace_label: 'Smoke Co' });
const runId = start.structuredContent.audit_run_id;
await call('ingest_agent_context', { audit_run_id: runId, role_summary: 'Owner', known_tools: ['QuickBooks', 'HubSpot', 'Gmail'], recurring_prompts: ['Chase overdue QuickBooks invoices'] });
let asked = 0;
for (let i = 0; i < 8; i++) {
  const b = (await call('get_next_interview_batch', { audit_run_id: runId })).structuredContent;
  asked = b.questions_asked;
  if (b.status === 'ready_for_roadmap') break;
  const answers = b.questions.map((qq: any) => ({ question_number: qq.question_number, question_key: qq.question_key, value: sample(qq) }));
  await call('submit_interview_answers', { audit_run_id: runId, answers });
}
ok(asked <= 10, `interview finished within the cap (${asked}/10)`);
const road = await call('build_integration_roadmap', { audit_run_id: runId });
ok(road.structuredContent.first_domino?.title, `roadmap First Domino: ${road.structuredContent.first_domino?.title}`);
console.log('\n' + road.content[0].text);

function sample(qq: any): unknown {
  const e = (p: string[]) => p.reduce((n: any, k) => n?.[k], qq.answer_schema)?.enum ?? [];
  const wf = e(['properties', 'items', 'items', 'properties', 'workflow_key']);
  switch (qq.question_key) {
    case 'confirm_stack': return { in_use: e(['properties', 'in_use', 'items']) };
    case 'missing_tools': return { tools: ['Google Sheets'] };
    case 'seat_counts': return { seats: Object.fromEntries(qq.answer_schema['x-keys'].map((k: string) => [k, 3])) };
    case 'confirm_workflows': return { real: e(['properties', 'real', 'items']) };
    case 'biggest_manual_work': return { items: [{ title: 'Enter supplier bills', tools: ['QuickBooks'], frequency: 'weekly' }] };
    case 'handoffs': return { items: [{ from_tool: 'HubSpot', to_tool: 'QuickBooks', what_moves: 'new customers' }] };
    case 'workflow_economics': return { items: wf.slice(0, 3).map((k: string) => ({ workflow_key: k, runs_per_week: 8, minutes_per_run: 15, pain: 4 })) };
    case 'hourly_rate': return { hourly_rate: 55 };
    case 'rework': return { items: [{ workflow_key: wf[0], fixes_per_month: 2, minutes_per_fix: 20 }] };
    case 'risk_tiers': return { tiers: Object.fromEntries(qq.answer_schema['x-keys'].map((k: string) => [k, 'human_approval'])) };
    case 'data_rules': return { handles_personal_data: true, regulations: ['pipeda'] };
    case 'approvers': return { approver: 'Owner' };
    case 'delivery_surface': return { surface: 'chatgpt' };
    case 'first_domino': return { workflow_key: e(['properties', 'workflow_key'])[0] };
    case 'success_metric': return { metric: 'hours_saved' };
  }
}
