// Connector OAuth + scans over real MCP calls, with providers faked at the fetch layer.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db, schema } from '../../lib/db/client';
import { createSession } from '../../lib/auth/session';
import { setProviderFetch } from '../../lib/connectors/http';
import { handleConnectCallback, handleConnectStart } from '../../lib/connectors/oauth-flow';
import { accessFor, findGrant, saveGrant } from '../../lib/connectors/grants';
import { resolveMember } from '../../lib/audit/members';
import { runInline, setJobRunner } from '../../lib/jobs/queue';
import { call, mcpClient, newUser, rawRpc } from '../helpers';
import { fakeProvider } from '../scanners/fixtures';

const now = Date.now();
const ago = (d: number) => String(now - d * 86400000);

function providers() {
  const mail: Record<string, [string, string, string]> = {
    a: [ago(3), 'Slack <feedback@slack.com>', 'Your Slack invoice for November'],
    b: [ago(33), 'Slack <feedback@slack.com>', 'Your Slack invoice for October'],
    c: [ago(10), 'Notion via Stripe <invoice@stripe.com>', 'Your receipt from Notion Labs, Inc. #77'],
    d: [ago(11), 'Jane <jane@client.com>', 'Re: kitchen quote'],
  };
  return fakeProvider([
    [/oauth2\.googleapis\.com\/token/, () => ({ access_token: 'g-access', refresh_token: 'g-refresh', expires_in: 3600, scope: 'https://www.googleapis.com/auth/gmail.metadata https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/drive.metadata.readonly' })],
    [/oauth\.platform\.intuit\.com/, (_u, init) => {
      if (!String((init?.headers as any)?.authorization ?? '').startsWith('Basic ')) return new Response('{}', { status: 401 });
      return { access_token: 'q-access', refresh_token: 'q-refresh', expires_in: 3600 };
    }],
    [/gmail\/v1\/users\/me\/messages\?/, () => ({ messages: Object.keys(mail).map((id) => ({ id })) })],
    [/gmail\/v1\/users\/me\/messages\/\w/, (u) => {
      const [t, from, subject] = mail[/messages\/(\w)\?/.exec(u)![1]];
      return { internalDate: t, payload: { headers: [{ name: 'From', value: from }, { name: 'Subject', value: subject }] } };
    }],
    [/calendar\/v3/, () => ({ items: [{ summary: 'Weekly HubSpot pipeline review', recurrence: ['RRULE:FREQ=WEEKLY'] }] })],
    [/drive\/v3/, () => ({ files: [{ name: 'Invoice chasing tracker', mimeType: 'application/vnd.google-apps.spreadsheet' }] })],
    [/quickbooks\.api\.intuit\.com\/v3\/company\/4620816365\/query/, (u) => {
      const q = decodeURIComponent(u);
      if (q.includes('from Vendor')) return { QueryResponse: { Vendor: [{ DisplayName: 'HubSpot Inc' }, { DisplayName: 'Bob the Plumber' }] } };
      if (q.includes('from Bill')) return { QueryResponse: { Bill: [{ VendorRef: { name: 'HubSpot Inc' } }] } };
      return { QueryResponse: {} };
    }],
  ]);
}

/** Walks a connect link the way a browser would: sign-in gate, provider consent, callback. */
async function connect(sub: string, connectUrl: string, provider: string, extra: Record<string, string> = {}) {
  const anon = await handleConnectStart(new Request(connectUrl), provider);
  expect(anon.status).toBe(302);
  expect(anon.headers.get('location')).toMatch(/^\/signin\?return_to=%2Fapi%2Foauth%2Fconnectors%2F/);
  const s = await createSession(sub);
  const start = await handleConnectStart(new Request(connectUrl, { headers: { cookie: `sl_session=${s.value}` } }), provider);
  expect(start.status).toBe(302);
  const loc = new URL(start.headers.get('location')!);
  expect(loc.searchParams.get('code_challenge_method')).toBe('S256');
  const conn = /sl_conn=([^;]+)/.exec(start.headers.get('set-cookie')!)![1];
  const cb = new URL(`http://localhost:3000/api/oauth/connectors/${provider}/callback`);
  cb.searchParams.set('code', 'auth-code');
  cb.searchParams.set('state', loc.searchParams.get('state')!);
  for (const [k, v] of Object.entries(extra)) cb.searchParams.set(k, v);
  const done = await handleConnectCallback(new Request(cb, { headers: { cookie: `sl_session=${s.value}; sl_conn=${conn}` } }), provider);
  expect(done.status).toBe(200);
  return loc;
}

const P = '2026-07-28';
const meta = (caps: object) => ({ 'io.modelcontextprotocol/protocolVersion': P, 'io.modelcontextprotocol/clientInfo': { name: 'raw', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': caps });
async function rpc(token: string, id: number, method: string, params: Record<string, unknown>, caps: object = {}) {
  const name = (params.name ?? params.taskId) as string | undefined;
  const r = await rawRpc(token, { id, method, params: { ...params, _meta: meta(caps) } }, { 'mcp-protocol-version': P, ...(name ? { 'mcp-name': name } : {}) });
  const j: any = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}

beforeEach(() => setJobRunner(runInline));
afterEach(() => { setProviderFetch(null); setJobRunner(null); });

describe('start_connector_scan', () => {
  it('does not carry the old account refresh token into a replacement connection', async () => {
    const user = await newUser('reconnect');
    const { ctx } = await resolveMember(user.sub);
    const key = { workspaceId: ctx.workspaceId, memberId: ctx.memberId, provider: 'google_workspace', level: 'personal' } as const;
    await saveGrant({ ...key, scopes: [], tokens: { access_token: 'old', refresh_token: 'old-refresh' } });
    await saveGrant({ ...key, scopes: [], tokens: { access_token: 'new', expires_in: 1 } });
    const grant = await findGrant(key.workspaceId, key.memberId, key.provider, key.level);
    expect(grant?.refreshTokenEnc).toBeNull();
    await expect(accessFor(grant!)).rejects.toThrow('reconnect needed');
  });

  it('marks Google organization token inventory as app-enforced read-only', async () => {
    const user = await newUser('google-admin-scope');
    const { ctx } = await resolveMember(user.sub);
    const scopes = ['https://www.googleapis.com/auth/admin.directory.user.security'];
    await saveGrant({ workspaceId: ctx.workspaceId, memberId: ctx.memberId, provider: 'google_workspace', level: 'admin',
      scopes, tokens: { access_token: 'fixture' } });
    expect(await findGrant(ctx.workspaceId, ctx.memberId, 'google_workspace', 'admin')).toMatchObject({
      readOnlyEnforcedBy: 'app_allowlist', scopes,
    });
  });

  it('checks the connector callback session and current role before exchanging a code', async () => {
    const owner = await newUser('callback-owner');
    const other = await newUser('callback-other');
    const c = await mcpClient(owner.token);
    const run = (await call(c, 'start_or_resume_audit', { host_agent: 'chatgpt' })).structuredContent.audit_run_id;
    const scan = await call(c, 'start_connector_scan', { audit_run_id: run, providers: ['google_workspace'], scan_level: 'admin' });
    const { connect_url } = scan.structuredContent.pending_connections[0];
    const ownerSession = await createSession(owner.sub);
    const otherSession = await createSession(other.sub);
    const start = await handleConnectStart(new Request(connect_url, { headers: { cookie: `sl_session=${ownerSession.value}` } }), 'google_workspace');
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const conn = /sl_conn=([^;]+)/.exec(start.headers.get('set-cookie')!)![1];
    const callback = (session?: string) => handleConnectCallback(new Request(`http://localhost:3000/api/oauth/connectors/google_workspace/callback?code=test&state=${state}`, {
      headers: { cookie: `sl_conn=${conn}${session ? `; sl_session=${session}` : ''}` },
    }), 'google_workspace');
    setProviderFetch(async () => { throw new Error('Denied callbacks must not exchange a code'); });
    expect((await callback()).status).toBe(403);
    expect((await callback(otherSession.value)).status).toBe(403);
    await db().update(schema.workspaceMembers).set({ role: 'member' }).where(eq(schema.workspaceMembers.memberSub, owner.sub));
    expect((await callback(ownerSession.value)).status).toBe(403);
  });

  it('rejects an OAuth token response without an access token', async () => {
    const owner = await newUser('bad-token-response');
    const c = await mcpClient(owner.token);
    const run = (await call(c, 'start_or_resume_audit', { host_agent: 'chatgpt' })).structuredContent.audit_run_id;
    const scan = await call(c, 'start_connector_scan', { audit_run_id: run, providers: ['google_workspace'] });
    const { connect_url } = scan.structuredContent.pending_connections[0];
    const session = await createSession(owner.sub);
    const cookie = `sl_session=${session.value}`;
    const start = await handleConnectStart(new Request(connect_url, { headers: { cookie } }), 'google_workspace');
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const conn = /sl_conn=([^;]+)/.exec(start.headers.get('set-cookie')!)![1];
    setProviderFetch(async () => Response.json({ error: 'invalid_grant' }));
    const response = await handleConnectCallback(new Request(`http://localhost:3000/api/oauth/connectors/google_workspace/callback?code=test&state=${state}`, {
      headers: { cookie: `${cookie}; sl_conn=${conn}` },
    }), 'google_workspace');
    expect(response.status).toBe(502);
    expect(await response.text()).toContain('did not return an access token');
  });

  it('plain clients: returns connect links, then scans Google and QuickBooks after they connect', async () => {
    const fake = providers();
    setProviderFetch(fake.fetch);
    const u = await newUser('owner');
    const c = await mcpClient(u.token);
    const run = (await call(c, 'start_or_resume_audit', { host_agent: 'chatgpt' })).structuredContent.audit_run_id;

    const first = await call(c, 'start_connector_scan', { audit_run_id: run, providers: ['google_workspace', 'quickbooks', 'slack'] });
    const pend = first.structuredContent.pending_connections;
    expect(pend.map((p: any) => p.provider)).toEqual(['google_workspace', 'quickbooks']);
    expect(first.structuredContent.scanned_providers).toEqual([]);
    expect(first.structuredContent.warnings.join(' ')).toMatch(/slack scanning is not available yet/);
    expect(first.content[0].text).toContain(pend[0].connect_url);

    const g = await connect(u.sub, pend[0].connect_url, 'google_workspace');
    expect(g.origin + g.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(g.searchParams.get('scope')).toContain('gmail.metadata');
    expect(g.searchParams.get('access_type')).toBe('offline');
    const q = await connect(u.sub, pend[1].connect_url, 'quickbooks', { realmId: '4620816365' });
    expect(q.searchParams.get('scope')).toBe('com.intuit.quickbooks.accounting');

    const second = await call(c, 'start_connector_scan', { audit_run_id: run, providers: ['google_workspace', 'quickbooks'] });
    const out = second.structuredContent;
    expect(out.pending_connections).toEqual([]);
    expect(out.scanned_providers).toEqual(['google_workspace', 'quickbooks']);

    const tools = await db().select().from(schema.discoveredTools).where(eq(schema.discoveredTools.auditRunId, run));
    const by = Object.fromEntries(tools.map((t) => [t.canonicalSlug, t]));

    expect(Number(by.slack.confidence)).toBeCloseTo(0.9);
    expect(Number(by.notion.confidence)).toBeCloseTo(0.75);
    expect(Number(by.hubspot.confidence)).toBeCloseTo(0.95);
    expect(by.stripe).toBeUndefined();
    const evidence = JSON.stringify(tools.map((t) => t.evidenceSignals));
    expect(evidence).not.toMatch(/kitchen|jane|November|#77|feedback@/i);

    const wfs = await db().select().from(schema.discoveredWorkflows).where(eq(schema.discoveredWorkflows.auditRunId, run));
    expect(wfs.map((w) => w.title)).toEqual(expect.arrayContaining(['Weekly HubSpot pipeline review', 'Keep "Invoice chasing tracker" up to date']));
    // Tokens are stored encrypted, never in clear.
    const grants = await db().select().from(schema.connectorGrants).where(eq(schema.connectorGrants.grantedByMemberId, (await db().select().from(schema.workspaceMembers).where(eq(schema.workspaceMembers.memberSub, u.sub)))[0].id));
    expect(grants).toHaveLength(2);
    expect(Buffer.from(grants[0].accessTokenEnc).toString('latin1')).not.toMatch(/g-access|q-access/);
    expect(grants.find((x) => x.provider === 'quickbooks')!.readOnlyEnforcedBy).toBe('app_allowlist');
    // Gmail was listed without q.
    expect(fake.calls.filter((x) => x.includes('/messages?')).some((x) => /[?&]q=/.test(x))).toBe(false);
  });

  it('task-capable clients: the task waits for the connection and completes by itself after the callback', async () => {
    setProviderFetch(providers().fetch);
    const u = await newUser('tasks');
    const c = await mcpClient(u.token);
    const run = (await call(c, 'start_or_resume_audit', { host_agent: 'chatgpt' })).structuredContent.audit_run_id;
    const tasks = { extensions: { 'io.modelcontextprotocol/tasks': {} } };
    const created = await rpc(u.token, 1, 'tools/call', { name: 'start_connector_scan', arguments: { audit_run_id: run, providers: ['google_workspace'] } }, tasks);
    expect(created).toMatchObject({ resultType: 'task', status: 'input_required' });
    const url = created.inputRequests.connect_google_workspace.params.url;

    await connect(u.sub, url, 'google_workspace');
    const got = await rpc(u.token, 2, 'tasks/get', { taskId: created.taskId }, tasks);
    expect(got.status).toBe('completed');
    expect(got.result.structuredContent.scanned_providers).toEqual(['google_workspace']);
    expect(got.result.structuredContent.tools_discovered).toBeGreaterThanOrEqual(2);

    // Another user cannot read it.
    const other = await newUser('other');
    await call(await mcpClient(other.token), 'start_or_resume_audit', { host_agent: 'chatgpt' });
    await expect(rpc(other.token, 3, 'tasks/get', { taskId: created.taskId }, tasks)).rejects.toThrow(/Task not found/);
  });

  it('task-capable clients with everything connected: the scan is queued and completes', async () => {
    setProviderFetch(providers().fetch);
    const u = await newUser('queued');
    const c = await mcpClient(u.token);
    const run = (await call(c, 'start_or_resume_audit', { host_agent: 'chatgpt' })).structuredContent.audit_run_id;
    const plain = await call(c, 'start_connector_scan', { audit_run_id: run, providers: ['google_workspace'] });
    await connect(u.sub, plain.structuredContent.pending_connections[0].connect_url, 'google_workspace');
    const queued: any[] = [];
    setJobRunner(async (q, d) => { queued.push([q, d]); });
    const tasks = { extensions: { 'io.modelcontextprotocol/tasks': {} } };
    const created = await rpc(u.token, 1, 'tools/call', { name: 'start_connector_scan', arguments: { audit_run_id: run, providers: ['google_workspace'] } }, tasks);
    expect(created.status).toBe('working');
    expect(queued).toEqual([['connector-scan', { taskId: created.taskId }]]);
    await runInline('connector-scan', queued[0][1]);
    expect((await rpc(u.token, 2, 'tasks/get', { taskId: created.taskId }, tasks)).status).toBe('completed');
  });

  it('URL-elicitation clients: asks once with input_required, then returns the result on the retry', async () => {
    setProviderFetch(providers().fetch);
    const u = await newUser('mrtr');
    const c = await mcpClient(u.token);
    const run = (await call(c, 'start_or_resume_audit', { host_agent: 'chatgpt' })).structuredContent.audit_run_id;
    const caps = { elicitation: { url: {} } };
    const args = { audit_run_id: run, providers: ['google_workspace'] };
    const ask = await rpc(u.token, 1, 'tools/call', { name: 'start_connector_scan', arguments: args }, caps);
    expect(ask.resultType).toBe('input_required');
    expect(ask.inputRequests.connect_google_workspace.params.mode).toBe('url');
    await connect(u.sub, ask.inputRequests.connect_google_workspace.params.url, 'google_workspace');
    const done = await rpc(u.token, 2, 'tools/call', { name: 'start_connector_scan', arguments: args, requestState: ask.requestState,
      inputResponses: { connect_google_workspace: { action: 'accept' } } }, caps);
    expect(done.resultType).toBe('complete');
    expect(done.structuredContent.scanned_providers).toEqual(['google_workspace']);
    // A forged requestState is ignored, so the client is asked again rather than trusted.
    const forged = await rpc(u.token, 3, 'tools/call', { name: 'start_connector_scan', arguments: { ...args, providers: ['google_workspace', 'quickbooks'] },
      requestState: 'eyJ4IjoxfQ.bad', inputResponses: {} }, caps);
    expect(forged.resultType).toBe('input_required');
  });

  it('refuses admin scans from members, and connect links from anyone but their owner', async () => {
    const owner = await newUser('own');
    const oc = await mcpClient(owner.token);
    const run = (await call(oc, 'start_or_resume_audit', { host_agent: 'chatgpt' })).structuredContent.audit_run_id;
    const inv = await call(oc, 'invite_workspace_member', { role: 'member', display_name: 'Sam' });
    const mate = await newUser('mate');
    const mc = await mcpClient(mate.token);
    await call(mc, 'start_or_resume_audit', { host_agent: 'chatgpt', invite_token: new URL(inv.structuredContent.invite_url).searchParams.get('token') });
    const r: any = await mc.callTool({ name: 'start_connector_scan', arguments: { audit_run_id: run, providers: ['google_workspace'], scan_level: 'admin' } });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/only the workspace owner or an admin/);

    const mine = await call(mc, 'start_connector_scan', { audit_run_id: run, providers: ['google_workspace'] });
    const link = mine.structuredContent.pending_connections[0].connect_url;
    const s = await createSession(owner.sub);
    const res = await handleConnectStart(new Request(link, { headers: { cookie: `sl_session=${s.value}` } }), 'google_workspace');
    expect(res.headers.get('location')).toMatch(/^\/signin/);
    expect((await handleConnectStart(new Request(link.replace('google_workspace/start', 'quickbooks/start')), 'quickbooks')).status).toBe(400);
    const tampered = link.slice(0, -3) + (link.endsWith('aaa') ? 'bbb' : 'aaa');
    expect((await handleConnectStart(new Request(tampered), 'google_workspace')).status).toBe(400);
    void and;
  });
});
