// Cost-of-process model (docs/ARCHITECTURE-SPEC.md §10). One function prices every workflow, whatever its sources.
//   runs_per_month  = measured volume | self-reported runs | self-reported frequency
//   minutes_per_run = interview answer | category default (flagged)
//   monthly_hours   = runs_per_month * minutes_per_run / 60 + rework
//   monthly_cost    = monthly_hours * rate (member, else workspace, else flagged placeholder)
// Measured dwell is kept in inputs_json for the panel but never used as minutes: dwell is waiting time, not work time.
import { eq, inArray } from 'drizzle-orm';
import { schema, type Db } from '../db/client';
import defaults from '../../data/category-default-minutes.json';
import { activeWorkflows, loadCatalog } from '../audit/stack';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Wf = typeof schema.discoveredWorkflows.$inferSelect;

export const WEEKS_PER_MONTH = 4.33;
export const PLACEHOLDER_HOURLY_RATE = 20;
export const DEFAULTS_VERSION = defaults.version;
export const DEFAULT_MINUTES_TO_FIX = defaults.minutes_per_failed_run_fix;
export const round2 = (n: number) => Math.round(n * 100) / 100;

export type Method = 'measured_volume' | 'self_reported' | 'blended';
export type MinutesSource = 'interview' | 'category_default' | 'measured';
export type Frequency = 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'ad_hoc';

/** Everything an estimate rests on. Stored verbatim in inputs_json so the panel can show its working. */
export type CostInputs = {
  /** `told` is a number someone recalled: the newest one wins, but it is priced as self-reported. */
  measured?: { runs_30d: number; source: 'process_step' | 'automation_handoff' | 'agent_count' | 'told'; step?: string; median_dwell_hours?: number | null; items_stuck?: number | null };
  interview?: { runs_per_week?: number; minutes_per_run?: number; rework_hours_month?: number };
  automation_failures?: { failed_runs_30d: number };
  /** How people do this work now, in the user's terms. Not priced; the handoff follows it. */ done_today?: string;
  frequency?: Frequency | null;
  default_key?: string;
};
export type Rate = { rate: number; source: 'member' | 'workspace' | 'placeholder' };

export type Estimate = {
  method: Method; runsPerMonth: number; minutesPerRun: number; minutesSource: MinutesSource; hourlyRate: number;
  reworkHoursMonth: number; monthlyHours: number; monthlyCost: number; confidence: number;
  inputs: CostInputs & { defaults_version: string; default_minutes?: number; rate_source: Rate['source']; rate_is_placeholder: boolean; runs_source: string };
};

const RUNS_PER_MONTH: Record<Frequency, number | null> = { daily: 21.65, weekly: 4.33, biweekly: 2.17, monthly: 1, ad_hoc: null };

export function defaultMinutes(key: string | undefined): number {
  if (!key) return defaults.generic;
  const [kind, name] = key.split(':');
  const table = kind === 'step' ? defaults.by_step : kind === 'category' ? defaults.by_category : {};
  return (table as Record<string, number>)[name] ?? defaults.generic;
}

/** Pure and deterministic: same inputs, same estimate. Returns null when there is nothing to count runs from. */
export function estimate(i: CostInputs, rate: Rate): Estimate | null {
  let runsPerMonth: number;
  let runsSource: string;
  if (i.measured && i.measured.runs_30d > 0) { runsPerMonth = i.measured.runs_30d; runsSource = i.measured.source === 'told' ? 'interview' : `measured:${i.measured.source}`; }
  else if (i.interview?.runs_per_week !== undefined) { runsPerMonth = i.interview.runs_per_week * WEEKS_PER_MONTH; runsSource = 'interview'; }
  else if (i.frequency && RUNS_PER_MONTH[i.frequency] !== null) { runsPerMonth = RUNS_PER_MONTH[i.frequency]!; runsSource = 'frequency'; }
  else return null;
  const measured = runsSource.startsWith('measured');

  const interviewMinutes = i.interview?.minutes_per_run;
  const minutesPerRun = interviewMinutes ?? defaultMinutes(i.default_key);
  const minutesSource: MinutesSource = interviewMinutes !== undefined ? 'interview' : 'category_default';

  const failureRework = i.automation_failures ? i.automation_failures.failed_runs_30d * DEFAULT_MINUTES_TO_FIX / 60 : 0;
  const reworkHoursMonth = i.interview?.rework_hours_month ?? failureRework;
  const monthlyHours = runsPerMonth * minutesPerRun / 60 + reworkHoursMonth;

  const method: Method = measured ? (minutesSource === 'interview' ? 'blended' : 'measured_volume') : 'self_reported';
  // Counts the host agent took are checked by nobody else, so they sit a step below our own scans.
  const confidence = measured ? round2((minutesSource === 'interview' ? 0.9 : 0.7) - (i.measured!.source === 'agent_count' ? 0.1 : 0))
    : runsSource === 'interview' && minutesSource === 'interview' ? 0.5 : 0.3;

  return {
    method, runsPerMonth: round2(runsPerMonth), minutesPerRun, minutesSource, hourlyRate: rate.rate,
    reworkHoursMonth: round2(reworkHoursMonth), monthlyHours: round2(monthlyHours),
    monthlyCost: round2(monthlyHours * rate.rate), confidence,
    inputs: { ...i, defaults_version: DEFAULTS_VERSION, ...(minutesSource === 'category_default' ? { default_minutes: minutesPerRun } : {}),
      rate_source: rate.source, rate_is_placeholder: rate.source === 'placeholder', runs_source: runsSource },
  };
}

/** The rate that prices a workflow: its owner's own rate, else the workspace default, else a flagged placeholder. */
export async function rateFor(tx: Tx | Db, workspaceId: string, ownerMemberId: string | null): Promise<Rate> {
  if (ownerMemberId) {
    const [m] = await tx.select({ r: schema.workspaceMembers.hourlyRate }).from(schema.workspaceMembers).where(eq(schema.workspaceMembers.id, ownerMemberId));
    if (m?.r) return { rate: Number(m.r), source: 'member' };
  }
  const [w] = await tx.select({ r: schema.workspaces.defaultHourlyRate }).from(schema.workspaces).where(eq(schema.workspaces.id, workspaceId));
  if (w?.r) return { rate: Number(w.r), source: 'workspace' };
  return { rate: PLACEHOLDER_HOURLY_RATE, source: 'placeholder' };
}

/** Which default-minutes row applies: the process step kind, else the first known tool's category. */
async function defaultKeyFor(tx: Tx | Db, wf: Wf, catCategory: Map<string, string>) {
  if (wf.workflowKey.startsWith('handoff:')) return 'step:automation_handoff';
  if (wf.processMapId) {
    const [m] = await tx.select({ kind: schema.processMaps.kind }).from(schema.processMaps).where(eq(schema.processMaps.id, wf.processMapId));
    if (m) return `step:${m.kind}`;
  }
  const cat = wf.involvedToolSlugs.map((s) => catCategory.get(s)).find((c) => !!c);
  return cat ? `category:${cat}` : 'generic';
}

/**
 * Merges new facts into a workflow's stored inputs, re-prices it, and writes the estimate.
 * Every caller (scans, interview answers, roadmap) goes through here, so nothing an earlier source said is lost.
 */
export async function updateEstimate(tx: Tx | Db, wf: Wf, patch: CostInputs = {}, ctx?: { workspaceId?: string; catCategory?: Map<string, string> }) {
  const [existing] = await tx.select().from(schema.workflowCostEstimates).where(eq(schema.workflowCostEstimates.workflowId, wf.id));
  const prev = (existing?.inputsJson ?? {}) as CostInputs;
  // A later spoken number corrects an earlier spoken one, never a count.
  const corrected = prev.measured?.source === 'told' && patch.interview?.runs_per_week !== undefined
    ? { ...prev.measured, runs_30d: round2(patch.interview.runs_per_week * WEEKS_PER_MONTH) } : prev.measured;
  const inputs: CostInputs = {
    measured: patch.measured ?? corrected,
    interview: prev.interview || patch.interview ? { ...prev.interview, ...stripUndefined(patch.interview ?? {}) } : undefined,
    automation_failures: patch.automation_failures ?? prev.automation_failures,
    done_today: patch.done_today ?? prev.done_today,
    frequency: wf.estimatedFrequency,
  };
  const workspaceId = ctx?.workspaceId ?? (await tx.select({ w: schema.auditRuns.workspaceId }).from(schema.auditRuns).where(eq(schema.auditRuns.id, wf.auditRunId)))[0].w;
  const catCategory = ctx?.catCategory ?? new Map((await loadCatalog(tx)).map((c) => [c.slug, c.category]));
  inputs.default_key = await defaultKeyFor(tx, wf, catCategory);
  const e = estimate(stripUndefined(inputs), await rateFor(tx, workspaceId, wf.ownerMemberId));
  if (!e) return null;
  const values = {
    workflowId: wf.id, method: e.method, runsPerMonth: String(e.runsPerMonth), minutesPerRun: String(e.minutesPerRun), minutesSource: e.minutesSource,
    hourlyRate: String(e.hourlyRate), failureReworkHoursMonth: String(e.reworkHoursMonth), monthlyHours: String(e.monthlyHours),
    monthlyCost: String(e.monthlyCost), confidence: e.confidence.toFixed(2), inputsJson: e.inputs as Record<string, unknown>, updatedAt: new Date(),
  };
  await tx.insert(schema.workflowCostEstimates).values(values).onConflictDoUpdate({ target: schema.workflowCostEstimates.workflowId, set: values });
  // Keep the workflow's weekly hours in step so planner and panel read one number.
  await tx.update(schema.discoveredWorkflows).set({ weeklyHoursEst: String(Math.min(999.99, round2(e.monthlyHours / WEEKS_PER_MONTH))) })
    .where(eq(schema.discoveredWorkflows.id, wf.id));
  return e;
}

/** Re-prices every active workflow in a run (rate changes, new defaults, new scans). */
export async function recomputeRun(tx: Tx | Db, auditRunId: string, workspaceId: string) {
  const catCategory = new Map((await loadCatalog(tx)).map((c) => [c.slug, c.category]));
  const wfs = await activeWorkflows(tx, auditRunId);
  for (const wf of wfs) await updateEstimate(tx, wf, {}, { workspaceId, catCategory });
  return wfs.length
    ? tx.select().from(schema.workflowCostEstimates).where(inArray(schema.workflowCostEstimates.workflowId, wfs.map((w) => w.id)))
    : [];
}

function stripUndefined<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}
