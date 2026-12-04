// Milestone 6: the Conversation Panel inside a real MCP Apps host (AppBridge in Chromium), wired to the real server.
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { and, eq } from 'drizzle-orm';
import { db, schema } from '../../lib/db/client';
import { loadCatalog } from '../../lib/audit/stack';
import { writeBusiness } from '../../lib/process/store';
import { AUDIT_PANEL_HTML } from '../../lib/ui/audit-panel-html';
import { call, mcpClient, newUser } from '../helpers';

// Playwright is not a project dependency: use the copy on the machine (PLAYWRIGHT_PATH, the cloud image's, or a global one).
type Browser = any; type Page = any; type FrameLocator = any;
const req = createRequire(import.meta.url);
const pw: any = (() => {
  for (const p of [process.env.PLAYWRIGHT_PATH, '/opt/node-tools/node_modules/playwright', 'playwright']) {
    if (!p) continue;
    try { return req(p); } catch { /* next */ }
  }
  return null;
})();
const DAY = 86_400_000;
let browser: Browser;
let hostJs: string;

beforeAll(async () => {
  if (!pw) return;
  browser = await pw.chromium.launch();
  const out = await build({ entryPoints: [path.join(import.meta.dirname, 'host-entry.ts')], bundle: true, write: false, format: 'iife', target: 'es2022' });
  hostJs = out.outputFiles[0].text;
}, 60_000);
afterAll(async () => { await browser?.close(); });

async function seed() {
  const owner = await newUser('panel');
  const oc = await mcpClient(owner.token);
  const run = (await call(oc, 'start_or_resume_audit', { host_agent: 'chatgpt', workspace_label: 'Acme Plumbing' })).structuredContent.audit_run_id;
  await call(oc, 'ingest_agent_context', { audit_run_id: run, role_summary: 'Owner of a plumbing company', known_tools: ['HubSpot', 'QuickBooks', 'Slack', 'Acme Quote Builder'],
    recurring_prompts: ['Write a follow-up email for a new lead', 'Write a follow-up email for a new lead after a site visit'] });
  const now = new Date();
  const items = Array.from({ length: 24 }, (_, i) => ({ id: `d${i}`, visits: [{ stage: 'new', enteredAt: new Date(now.getTime() - (i + 1) * DAY), by: 'person' as const },
    ...(i % 3 ? [{ stage: 'quoted', enteredAt: new Date(now.getTime() - i * DAY + 3_600_000), by: 'person' as const }] : [])] }));
  const [{ memberId }] = await db().select({ memberId: schema.workspaceMembers.id }).from(schema.workspaceMembers).where(eq(schema.workspaceMembers.memberSub, owner.sub));
  await db().transaction(async (tx) => writeBusiness(tx, { auditRunId: run, memberId, now, catalog: await loadCatalog(tx), membersByEmail: new Map() }, 'hubspot', {
    maps: [{ kind: 'crm_pipeline', sourceToolSlug: 'hubspot', externalId: 'p1', name: 'Sales Pipeline',
      stages: [{ id: 'new', name: 'New lead' }, { id: 'quoted', name: 'Quoted' }, { id: 'won', name: 'Won', terminal: true }], items }],
    automations: [{ platformSlug: 'zapier', externalId: 'z1', name: 'Lead to Slack', status: 'erroring', apps: ['HubSpot', 'Slack'], runs30d: 40, failedRuns30d: 6, lastRunAt: now }],
    apps: [], vendorNames: [], warnings: [],
  }, { tools: new Set(), workflows: new Set(), maps: 0, automations: 0 }));
  return { oc, run };
}

async function openPanel(oc: Awaited<ReturnType<typeof mcpClient>>, first: unknown): Promise<{ page: Page; frame: FrameLocator; calls: string[] }> {
  const page = await browser.newPage({ viewport: { width: 1000, height: 1700 } });
  const calls: string[] = [];
  page.on('pageerror', (e: Error) => { throw e; });
  await page.exposeFunction('nodeCallTool', async (p: string) => {
    const params = JSON.parse(p);
    calls.push(params.name);
    return JSON.stringify(await oc.callTool(params));
  });
  await page.setContent(`<!doctype html><html><body><script>${hostJs}</script></body></html>`);
  await page.evaluate(([html, f]: [string, unknown]) => window.startHost(html, f), [AUDIT_PANEL_HTML, first]);
  return { page, frame: page.frameLocator('iframe'), calls };
}

describe.skipIf(!pw)('Conversation Panel', () => {
  it('shows only Start audit with no audit, and starts one', async () => {
    const u = await newUser('fresh');
    const oc = await mcpClient(u.token);
    const first = await oc.callTool({ name: 'open_audit_panel', arguments: {} });
    const { page, frame, calls } = await openPanel(oc, first);
    const start = frame.getByRole('button', { name: 'Start audit' });
    await start.waitFor();
    expect(await frame.getByRole('button').count()).toBe(1);
    await start.click();
    await frame.getByRole('tab', { name: 'Sources & Team' }).waitFor();
    expect(calls).toContain('start_or_resume_audit');
    await page.close();
  });

  it('catches up with what the assistant recorded after the panel opened', async () => {
    const oc = await mcpClient((await newUser('catchup')).token);
    const run = (await call(oc, 'start_or_resume_audit', { host_agent: 'chatgpt' })).structuredContent.audit_run_id;
    const { page, frame } = await openPanel(oc, await oc.callTool({ name: 'open_audit_panel', arguments: { initial_tab: 'stack' } }));
    await frame.getByRole('tab', { name: 'Discovered Stack', selected: true }).waitFor();
    await call(oc, 'ingest_agent_context', { audit_run_id: run, role_summary: 'Owner', known_tools: ['Sage 50'] });
    await frame.locator('tr[data-tool="custom:sage_50"]').waitFor({ timeout: 8_000 });
    await call(oc, 'ingest_agent_context', { audit_run_id: run, role_summary: 'Owner', known_tools: ['Paper job book'] });
    await page.mouse.move(990, 1650);
    await frame.locator('.mark').hover();
    await frame.locator('tr[data-tool="custom:paper_job_book"]').waitFor({ timeout: 3_000 });
    await page.close();
  }, 30_000);

  it('starts on the roadmap when the roadmap opened it, and on the processes when those did', async () => {
    const { oc, run } = await seed();
    for (const [tool, tab] of [['build_integration_roadmap', 'Roadmap'], ['get_process_map', 'Processes']]) {
      const { page, frame } = await openPanel(oc, await oc.callTool({ name: tool, arguments: { audit_run_id: run } }));
      await frame.getByRole('tab', { name: tab, selected: true }).waitFor({ timeout: 8_000 });
      await page.close();
    }
  }, 30_000);

  it('runs the audit end to end from the panel: stack edits, processes, interview, roadmap, handoff', async () => {
    const { oc, run } = await seed();
    const first = await oc.callTool({ name: 'open_audit_panel', arguments: {} });
    const { page, frame, calls } = await openPanel(oc, first);
    const shot = async (n: string) => { if (process.env.PANEL_SHOTS) await page.screenshot({ path: `${process.env.PANEL_SHOTS}/${n}.png` }); };

    // Header: five confidence pills and the question count; the next action leads.
    await frame.getByText('0 / 10 questions used').waitFor();
    for (const p of ['Software', 'Workflows', 'Impact', 'Governance', 'Surface']) expect(await frame.locator('.pill', { hasText: p }).count()).toBe(1);
    const next = frame.locator('button.next');
    expect(await next.textContent()).toBe('Next questions');

    // Sources: admin cards visible to the owner; Connect opens the provider link through the host.
    await frame.locator('[data-source="google_workspace admin"]').waitFor();
    await frame.locator('[data-source="hubspot"] button').click();
    await page.waitForFunction(() => window.opened.length > 0);
    expect(await page.evaluate(() => window.opened[0])).toContain('/api/oauth/connectors/hubspot/start');

    await shot('1-sources');
    // Stack: confirm and abandon straight from the table (submit_interview_answers, no question used).
    await frame.getByRole('tab', { name: 'Discovered Stack' }).click();
    await frame.locator('tr[data-tool="hubspot"]').getByRole('button', { name: 'Confirm' }).click();
    await frame.locator('tr[data-tool="hubspot"] .conf.confirmed').waitFor();
    await frame.locator('tr[data-tool="slack"]').getByRole('button', { name: 'Abandoned' }).click();
    await frame.locator('tr[data-tool="slack"].abandoned').waitFor();
    await frame.getByPlaceholder('Tool name').fill('Jobber');
    await frame.getByRole('button', { name: '+ Add Shadow Tool' }).click();
    await frame.locator('tr[data-tool="jobber"]').waitFor();
    const tools = await db().select().from(schema.discoveredTools).where(eq(schema.discoveredTools.auditRunId, run));
    expect(tools.find((t) => t.canonicalSlug === 'hubspot')!.verificationStatus).toBe('confirmed');
    expect(tools.find((t) => t.canonicalSlug === 'slack')!.verificationStatus).toBe('abandoned');
    expect((await db().select().from(schema.auditRuns).where(eq(schema.auditRuns.id, run)))[0].questionsAsked).toBe(0);

    await shot('2-stack');
    // Processes: one lane, the manual stage marked, the erroring automation first.
    await frame.getByRole('tab', { name: /Processes/ }).click();
    await frame.locator('.lane[data-map="crm_pipeline"] .stage.manual', { hasText: 'New lead' }).waitFor();
    expect(await frame.locator('.auto').first().getAttribute('class')).toContain('erroring');

    await shot('3-processes');
    // Interview: the header action issues a batch; answers go in through structured controls.
    await next.click();
    await frame.locator('section.question').first().waitFor();
    expect(await next.textContent()).toMatch(/^Answer \d questions?$/);
    const econ = frame.locator('section.question[data-key="workflow_economics"]');
    const hadEcon = await econ.count();
    if (hadEcon) {
      const row = econ.locator('.card-row').first();
      await row.locator('input[name="minutes_per_run"]').fill('20');
      await row.getByRole('radio', { name: '4' }).click();
    }
    const stack = frame.locator('section.question[data-key="confirm_stack"]');
    if (await stack.count()) await stack.getByRole('group', { name: 'Still used' }).getByRole('button', { name: 'QuickBooks Online' }).click();
    await shot('4-interview');
    const before = await next.textContent();
    await frame.getByRole('button', { name: 'Save answers' }).click();
    await frame.locator('button.next').filter({ hasNotText: before! }).waitFor();
    expect(await frame.locator('.error').count()).toBe(0);
    expect(calls).toContain('submit_interview_answers');
    expect(hadEcon).toBe(1);
    const [wf] = await db().select().from(schema.discoveredWorkflows).where(and(eq(schema.discoveredWorkflows.auditRunId, run), eq(schema.discoveredWorkflows.title, 'Move Sales Pipeline deals past "New lead"')));
    const [est] = await db().select().from(schema.workflowCostEstimates).where(eq(schema.workflowCostEstimates.workflowId, wf.id));
    expect(est).toMatchObject({ method: 'blended', minutesSource: 'interview', minutesPerRun: '20.00', runsPerMonth: '24.00', confidence: '0.90' });
    const turns = await db().select().from(schema.interviewTurns).where(eq(schema.interviewTurns.auditRunId, run));
    expect(turns.length).toBeGreaterThanOrEqual(2);
    expect(turns.some((t) => t.answeredAt)).toBe(true);

    // Roadmap: cost-led cards, Fix first, and Build this → export + shadow test.
    await frame.getByRole('tab', { name: 'Roadmap' }).click();
    await frame.getByRole('button', { name: 'Build roadmap' }).click();
    await frame.locator('section.domino').waitFor();
    expect(await frame.locator('section.domino .cost-lead b').textContent()).toMatch(/^\$\d/);
    await frame.locator('.rgroup.fix', { hasText: 'Lead to Slack' }).waitFor();
    await frame.locator('section.domino').getByRole('button', { name: 'Build this' }).click();
    await frame.locator('section.handoff').waitFor();
    expect(await frame.locator('.shadow-head').textContent()).toBe('Test on 10 finished items');
    await frame.locator('section.handoff').getByRole('button', { name: 'n8n' }).click();
    await frame.locator('section.handoff pre', { hasText: '"nodes"' }).waitFor();
    await frame.getByRole('button', { name: 'Download .md' }).click();
    await page.waitForFunction(() => window.downloads.length > 0);
    expect(await next.textContent()).toBe('Export roadmap');
    expect(await frame.locator('section.domino').getByRole('button', { name: 'Rebuild handoff' }).getAttribute('class')).toBe('secondary');
    await shot('5-roadmap');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.evaluate(() => { document.querySelector('iframe')!.style.width = '400px'; });
    await page.setViewportSize({ width: 420, height: 1400 });
    for (const selector of ['.tabs', '.pills']) {
      expect(await frame.locator(selector).evaluate((row: HTMLElement) => row.scrollWidth <= row.clientWidth)).toBe(true);
    }
    await shot('6-dark-narrow');
    const handoffs = await db().select().from(schema.automationHandoffs).where(eq(schema.automationHandoffs.auditRunId, run));
    expect(handoffs.map((h) => h.buildTarget)).toContain('n8n');

    // Live update: a tool the model calls outside the panel lands in it.
    await page.evaluate((r: any) => window.host.bridge.sendToolResult(r), await oc.callTool({ name: 'open_audit_panel', arguments: { initial_tab: 'stack' } }));
    await frame.getByRole('tab', { name: 'Discovered Stack', selected: true }).waitFor();
    await page.close();
  }, 60_000);
});
