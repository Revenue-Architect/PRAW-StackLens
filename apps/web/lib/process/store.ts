// Writes business signals: process maps + steps, automation inventory, admin app inventory, and the
// workflows derived from them (spec §9). All within the caller's transaction.
import { and, eq, inArray, like, notInArray, sql } from 'drizzle-orm';
import { schema, type Db } from '../db/client';
import { customSlug } from '../audit/catalog-match';
import { matcherFor, upsertTool, upsertWorkflow, type CatalogRow } from '../audit/stack';
import type { BusinessSignals, ProcessMapInput } from '../scanners/business-types';
import { measureProcess, type MapMetrics } from './math';
import { updateEstimate, type CostInputs } from '../cost/model';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type WriteCtx = { auditRunId: string; memberId: string; now: Date; catalog: CatalogRow[]; membersByEmail: Map<string, string>;
  /** Set when the host agent supplied the counts instead of our own scanner. */
  agent?: { sourceHost: 'chatgpt' | 'claude' | 'hermes'; confidence: number; readFromSystem: boolean } };
export type WriteCounts = { tools: Set<string>; workflows: Set<string>; maps: number; automations: number };

/** Spec §9: a manual step becomes a workflow at ≥ 10 items a month. */
export const MIN_MONTHLY_VOLUME = 10;

export const frequencyFor = (perMonth: number) => (perMonth >= 20 ? 'daily' : perMonth >= 4 ? 'weekly' : perMonth >= 2 ? 'biweekly' : 'monthly') as 'daily' | 'weekly' | 'biweekly' | 'monthly';

export function stepTitle(kind: ProcessMapInput['kind'], mapName: string, stepName: string) {
  switch (kind) {
    case 'crm_pipeline': return `Move ${mapName} deals past "${stepName}"`;
    case 'ticket_queue': return `${stepName}: ${mapName}`;
    case 'approval_chain': return `${stepName} (${mapName.replace(/^(Signatures|Approvals): /, '')})`;
    default: return `Move ${mapName} items past "${stepName}"`;
  }
}

/** Resolves automation step app names to catalog slugs. */
export function appSlugs(catalog: CatalogRow[], names: string[]) {
  const m = matcherFor(catalog);
  const out: string[] = [];
  for (const n of names) {
    const hit = m.match(n) ?? m.findIn(n)[0];
    if (hit && !out.includes(hit.slug)) out.push(hit.slug);
  }
  return out;
}

export async function writeBusiness(tx: Tx, w: WriteCtx, provider: string, sig: BusinessSignals, counts: WriteCounts) {
  const base = { auditRunId: w.auditRunId, memberId: w.memberId };
  const catalogBy = new Map(w.catalog.map((c) => [c.slug, c]));
  const matcher = matcherFor(w.catalog);
  const markTool = async (slug: string, sourceHost: 'admin_scan' | 'cloud_oauth' | 'automation_platform', confidence: number, evidence: Record<string, unknown>) => {
    const c = catalogBy.get(slug);
    if (!c) return;
    await upsertTool(tx, { ...base, slug, displayName: c.name, category: c.category, sourceHost, confidence, evidence });
    counts.tools.add(slug);
  };

  // The connected source itself is a confirmed tool.
  if (!w.agent && catalogBy.has(provider)) await markTool(provider, 'cloud_oauth', 0.95, { [`connected:${provider}`]: { scanned_at: w.now.toISOString().slice(0, 10) } });

  // Admin inventory: every granted app, seat counts, departments (as counts), teammates we know by email.
  for (const a of sig.apps) {
    const m = matcher.match(a.name) ?? matcher.findIn(a.name)[0];
    const slug = m?.slug ?? customSlug(a.name);
    if (slug === 'custom:') continue;
    const depts: Record<string, number> = {};
    for (const d of a.departments) depts[d] = (depts[d] ?? 0) + 1;
    await upsertTool(tx, { ...base, slug, displayName: m?.name ?? a.name, category: m?.category ?? 'other', sourceHost: 'admin_scan', confidence: 0.95,
      seatCount: a.userEmails.length, alsoMembers: a.userEmails.map((e) => w.membersByEmail.get(e)).filter((x): x is string => !!x),
      evidence: { [`admin:${a.source}`]: { seats: a.userEmails.length, departments: depts, last_used: a.lastUsed?.toISOString().slice(0, 10) ?? null } } });
    counts.tools.add(slug);
  }

  for (const v of sig.vendorNames) {
    const m = matcher.match(v) ?? matcher.match(v.replace(/\b(inc|llc|ltd|limited|corp|co|technologies|software)\b\.?/gi, '').trim());
    if (m) await markTool(m.slug, 'cloud_oauth', 0.95, { [`accounting_vendor:${provider}`]: { listed: true } });
  }

  if (!w.agent) await replaceAgentCounts(tx, w.auditRunId, sig);

  // Automations.
  for (const a of sig.automations) {
    // The host agent names apps the way it names the source, so its own custom apps resolve to the same slug.
    const slugs = (w.agent ? [...new Set(a.apps.map((n) => matcher.matchNamed(n)?.slug ?? customSlug(n)))] : appSlugs(w.catalog, a.apps)).filter((s) => s !== a.platformSlug || a.platformSlug === 'hubspot' || a.platformSlug === 'salesforce' || a.platformSlug === 'zendesk');
    await tx.insert(schema.automationInventory).values({
      auditRunId: w.auditRunId, platformSlug: a.platformSlug, externalId: a.externalId, name: a.name.slice(0, 200), triggerToolSlug: slugs[0] ?? null,
      actionToolSlugs: slugs.slice(1), status: a.status, runs30d: a.runs30d, failedRuns30d: a.failedRuns30d, lastRunAt: a.lastRunAt, ownerMemberId: w.memberId, source: !w.agent || w.agent.readFromSystem ? 'api' : 'interview',
    }).onConflictDoUpdate({
      target: [schema.automationInventory.auditRunId, schema.automationInventory.platformSlug, schema.automationInventory.externalId],
      set: { name: a.name.slice(0, 200), triggerToolSlug: slugs[0] ?? null, actionToolSlugs: slugs.slice(1), status: a.status,
        runs30d: sql`coalesce(${a.runs30d}::int, ${schema.automationInventory.runs30d})`, failedRuns30d: sql`coalesce(${a.failedRuns30d}::int, ${schema.automationInventory.failedRuns30d})`,
        lastRunAt: a.lastRunAt ?? undefined, updatedAt: new Date() },
    });
    counts.automations++;
    for (const s of slugs) await markTool(s, 'automation_platform', 0.75, { [`automation:${a.platformSlug}`]: { automations: 1 } });
  }
  if (sig.automations.length && ['zapier', 'make', 'n8n'].includes(provider)) await markTool(provider, 'automation_platform', 0.95, { [`automations:${provider}`]: { count: sig.automations.length } });

  // Process maps, steps, and derived workflows.
  for (const m of sig.maps) {
    const metrics = m.metrics ?? measureProcess(m.stages, m.items, w.now);
    const mapId = await upsertMap(tx, w.auditRunId, m, metrics);
    counts.maps++;
    const written: string[] = [];
    for (const s of metrics.steps) {
      if (s.terminal || s.manualTouch !== true || s.entries30d < MIN_MONTHLY_VOLUME) continue;
      const wf = await upsertWorkflow(tx, { ...base, key: `process:${m.sourceToolSlug}:${m.externalId}:${s.stageId}`.slice(0, 200), title: stepTitle(m.kind, m.name, s.name), refreshTrigger: true,
        trigger: `${s.entries30d} items a month reach this step and a person moves them on`, tools: [m.sourceToolSlug], sourceHost: w.agent?.sourceHost ?? 'cloud_oauth', confidence: w.agent?.confidence ?? 0.85,
        evidence: `${m.name}: ${s.entries30d} in 30 days, median ${s.medianDwellHours ?? '?'} h at this step, ${s.itemsStuck ?? 0} stuck`, frequency: frequencyFor(s.entries30d) });
      await tx.update(schema.discoveredWorkflows).set({ processMapId: mapId }).where(eq(schema.discoveredWorkflows.id, wf.id));
      await updateEstimate(tx, { ...wf, processMapId: mapId },
        { measured: { runs_30d: s.entries30d, source: !w.agent ? 'process_step' : w.agent.readFromSystem ? 'agent_count' : 'told', step: s.name, median_dwell_hours: s.medianDwellHours, items_stuck: s.itemsStuck },
          done_today: s.doneToday },
        { catCategory: new Map(w.catalog.map((c) => [c.slug, c.category])) });
      counts.workflows.add(wf.workflowKey);
      written.push(wf.workflowKey);
    }
    // A stage that was renamed, removed or is no longer manual stops being priced. deriveHandoffs turns valid hand-offs back on.
    const wfT = schema.discoveredWorkflows;
    await tx.update(wfT).set({ isActive: false, updatedAt: new Date() })
      .where(and(eq(wfT.processMapId, mapId), sql`${wfT.workflowKey} ~ '^(process|handoff):'`, ...(written.length ? [notInArray(wfT.workflowKey, written)] : [])));
  }
}

/** Our own scan of a tool replaces what the host agent counted there, so the same pipeline is not priced twice. */
async function replaceAgentCounts(tx: Tx, auditRunId: string, sig: BusinessSignals) {
  const { processMaps: pm, automationInventory: ai, discoveredWorkflows: wf } = schema;
  const mapTools = [...new Set(sig.maps.map((m) => m.sourceToolSlug))];
  if (mapTools.length) {
    const old = await tx.select({ id: pm.id }).from(pm).where(and(eq(pm.auditRunId, auditRunId), inArray(pm.sourceToolSlug, mapTools), like(pm.externalId, 'agent:%')));
    if (old.length) {
      const ids = old.map((m) => m.id);
      await tx.update(wf).set({ isActive: false, updatedAt: new Date() }).where(inArray(wf.processMapId, ids));
      await tx.delete(pm).where(inArray(pm.id, ids));
    }
  }
  for (const platform of new Set(sig.automations.map((a) => a.platformSlug))) {
    await tx.update(wf).set({ isActive: false, updatedAt: new Date() }).where(and(eq(wf.auditRunId, auditRunId), sql`starts_with(${wf.workflowKey}, ${`handoff:${platform}:agent:`})`));
    await tx.delete(ai).where(and(eq(ai.auditRunId, auditRunId), eq(ai.platformSlug, platform), like(ai.externalId, 'agent:%')));
  }
}

/**
 * Hand-offs (spec §9): an automation writes into a tool whose process starts with a manual step that people
 * move on at ≥ 10 items a month. Runs across the whole audit after every scan, since automations and process
 * maps come from different providers.
 */
export async function deriveHandoffs(tx: Tx, auditRunId: string, memberId: string, counts?: WriteCounts) {
  const autos = await tx.select().from(schema.automationInventory).where(eq(schema.automationInventory.auditRunId, auditRunId));
  const maps = await tx.select().from(schema.processMaps).where(eq(schema.processMaps.auditRunId, auditRunId));
  if (!autos.length || !maps.length) return;
  const steps = await tx.select().from(schema.processSteps).where(inArray(schema.processSteps.processMapId, maps.map((m) => m.id)));
  for (const m of maps) {
    const first = steps.filter((s) => s.processMapId === m.id).sort((a, b) => a.position - b.position)[0];
    if (!first?.manualTouch) continue;
    const perMonth = m.itemsEntered30d ?? 0;
    if (perMonth < MIN_MONTHLY_VOLUME) continue;
    const source = m.externalId.startsWith('agent:') ? await agentSource(tx, m.id, first.name) : 'automation_handoff';
    for (const a of autos) {
      const slugs = [a.triggerToolSlug, ...a.actionToolSlugs].filter((x): x is string => !!x);
      if (a.platformSlug === m.sourceToolSlug || !slugs.includes(m.sourceToolSlug)) continue;
      const wf = await upsertWorkflow(tx, { auditRunId, memberId, key: `handoff:${a.platformSlug}:${a.externalId}:${m.sourceToolSlug}:${m.externalId}`.slice(0, 200),
        title: `Follow up after "${a.name}" lands in ${m.name}`, trigger: `Automation "${a.name}" fires, then a person picks it up`,
        tools: [...new Set([...slugs, m.sourceToolSlug])], sourceHost: 'automation_platform', confidence: 0.75,
        evidence: `${a.platformSlug} automation feeds ${m.name}; first step "${first.name}" is moved by people (${perMonth}/month)`, frequency: frequencyFor(perMonth) });
      await tx.update(schema.discoveredWorkflows).set({ processMapId: m.id }).where(eq(schema.discoveredWorkflows.id, wf.id));
      await updateEstimate(tx, { ...wf, processMapId: m.id }, {
        measured: { runs_30d: perMonth, source },
        ...(a.failedRuns30d ? { automation_failures: { failed_runs_30d: a.failedRuns30d } } : {}),
      });
      counts?.workflows.add(wf.workflowKey);
    }
  }
}

/** Whether the host agent counted this step or was only told about it. */
async function agentSource(tx: Tx, mapId: string, step: string) {
  const rows = await tx.select({ inputs: schema.workflowCostEstimates.inputsJson }).from(schema.workflowCostEstimates)
    .innerJoin(schema.discoveredWorkflows, eq(schema.discoveredWorkflows.id, schema.workflowCostEstimates.workflowId))
    .where(and(eq(schema.discoveredWorkflows.processMapId, mapId), like(schema.discoveredWorkflows.workflowKey, 'process:%')));
  return rows.map((r) => (r.inputs as CostInputs).measured).find((x) => x?.step === step)?.source ?? 'agent_count';
}

async function upsertMap(tx: Tx, auditRunId: string, m: ProcessMapInput, x: MapMetrics) {
  const vals = { name: m.name.slice(0, 200), kind: m.kind, itemsEntered30d: x.itemsEntered30d, itemsCompleted30d: x.itemsCompleted30d,
    medianCycleHours: x.medianCycleHours === null ? null : x.medianCycleHours.toFixed(2), updatedAt: new Date() };
  const [row] = await tx.insert(schema.processMaps).values({ auditRunId, sourceToolSlug: m.sourceToolSlug, externalId: m.externalId, ...vals })
    .onConflictDoUpdate({ target: [schema.processMaps.auditRunId, schema.processMaps.sourceToolSlug, schema.processMaps.externalId], set: vals })
    .returning({ id: schema.processMaps.id });
  await tx.delete(schema.processSteps).where(eq(schema.processSteps.processMapId, row.id));
  if (x.steps.length) await tx.insert(schema.processSteps).values(x.steps.map((s) => ({
    processMapId: row.id, position: s.position, name: s.name.slice(0, 200), itemsOpen: s.itemsOpen, itemsStuck: s.itemsStuck,
    medianDwellHours: s.medianDwellHours === null ? null : s.medianDwellHours.toFixed(2), manualTouch: s.manualTouch, handoffRole: s.handoffRole,
  })));
  return row.id;
}

/** Workspace members by lower-cased email, for admin inventories. */
export async function membersByEmail(tx: Tx | Db, workspaceId: string) {
  const rows = await tx.select({ id: schema.workspaceMembers.id, email: schema.users.email }).from(schema.workspaceMembers)
    .innerJoin(schema.users, eq(schema.users.sub, schema.workspaceMembers.memberSub))
    .where(and(eq(schema.workspaceMembers.workspaceId, workspaceId), sql`${schema.workspaceMembers.joinedAt} is not null`));
  return new Map(rows.filter((r) => r.email).map((r) => [r.email!.toLowerCase(), r.id]));
}
