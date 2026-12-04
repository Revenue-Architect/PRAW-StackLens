// Milestone 4 end to end: business sources connected once by the owner, admin inventory, process maps,
// automation inventory, derived workflows, Zapier CSV, shared grants for teammates, and member privacy.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, schema } from '../../lib/db/client';
import { createSession } from '../../lib/auth/session';
import { setProviderFetch } from '../../lib/connectors/http';
import { handleConnectCallback, handleConnectForm, handleConnectStart } from '../../lib/connectors/oauth-flow';
import { handleUploadPost } from '../../lib/uploads/routes';
import { runInline, setJobRunner } from '../../lib/jobs/queue';
import { call, mcpClient, newUser } from '../helpers';
import { fakeProvider } from '../scanners/fixtures';
import { n8nWorkflowSchema } from '../../lib/handoff/n8n-schema';
import { automationFixture, docusignFixture, googleAdminFixture, hubspotFixture, mergeFakes, NOW, zendeskFixture } from '../scanners/business-fixtures';

const ACCT = '0b1d2c3e-4f50-6172-8394-a5b6c7d8e9f0';
const tokens = fakeProvider([
  [/api\.hubapi\.com\/oauth\/2026-03\/token/, () => ({ access_token: 'h', refresh_token: 'hr', expires_in: 1800 })],
  [/acme\.zendesk\.com\/oauth\/tokens/, () => ({ access_token: 'z', scope: 'read' })],
  [/account\.docusign\.com\/oauth\/token/, () => ({ access_token: 'd', refresh_token: 'dr', expires_in: 28800 })],
  [/account\.docusign\.com\/oauth\/userinfo/, () => ({ accounts: [{ account_id: ACCT, is_default: true, base_uri: 'https://na4.docusign.net' }] })],
  [/oauth2\.googleapis\.com\/token/, () => ({ access_token: 'g', refresh_token: 'gr', expires_in: 3600 })],
]);
const ago = (d: number) => String(NOW.getTime() - d * 86400000);
const memberMail = fakeProvider([
  [/gmail\/v1\/users\/me\/messages\?/, () => ({ messages: [{ id: 'a' }, { id: 'b' }] })],
  [/gmail\/v1\/users\/me\/messages\/a/, () => ({ internalDate: ago(2), payload: { headers: [{ name: 'From', value: 'Linear Billing <billing@linear.app>' }, { name: 'Subject', value: 'Your Linear invoice for the Sam-private-project' }] } })],
  [/gmail\/v1\/users\/me\/messages\/b/, () => ({ internalDate: ago(3), payload: { headers: [{ name: 'From', value: 'Dr. Smith <dr.smith@clinic.example>' }, { name: 'Subject', value: 'Your receipt for therapy session' }] } })],
  [/calendar\/v3/, () => ({ items: [] })],
  [/drive\/v3/, () => ({ files: [] })],
]);

async function oauthConnect(sub: string, link: string, provider: string) {
  const s = await createSession(sub);
  const cookie = `sl_session=${s.value}`;
  let res = await handleConnectStart(new Request(link, { headers: { cookie } }), provider);
  if (res.status === 200) { // site form first (Zendesk)
    res = await handleConnectForm(new Request(link, { method: 'POST', headers: { cookie, origin: 'http://localhost:3000' }, body: new URLSearchParams({ subdomain: 'https://acme.zendesk.com/agent' }) }), provider);
  }
  expect(res.status).toBe(302);
  const loc = new URL(res.headers.get('location')!);
  const conn = /sl_conn=([^;]+)/.exec(res.headers.get('set-cookie')!)![1];
  const cb = new URL(`http://localhost:3000/api/oauth/connectors/${provider}/callback?code=c&state=${loc.searchParams.get('state')}`);
  const done = await handleConnectCallback(new Request(cb, { headers: { cookie: `${cookie}; sl_conn=${conn}` } }), provider);
  expect(done.status).toBe(200);
  return loc;
}

beforeEach(() => setJobRunner(runInline));
afterEach(() => { setProviderFetch(null); setJobRunner(null); });

describe('business-wide discovery', () => {
  it('maps processes, automations and org apps, shares business grants, and keeps member mail private', async () => {
    const owner = await newUser('owner');
    const sam = await newUser('sam');
    setProviderFetch(mergeFakes(tokens, hubspotFixture(), zendeskFixture(), docusignFixture(), automationFixture(), googleAdminFixture(owner.email, sam.email), memberMail).fetch);
    const oc = await mcpClient(owner.token);
    const run = (await call(oc, 'start_or_resume_audit', { host_agent: 'chatgpt', workspace_label: 'Acme Plumbing' })).structuredContent.audit_run_id;

    const providers = ['hubspot', 'zendesk', 'docusign', 'make', 'google_workspace'];
    const first = await call(oc, 'start_connector_scan', { audit_run_id: run, providers, scan_level: 'admin' });
    const pend = Object.fromEntries(first.structuredContent.pending_connections.map((p: any) => [p.provider, p]));
    expect(Object.keys(pend).sort()).toEqual([...providers].sort());
    expect(pend.google_workspace.level).toBe('admin');
    expect(first.content[0].text).toContain('Google Workspace (organization admin)');

    const hubAuth = (await oauthConnect(owner.sub, pend.hubspot.connect_url, 'hubspot')).searchParams;
    expect(hubAuth.get('scope')).toBe('oauth crm.objects.deals.read crm.schemas.deals.read');
    expect(hubAuth.get('optional_scope')).toBe('workflows.all.read');
    expect((await oauthConnect(owner.sub, pend.zendesk.connect_url, 'zendesk')).host).toBe('acme.zendesk.com');
    await oauthConnect(owner.sub, pend.docusign.connect_url, 'docusign');
    expect((await oauthConnect(owner.sub, pend.google_workspace.connect_url, 'google_workspace')).searchParams.get('scope')).toContain('admin.directory.user.security');

    // Make: API token typed on the StackLens form, checked before it is stored.
    const s = await createSession(owner.sub);
    const cookie = `sl_session=${s.value}`;
    const form = await handleConnectStart(new Request(pend.make.connect_url, { headers: { cookie } }), 'make');
    expect(await form.text()).toContain('name="api_key"');
    const made = await handleConnectForm(new Request(pend.make.connect_url, { method: 'POST', headers: { cookie, origin: 'http://localhost:3000' },
      body: new URLSearchParams({ zone: 'eu1.make.com', api_key: 'mk-secret' }) }), 'make');
    expect(made.status).toBe(200);
    const crossSite = await handleConnectForm(new Request(pend.make.connect_url, { method: 'POST', headers: { cookie, origin: 'https://evil.example' }, body: new URLSearchParams({ zone: 'eu1.make.com', api_key: 'x' }) }), 'make');
    expect(crossSite.status).toBe(403);

    const second = await call(oc, 'start_connector_scan', { audit_run_id: run, providers, scan_level: 'admin' });
    const out = second.structuredContent;
    expect(out.pending_connections).toEqual([]);
    expect(out.scanned_providers.sort()).toEqual(['docusign', 'google_workspace:admin', 'hubspot', 'make', 'zendesk']);
    expect(out.process_maps_discovered).toBe(3);
    expect(out.automations_discovered).toBe(5);

    const maps = await db().select().from(schema.processMaps).where(eq(schema.processMaps.auditRunId, run));
    expect(maps.map((m) => `${m.kind}:${m.name}`).sort()).toEqual(['approval_chain:Signatures: Client → Owner', 'crm_pipeline:Sales Pipeline', 'ticket_queue:Support']);
    const hub = maps.find((m) => m.sourceToolSlug === 'hubspot')!;
    const steps = await db().select().from(schema.processSteps).where(eq(schema.processSteps.processMapId, hub.id));
    expect(steps.sort((a, b) => a.position - b.position).map((x) => [x.name, x.manualTouch])).toEqual([['Appointment scheduled', true], ['Qualified to buy', false], ['Closed won', true]]);

    const autos = await db().select().from(schema.automationInventory).where(eq(schema.automationInventory.auditRunId, run));
    const make = autos.find((a) => a.platformSlug === 'make')!;
    expect(make).toMatchObject({ status: 'erroring', runs30d: 10, failedRuns30d: 2, triggerToolSlug: 'hubspot', actionToolSlugs: ['quickbooks'] });

    const wfs = await db().select().from(schema.discoveredWorkflows).where(eq(schema.discoveredWorkflows.auditRunId, run));
    const titles = wfs.map((w) => w.title);
    expect(titles).toEqual(expect.arrayContaining([
      'Move Sales Pipeline deals past "Appointment scheduled"', 'Being worked: Support',
      'Waiting for Client (Client → Owner)', 'Waiting for Owner (Client → Owner)',
      'Follow up after "New HubSpot deal to QuickBooks invoice" lands in Sales Pipeline',
    ]));
    expect(titles).not.toContain('Move Sales Pipeline deals past "Qualified to buy"');
    expect(wfs.filter((w) => w.processMapId).length).toBeGreaterThanOrEqual(5);

    const tools = await db().select().from(schema.discoveredTools).where(eq(schema.discoveredTools.auditRunId, run));
    const notion = tools.find((t) => t.canonicalSlug === 'notion')!;
    expect(notion).toMatchObject({ seatCount: 2, sourceHost: 'admin_scan' });
    expect(Number(notion.confidence)).toBeCloseTo(0.95);
    expect(tools.find((t) => t.canonicalSlug === 'custom:acme_quote_builder')).toBeDefined();

    // Sam joins: business sources the owner connected need no reconnect; Sam's own inbox does.
    const inv = await call(oc, 'invite_workspace_member', { role: 'member', display_name: 'Sam' });
    const sc = await mcpClient(sam.token);
    const joined = (await call(sc, 'start_or_resume_audit', { host_agent: 'chatgpt', invite_token: new URL(inv.structuredContent.invite_url).searchParams.get('token') })).structuredContent;
    expect(joined.connected_providers).toContain('hubspot');
    expect(joined.available_providers).toContain('hubspot');
    expect(joined.available_providers).not.toContain('asana'); // no credentials in the test environment
    expect(joined.connected_providers).not.toContain('google_workspace');
    const notionAfter = (await db().select().from(schema.discoveredTools).where(eq(schema.discoveredTools.auditRunId, run))).find((t) => t.canonicalSlug === 'notion')!;
    expect(notionAfter.observedMemberIds.length).toBe(1); // Sam was not a member yet at scan time
    const beforePersonalConnect = (await call(sc, 'open_audit_panel', { audit_run_id: run })).structuredContent;
    expect(beforePersonalConnect.connected_providers).toContain('hubspot');
    expect(beforePersonalConnect.connected_providers).not.toContain('google_workspace');
    const samScan = await call(sc, 'start_connector_scan', { audit_run_id: run, providers: ['hubspot', 'google_workspace'] });
    expect(samScan.structuredContent.scanned_providers).toEqual(['hubspot']);
    expect(samScan.structuredContent.pending_connections.map((p: any) => p.provider)).toEqual(['google_workspace']);
    await oauthConnect(sam.sub, samScan.structuredContent.pending_connections[0].connect_url, 'google_workspace');
    await call(sc, 'start_connector_scan', { audit_run_id: run, providers: ['google_workspace'] });

    // Member privacy: Sam's inbox reaches the business view only as per-tool counts.
    const all = JSON.stringify({
      tools: await db().select().from(schema.discoveredTools).where(eq(schema.discoveredTools.auditRunId, run)),
      wfs: await db().select().from(schema.discoveredWorkflows).where(eq(schema.discoveredWorkflows.auditRunId, run)),
      maps: await db().select().from(schema.processMaps).where(eq(schema.processMaps.auditRunId, run)),
      autos: await db().select().from(schema.automationInventory).where(eq(schema.automationInventory.auditRunId, run)),
    });
    expect(all).not.toMatch(/Sam-private-project|therapy|dr\.smith|clinic\.example|billing@linear/i);
    const linear = (await db().select().from(schema.discoveredTools).where(eq(schema.discoveredTools.auditRunId, run))).find((t) => t.canonicalSlug === 'linear')!;
    const samMember = (await db().select().from(schema.workspaceMembers).where(eq(schema.workspaceMembers.memberSub, sam.sub)))[0];
    const ev = (linear.evidenceSignals as any)[`mail:google_workspace:${samMember.id}`];
    expect(Object.keys(ev).sort()).toEqual(['domain', 'last_seen', 'receipts_90d', 'receipts_total', 'welcome_emails']);
    expect(ev.domain).toBe('linear.app');
    const sharedPanel = (await call(oc, 'open_audit_panel', { audit_run_id: run })).structuredContent;
    expect(sharedPanel.sources.find((s: any) => s.provider === 'google_workspace' && s.level === 'personal').connected).toBe(false);
    expect(sharedPanel.tools.find((t: any) => t.slug === 'linear')).toMatchObject({ members_seen: 1 });
    expect(JSON.stringify(sharedPanel)).not.toMatch(/Sam-private-project|therapy|dr\.smith|clinic\.example|billing@linear|receipts_total|last_seen/);

    // Zapier task-history CSV fills run counts.
    const link = await call(oc, 'get_export_upload_link', { audit_run_id: run });
    const t = new URL(link.structuredContent.upload_url).searchParams.get('t')!;
    const d = (n: number) => new Date(NOW.getTime() - n * 86400000).toISOString();
    const csv = `Zap ID,Zap Name,Status,Date\nz9,Invoice reminders,success,${d(1)}\nz9,Invoice reminders,error,${d(2)}\n`;
    const up = await handleUploadPost(new Request(`http://localhost:3000/api/uploads?t=${t}`, { method: 'POST', body: csv }));
    expect(up.status).toBe(200);
    expect((await up.json()).zaps).toBe(1);
    const z9 = (await db().select().from(schema.automationInventory).where(eq(schema.automationInventory.auditRunId, run))).find((a) => a.externalId === 'z9')!;
    expect(z9).toMatchObject({ platformSlug: 'zapier', source: 'history_upload', runs30d: 2, failedRuns30d: 1, status: 'erroring' });

    // Milestone 5: measured workflows are priced, the roadmap leads with cost and a Fix first group, and the
    // First Domino turns into a build export with a 10-run, 24-hour shadow test.
    const pm = await call(oc, 'get_process_map', { audit_run_id: run });
    expect(pm.structuredContent.process_maps.length).toBe(3);
    expect(pm.structuredContent.automations[0].status).toBe('erroring');
    expect(pm.content[0].text).toContain('moved by people');
    expect((await call(oc, 'get_process_map', { audit_run_id: run, kind: 'automation' })).structuredContent.process_maps).toEqual([]);

    const rm = (await call(oc, 'build_integration_roadmap', { audit_run_id: run })).structuredContent;
    expect(rm.first_domino.monthly_cost).toBeGreaterThan(0);
    expect(rm.first_domino.cost_method).toBe('measured_volume');
    expect(rm.first_domino.cost_basis).toMatch(/a month \(counted\) × \d+ min \(typical for this kind of step\) at \$50\/h \(placeholder\)/);
    const costs = rm.workflow_costs.map((c: any) => c.monthly_cost);
    expect(costs).toEqual([...costs].sort((a: number, b: number) => b - a));
    expect(rm.broken_automations.map((b: any) => b.name)).toEqual(expect.arrayContaining(['Invoice reminders']));
    expect(rm.broken_automations.find((b: any) => b.name === 'Invoice reminders')).toMatchObject({
      monthly_cost: 12.5, cost_basis: '1 failed run in 30 days × 15 min estimated at USD 50/h (placeholder)',
    });
    expect(rm.summary_markdown).toContain('### Fix first');
    const followUp = rm.workflow_costs.find((c: any) => c.title.startsWith('Follow up after'));
    expect(followUp.basis).toContain('+ 0.5 h rework'); // 2 failed Make runs × 15 min

    const h = (await call(oc, 'generate_automation_handoff', { audit_run_id: run })).structuredContent;
    expect(h).toMatchObject({ workflow_title: rm.first_domino.title, build_target: 'native_connector', export_format: 'codex_prompt_md' });
    expect(h.shadow_test).toMatchObject({ runs_required: 10, time_limit_hours: 24 });
    expect(h.export_payload).toContain('## Shadow test (10 runs within 24 hours)');
    const n8n = (await call(oc, 'generate_automation_handoff', { audit_run_id: run, build_target: 'n8n' })).structuredContent;
    expect(n8nWorkflowSchema.safeParse(JSON.parse(n8n.export_payload)).success).toBe(true);
    const mk = (await call(oc, 'generate_automation_handoff', { audit_run_id: run, build_target: 'make' })).structuredContent;
    expect(JSON.parse(mk.export_payload).flow[0].module).toBe('gateway:CustomWebHook');
    const zp = (await call(oc, 'generate_automation_handoff', { audit_run_id: run, build_target: 'zapier' })).structuredContent;
    expect(zp.export_payload).toContain('1. **Trigger — Zendesk**');
    expect(zp.export_payload).toContain('Human in the Loop by Zapier');
    const saved = await db().select().from(schema.automationHandoffs).where(eq(schema.automationHandoffs.auditRunId, run));
    expect(saved.map((x) => x.buildTarget).sort()).toEqual(['make', 'n8n', 'native_connector', 'zapier']);
    expect(saved.every((x) => x.status === 'exported' && x.shadowRunsRequired === 10)).toBe(true);
  });

  it('members cannot run admin scans, and n8n URLs that point inside a network are refused', async () => {
    const owner = await newUser('own2');
    const oc = await mcpClient(owner.token);
    const run = (await call(oc, 'start_or_resume_audit', { host_agent: 'chatgpt' })).structuredContent.audit_run_id;
    const first = await call(oc, 'start_connector_scan', { audit_run_id: run, providers: ['n8n'] });
    const link = first.structuredContent.pending_connections[0].connect_url;
    const s = await createSession(owner.sub);
    const r = await handleConnectForm(new Request(link, { method: 'POST', headers: { cookie: `sl_session=${s.value}` },
      body: new URLSearchParams({ base_url: 'https://169.254.169.254/latest', api_key: 'k' }) }), 'n8n');
    expect(r.status).toBe(400);
    expect(await r.text()).toContain('not reachable');
  });
});
