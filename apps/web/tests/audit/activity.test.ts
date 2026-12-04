// A business with no HubSpot, Make or Zapier: the assistant counts work in an app StackLens has never heard of,
// and ends up with instructions it can run itself.
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { db, schema } from '../../lib/db/client';
import { loadCatalog } from '../../lib/audit/stack';
import { writeBusiness } from '../../lib/process/store';
import { emptyBusiness } from '../../lib/scanners/business-types';
import { call, mcpClient, newUser } from '../helpers';

const audit = async () => {
  const c = await mcpClient((await newUser('owner')).token);
  return { c, run: (await call(c, 'start_or_resume_audit', { host_agent: 'chatgpt' })).structuredContent.audit_run_id as string };
};

describe('agent-supplied business activity', () => {
  it('prices work from any app and hands it to the assistant that can already reach it', async () => {
    const c = await mcpClient((await newUser('owner')).token);
    const run = (await call(c, 'start_or_resume_audit', { host_agent: 'chatgpt', workspace_label: 'Northwind Studio' })).structuredContent.audit_run_id;
    const before = (await call(c, 'ingest_agent_context', { audit_run_id: run, role_summary: 'Owner', known_tools: [] })).structuredContent.confidence_scores;

    const payload = {
      audit_run_id: run, source: { tool: 'StudioOS', access: 'connected_app' },
      processes: [{ name: 'Client requests', kind: 'ticket_queue', stages: [
        { name: 'New', entered_30d: 40, open_now: 6, stuck_now: 2, median_hours: 20, moved_by: 'person' },
        { name: 'In progress', entered_30d: 38, open_now: 4, moved_by: 'automation' },
        { name: 'Closed', entered_30d: 35, done: true }] }],
      recurring_work: [{ title: 'Reply to client emails', times_30d: 90, tools: ['Outlook'] }],
      automations: [{ name: 'Nightly invoice reminder', status: 'erroring', runs_30d: 30, failed_runs_30d: 8 }],
    };
    const rec = await call(c, 'record_business_activity', payload);
    expect(rec.structuredContent).toMatchObject({ source_tool: 'custom:studioos', processes_recorded: 1, automations_recorded: 1, workflows_recorded: 2 });
    expect(rec.structuredContent.confidence_scores.software).toBeGreaterThan(before.software);

    // Correcting a count replaces it instead of adding a second copy.
    await call(c, 'record_business_activity', { ...payload, recurring_work: [{ title: 'Reply to client emails', times_30d: 100, tools: ['Outlook'] }] });
    const map = (await call(c, 'get_process_map', { audit_run_id: run })).structuredContent;
    expect(map.process_maps).toHaveLength(1);
    expect(map.process_maps[0]).toMatchObject({ items_entered_30d: 40, steps: [{ name: 'New', items_stuck: 2, manual_touch: true }, { manual_touch: false }, { name: 'Closed' }] });

    const road = (await call(c, 'build_integration_roadmap', { audit_run_id: run })).structuredContent;
    const email = road.ready_today.find((i: any) => i.title === 'Reply to client emails');
    expect(email).toMatchObject({ cost_method: 'measured_volume', cost_confidence: 0.6, host: 'chatgpt' });
    expect(email.cost_basis).toMatch(/^100 a month \(counted by your AI assistant\)/);
    const queue = road.ready_today.find((i: any) => i.title === 'New: Client requests');
    expect(queue.tools).toEqual([expect.objectContaining({ slug: 'custom:studioos', name: 'StudioOS', path: 'native_connector' })]);
    expect(road.broken_automations[0]).toMatchObject({ name: 'Nightly invoice reminder', failed_runs_30d: 8 });

    const h = await call(c, 'generate_automation_handoff', { audit_run_id: run, workflow_id: queue.workflow_id });
    expect(h.structuredContent.build_target).toBe('native_connector');
    expect(h.structuredContent.export_payload).toContain('- StudioOS: already connected.');
    expect(h.structuredContent.export_payload).not.toMatch(/n8n|Zapier|Make\b/);
    expect(h.content[0].text).toContain('offer to run the 10-item test now');
  });

  it('keeps numbers the user recalled apart from numbers read in an app', async () => {
    const c = await mcpClient((await newUser('owner')).token);
    const run = (await call(c, 'start_or_resume_audit', { host_agent: 'chatgpt' })).structuredContent.audit_run_id;
    await call(c, 'record_business_activity', { audit_run_id: run, source: { tool: 'Paper order book', access: 'conversation' },
      recurring_work: [{ title: 'Type orders into the spreadsheet', times_30d: 60, minutes_each: 5 }] });
    const road = (await call(c, 'build_integration_roadmap', { audit_run_id: run })).structuredContent;
    expect(road.first_domino).toMatchObject({ title: 'Type orders into the spreadsheet', cost_method: 'self_reported', monthly_hours: 5 });
    const h = (await call(c, 'generate_automation_handoff', { audit_run_id: run })).structuredContent;
    expect(h.build_target).toBe('native_connector');
    expect(h.export_payload).toContain('- Paper order book: no connection.');
  });

  it('puts legacy work the assistant can do from exports ahead of easy small wins, and follows how it is done today', async () => {
    const c = await mcpClient((await newUser('owner')).token);
    const run = (await call(c, 'start_or_resume_audit', { host_agent: 'chatgpt' })).structuredContent.audit_run_id;
    await call(c, 'record_business_activity', { audit_run_id: run, source: { tool: 'Sage 50', access: 'file' }, recurring_work: [{
      title: 'Copy supplier invoices into Sage', times_30d: 120, starts_when: 'A supplier invoice arrives by email or post',
      done_today: 'The office admin opens the PDF, types the total and due date into Sage, then files the paper copy by month.' }] });
    await call(c, 'record_business_activity', { audit_run_id: run, source: { tool: 'Calendly', access: 'connected_app' }, recurring_work: [{ title: 'Confirm bookings', times_30d: 4 }] });
    const road = (await call(c, 'build_integration_roadmap', { audit_run_id: run })).structuredContent;
    expect(road.first_domino).toMatchObject({ title: 'Copy supplier invoices into Sage', tier: 'orchestrated', tools: [{ name: 'Sage 50', path: 'export_file' }] });
    const h = (await call(c, 'generate_automation_handoff', { audit_run_id: run })).structuredContent;
    expect(h.build_target).toBe('native_connector');
    expect(h.trigger.detail).toBe('A supplier invoice arrives by email or post');
    expect(h.export_payload).toContain('types the total and due date into Sage');
    expect(h.export_payload).toContain('- Sage 50: no connection. Work from its exports');
  });

  it('stops pricing a stage once a correction renames it or drops it', async () => {
    const { c, run } = await audit();
    const send = (stages: object[]) => call(c, 'record_business_activity', { audit_run_id: run, source: { tool: 'StudioOS', access: 'connected_app' }, processes: [{ name: 'Jobs', kind: 'project_board', stages }] });
    await send([{ name: 'Intake', entered_30d: 400, moved_by: 'person' }, { name: 'Repair', entered_30d: 30, moved_by: 'person' }, { name: 'Done', entered_30d: 28, done: true }]);
    await send([{ name: 'New', entered_30d: 40, moved_by: 'person' }, { name: 'Repair', entered_30d: 30, moved_by: 'automation' }, { name: 'Done', entered_30d: 28, done: true }]);
    const road = (await call(c, 'build_integration_roadmap', { audit_run_id: run })).structuredContent;
    expect(road.workflow_costs.map((w: any) => w.title)).toEqual(['Move Jobs items past "New"']);
  });

  it('keeps one entry for a tool the assistant later names without its note in brackets', async () => {
    const { c, run } = await audit();
    await call(c, 'ingest_agent_context', { audit_run_id: run, role_summary: 'Owner', known_tools: ['Sage 50 (older accounting program)'] });
    await call(c, 'record_business_activity', { audit_run_id: run, source: { tool: 'Sage 50', access: 'conversation' }, recurring_work: [{ title: 'Type in supplier invoices', times_30d: 120, minutes_each: 5 }] });
    const tools = await db().select().from(schema.discoveredTools).where(eq(schema.discoveredTools.auditRunId, run));
    expect(tools.map((t) => t.canonicalSlug)).toEqual(['custom:sage_50']);
  });

  it('suggests connecting the assistant itself first, however the user names the inbox or spreadsheet', async () => {
    const { c, run } = await audit();
    const sheet = await audit();
    expect((await call(sheet.c, 'ingest_agent_context', { audit_run_id: sheet.run, role_summary: 'Owner', known_tools: ['Excel sheet of customer emails'] })).structuredContent.connect_first).toHaveLength(1);
    const facts = await call(c, 'ingest_agent_context', { audit_run_id: run, role_summary: 'Owner', known_tools: ['Sage 50', 'Shared Outlook inbox', 'Paper job book'] });
    expect(facts.structuredContent.connect_first).toEqual(['Microsoft 365 (Outlook, Teams, SharePoint)']);
    expect(facts.content[0].text).toContain('You have your own connection for Microsoft 365');
    const send = (access: string) => call(c, 'record_business_activity', { audit_run_id: run, source: { tool: 'Shared Outlook inbox', access },
      recurring_work: [{ title: 'Copy repair requests into the jobs spreadsheet', times_30d: 60, minutes_each: 6, tools: ['Excel jobs spreadsheet'] }] });
    expect((await send('conversation')).structuredContent.connect_first).toHaveLength(1);
    const road = (await call(c, 'build_integration_roadmap', { audit_run_id: run })).structuredContent;
    expect(road.ready_today).toEqual([expect.objectContaining({ tools: [expect.objectContaining({ slug: 'microsoft_365', path: 'native_connector' })] })]);
    // An app only another assistant connects to is not "ready today" for this one.
    await call(c, 'record_business_activity', { audit_run_id: run, source: { tool: 'Pipedrive', access: 'conversation' }, recurring_work: [{ title: 'Update deals after calls', times_30d: 30, minutes_each: 5 }] });
    const again = (await call(c, 'build_integration_roadmap', { audit_run_id: run })).structuredContent;
    expect([...again.ready_today, ...again.orchestrated, ...again.custom_or_local_agent].map((i: any) => i.host)).toEqual(['chatgpt', 'chatgpt']);
    expect(again.ready_today.map((i: any) => i.title)).not.toContain('Update deals after calls');
    // Unless the interview says the team will work in that other assistant.
    await db().update(schema.auditRuns).set({ deploymentPrefsJson: { host_agent: 'chatgpt', surface: 'claude' } }).where(eq(schema.auditRuns.id, run));
    const moved = (await call(c, 'build_integration_roadmap', { audit_run_id: run })).structuredContent;
    expect([...moved.ready_today, ...moved.orchestrated, ...moved.custom_or_local_agent].map((i: any) => i.host)).toEqual(['claude', 'claude']);
    await db().update(schema.auditRuns).set({ deploymentPrefsJson: { host_agent: 'chatgpt' } }).where(eq(schema.auditRuns.id, run));
    // Once the assistant has read the app itself there is nothing left to suggest.
    const read = await send('connected_app');
    expect(read.structuredContent.connect_first).toEqual([]);
    expect(read.content[0].text).not.toContain('your own connection');
  });

  it('keeps apps, processes and tasks named in other scripts apart', async () => {
    const { c, run } = await audit();
    const rec = await call(c, 'record_business_activity', { audit_run_id: run, source: { tool: '受注管理', access: 'file' },
      processes: [{ name: '注文', kind: 'project_board', stages: [{ name: '新規', entered_30d: 40, moved_by: 'person' }, { name: '発送待ち', entered_30d: 35, moved_by: 'person' }] }],
      recurring_work: [{ title: '請求書を入力する', times_30d: 60 }, { title: 'Ответить клиентам', times_30d: 50 }] });
    expect(rec.structuredContent).toMatchObject({ source_tool: 'custom:受注管理', processes_recorded: 1, workflows_recorded: 4 });
    const road = (await call(c, 'build_integration_roadmap', { audit_run_id: run })).structuredContent;
    expect(road.workflow_costs).toHaveLength(4);
  });

  it('lets the user correct a counted number in conversation without losing how the app is reached', async () => {
    const { c, run } = await audit();
    const send = (access: string, w: object) => call(c, 'record_business_activity', { audit_run_id: run, source: { tool: 'StudioOS', access }, recurring_work: [{ title: 'Send quotes', ...w }] });
    const item = async () => (await call(c, 'build_integration_roadmap', { audit_run_id: run })).structuredContent.first_domino;
    await send('connected_app', { times_30d: 90 });
    await send('conversation', { times_30d: 30, starts_when: 'A customer asks for a price' });
    expect(await item()).toMatchObject({ cost_method: 'self_reported', cost_basis: expect.stringMatching(/^30 a month \(as told\)/), tools: [{ name: 'StudioOS', path: 'native_connector' }] });
    const h = (await call(c, 'generate_automation_handoff', { audit_run_id: run })).structuredContent;
    expect(h.trigger.detail).toBe('A customer asks for a price');
    await send('connected_app', { times_30d: 45 });
    expect((await item()).cost_basis).toMatch(/^45 a month \(counted by your AI assistant\)/);
  });

  it('names the automation in a follow-up, and says when its volume was only described', async () => {
    const { c, run } = await audit();
    await call(c, 'record_business_activity', { audit_run_id: run, source: { tool: 'StudioOS', access: 'conversation' },
      processes: [{ name: 'Leads', kind: 'crm_pipeline', stages: [{ name: 'New', entered_30d: 40, moved_by: 'person', done_today: 'The owner reads the form and phones back.' }, { name: 'Won', entered_30d: 10, done: true }] }] });
    await call(c, 'record_business_activity', { audit_run_id: run, source: { tool: 'Web Forms Pro', access: 'conversation' }, automations: [{ name: 'Form to CRM', status: 'active', tools: ['StudioOS'] }] });
    const road = (await call(c, 'build_integration_roadmap', { audit_run_id: run })).structuredContent;
    const all = [...road.ready_today, ...road.orchestrated, ...road.custom_or_local_agent];
    const follow = all.find((i: any) => i.title.startsWith('Follow up after'));
    const step = all.find((i: any) => i.title.startsWith('Move Leads'));
    for (const i of [follow, step]) expect(i.cost_basis).toMatch(/^40 a month \(as told\)/);
    const build = async (workflow_id: string) => (await call(c, 'generate_automation_handoff', { audit_run_id: run, workflow_id })).structuredContent;
    expect((await build(follow.workflow_id)).trigger.detail).toBe('"Form to CRM" (Web Forms Pro) creates an item in Leads');
    const h = await build(step.workflow_id);
    expect(h.export_payload).toContain('The owner reads the form and phones back.');
    expect(h.export_payload).toContain('1. Ask the person for the record from StudioOS.');
  });

  it('a connector scan replaces what the assistant counted in the same app', async () => {
    const { c, run } = await audit();
    const stages = [{ name: 'New lead', entered_30d: 40, moved_by: 'person' }, { name: 'Won', entered_30d: 10, done: true }];
    await call(c, 'record_business_activity', { audit_run_id: run, source: { tool: 'HubSpot', access: 'connected_app' }, processes: [{ name: 'Deals', kind: 'crm_pipeline', stages }] });
    const [{ ownerMemberId: memberId }] = await db().select().from(schema.discoveredWorkflows).where(eq(schema.discoveredWorkflows.auditRunId, run));
    const step = { terminal: false, itemsOpen: 3, itemsStuck: null, medianDwellHours: null, manualTouch: true, handoffRole: null };
    await db().transaction(async (tx) => writeBusiness(tx, { auditRunId: run, memberId: memberId!, now: new Date(), catalog: await loadCatalog(tx), membersByEmail: new Map() }, 'hubspot', {
      ...emptyBusiness(), maps: [{ kind: 'crm_pipeline', sourceToolSlug: 'hubspot', externalId: 'default', name: 'Scanned deals', stages: [], items: [],
        metrics: { itemsEntered30d: 42, itemsCompleted30d: 0, medianCycleHours: null, steps: [{ ...step, position: 0, stageId: 'new', name: 'New lead', entries30d: 42 }] } }],
    }, { tools: new Set(), workflows: new Set(), maps: 0, automations: 0 }));
    expect((await call(c, 'get_process_map', { audit_run_id: run })).structuredContent.process_maps.map((m: any) => m.name)).toEqual(['Scanned deals']);
    const road = (await call(c, 'build_integration_roadmap', { audit_run_id: run })).structuredContent;
    expect(road.workflow_costs.map((w: any) => w.title)).toEqual(['Move Scanned deals deals past "New lead"']);
  });
});
