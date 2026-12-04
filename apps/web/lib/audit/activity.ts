// record_business_activity: counts the host agent took from any system it can read (a connected app, a file, or what
// the user said). Lands in the same process maps, automations and priced workflows as a connector scan.
import { eq } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { updateEstimate } from '../cost/model';
import { refreshScores } from '../interview/service';
import type { StepMetrics } from '../process/math';
import { deriveHandoffs, frequencyFor, writeBusiness, type WriteCounts } from '../process/store';
import { emptyBusiness, type ProcessKind } from '../scanners/business-types';
import { UserFacingError } from './errors';
import type { MemberContext } from './members';
import { requireRun } from './runs';
import { assistantConnections, loadCatalog, recordNamedTool, upsertWorkflow, workflowKey } from './stack';

export type Access = 'connected_app' | 'file' | 'conversation';
type Stage = { name: string; entered_30d: number; open_now?: number; stuck_now?: number; median_hours?: number; moved_by?: 'person' | 'automation' | 'unknown'; done_today?: string; done?: boolean };
export type BusinessActivity = {
  audit_run_id: string;
  source: { tool: string; access: Access };
  processes?: { name: string; kind: ProcessKind; stages: Stage[] }[];
  recurring_work?: { title: string; times_30d: number; tools?: string[]; minutes_each?: number; starts_when?: string; done_today?: string }[];
  automations?: { name: string; status: 'active' | 'paused' | 'erroring' | 'unknown'; runs_30d?: number; failed_runs_30d?: number; tools?: string[] }[];
};

/** Read from a system beats recalled in conversation; both sit below our own scans (0.85 to 0.95). */
const CONFIDENCE: Record<Access, number> = { connected_app: 0.8, file: 0.75, conversation: 0.55 };
const READ_FROM: Record<Access, string> = { connected_app: 'counted by the AI assistant in', file: 'counted by the AI assistant from a file exported from', conversation: 'told to the AI assistant about' };

export async function recordBusinessActivity(ctx: MemberContext, input: BusinessActivity) {
  const run = await requireRun(ctx, input.audit_run_id);
  const { processes = [], recurring_work = [], automations = [] } = input;
  if (!processes.length && !recurring_work.length && !automations.length) throw new UserFacingError('Send at least one process, recurring task or automation.');
  const { access } = input.source;
  const confidence = CONFIDENCE[access];
  const sourceHost = (run.deploymentPrefsJson as { host_agent?: 'chatgpt' | 'claude' | 'hermes' }).host_agent ?? 'chatgpt';

  return db().transaction(async (tx) => {
    const catalog = await loadCatalog(tx);
    const base = { auditRunId: run.id, memberId: ctx.memberId, sourceHost, confidence };
    const counts: WriteCounts = { tools: new Set(), workflows: new Set(), maps: 0, automations: 0 };
    const tool = async (name: string, evidence: Record<string, unknown>) => {
      const r = await recordNamedTool(tx, catalog, name, { ...base, evidence });
      if (r) counts.tools.add(r.slug);
      return r?.slug;
    };
    const slug = await tool(input.source.tool, { [`agent_read:${access}`]: { at: new Date().toISOString().slice(0, 10) } });
    if (!slug) throw new UserFacingError('Name the app or file these counts came from.');

    const sig = emptyBusiness();
    for (const p of processes) {
      const steps = p.stages.map((s, position): StepMetrics => ({
        position, stageId: workflowKey(s.name), name: s.name, terminal: !!s.done, entries30d: s.entered_30d, itemsOpen: s.done ? 0 : s.open_now ?? null,
        itemsStuck: s.done ? 0 : s.stuck_now ?? null, medianDwellHours: s.done ? null : s.median_hours ?? null,
        manualTouch: s.moved_by === 'person' ? true : s.moved_by === 'automation' ? false : null, handoffRole: null, doneToday: s.done_today?.trim() || undefined,
      }));
      sig.maps.push({ kind: p.kind, sourceToolSlug: slug, externalId: `agent:${workflowKey(p.name)}`, name: p.name, stages: [], items: [],
        metrics: { itemsEntered30d: steps[0].entries30d, itemsCompleted30d: steps.filter((s) => s.terminal).reduce((n, s) => n + s.entries30d, 0), medianCycleHours: null, steps } });
    }
    for (const t of new Set(automations.flatMap((a) => a.tools ?? []))) await tool(t, { agent_named: true });
    for (const a of automations) sig.automations.push({ platformSlug: slug, externalId: `agent:${workflowKey(a.name)}`, name: a.name, status: a.status,
      apps: a.tools ?? [], runs30d: a.runs_30d ?? null, failedRuns30d: a.failed_runs_30d ?? null, lastRunAt: null });
    await writeBusiness(tx, { auditRunId: run.id, memberId: ctx.memberId, now: new Date(), catalog, membersByEmail: new Map(),
      agent: { sourceHost, confidence, readFromSystem: access !== 'conversation' } }, slug, sig, counts);

    for (const w of recurring_work) {
      // The apps the task is done in come first; the place it was counted in may only be the record of it.
      const tools: string[] = [];
      for (const t of w.tools ?? []) { const s = await tool(t, { agent_named: true }); if (s) tools.push(s); }
      tools.push(slug);
      const title = w.title.trim().replace(/\s+/g, ' ');
      const wf = await upsertWorkflow(tx, { ...base, key: workflowKey(title), title, trigger: w.starts_when?.trim() || `"${title}" comes up`, refreshTrigger: !!w.starts_when?.trim(), tools,
        evidence: `${w.times_30d} in 30 days, ${READ_FROM[access]} ${input.source.tool}`, frequency: frequencyFor(w.times_30d) });
      await updateEstimate(tx, wf, {
        done_today: w.done_today?.trim() || undefined,
        // The newest number wins; one the user recalled is priced as self-reported.
        measured: { runs_30d: w.times_30d, source: access === 'conversation' ? 'told' : 'agent_count' },
        ...(w.minutes_each !== undefined ? { interview: { minutes_per_run: w.minutes_each } } : {}),
      }, { workspaceId: run.workspaceId, catCategory: new Map(catalog.map((c) => [c.slug, c.category])) });
      counts.workflows.add(wf.workflowKey);
    }
    await deriveHandoffs(tx, run.id, ctx.memberId, counts);

    const [fresh] = await tx.select().from(schema.auditRuns).where(eq(schema.auditRuns.id, run.id));
    return { source_tool: slug, processes_recorded: counts.maps, automations_recorded: counts.automations, workflows_recorded: counts.workflows.size,
      tools_recorded: [...counts.tools].sort(), connect_first: await assistantConnections(tx, run.id, catalog, sourceHost, counts.tools), confidence_scores: await refreshScores(tx, fresh) };
  });
}
