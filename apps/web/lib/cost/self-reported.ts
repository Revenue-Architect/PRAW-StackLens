// Self-reported cost-of-process (Section 10). Milestone 5 adds measured volume and category defaults on top.
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { schema } from '../db/client';

export const WEEKS_PER_MONTH = 4.33;
export const PLACEHOLDER_HOURLY_RATE = 50;

export type CostInputs = { runsPerWeek: number; minutesPerRun: number; hourlyRate: number; reworkHoursMonth?: number };

export function selfReportedCost(i: CostInputs) {
  const runsPerMonth = round2(i.runsPerWeek * WEEKS_PER_MONTH);
  const monthlyHours = round2((runsPerMonth * i.minutesPerRun) / 60 + (i.reworkHoursMonth ?? 0));
  return { runsPerMonth, monthlyHours, monthlyCost: round2(monthlyHours * i.hourlyRate) };
}

export const round2 = (n: number) => Math.round(n * 100) / 100;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** The rate that prices a workflow: its owner's own rate, else the workspace default, else a flagged placeholder. */
export async function rateFor(tx: Tx | Db, workspaceId: string, ownerMemberId: string | null) {
  if (ownerMemberId) {
    const [m] = await tx.select({ r: schema.workspaceMembers.hourlyRate }).from(schema.workspaceMembers).where(eq(schema.workspaceMembers.id, ownerMemberId));
    if (m?.r) return { rate: Number(m.r), placeholder: false, source: 'member' as const };
  }
  const [w] = await tx.select({ r: schema.workspaces.defaultHourlyRate }).from(schema.workspaces).where(eq(schema.workspaces.id, workspaceId));
  if (w?.r) return { rate: Number(w.r), placeholder: false, source: 'workspace' as const };
  return { rate: PLACEHOLDER_HOURLY_RATE, placeholder: true, source: 'placeholder' as const };
}

/** Writes (or rewrites) a workflow's self-reported estimate, keeping any rework hours already recorded. */
export async function upsertSelfReportedEstimate(tx: Tx | Db, workspaceId: string, wf: { id: string; ownerMemberId: string | null },
  patch: { runsPerWeek?: number; minutesPerRun?: number; reworkHoursMonth?: number }) {
  const [existing] = await tx.select().from(schema.workflowCostEstimates).where(eq(schema.workflowCostEstimates.workflowId, wf.id));
  if (existing && existing.method !== 'self_reported') return; // measured estimates (Milestone 4/5) win over interview numbers
  const prev = (existing?.inputsJson ?? {}) as { runs_per_week?: number };
  const runsPerWeek = patch.runsPerWeek ?? prev.runs_per_week;
  const minutesPerRun = patch.minutesPerRun ?? (existing ? Number(existing.minutesPerRun) : undefined);
  if (runsPerWeek === undefined || minutesPerRun === undefined) return;
  const reworkHoursMonth = patch.reworkHoursMonth ?? (existing ? Number(existing.failureReworkHoursMonth) : 0);
  const rate = await rateFor(tx, workspaceId, wf.ownerMemberId);
  const c = selfReportedCost({ runsPerWeek, minutesPerRun, hourlyRate: rate.rate, reworkHoursMonth });
  const values = {
    workflowId: wf.id, method: 'self_reported' as const, runsPerMonth: String(c.runsPerMonth), minutesPerRun: String(minutesPerRun),
    minutesSource: 'interview' as const, hourlyRate: String(rate.rate), failureReworkHoursMonth: String(reworkHoursMonth),
    monthlyHours: String(c.monthlyHours), monthlyCost: String(c.monthlyCost), confidence: '0.50',
    inputsJson: { runs_per_week: runsPerWeek, rate_source: rate.source, rate_is_placeholder: rate.placeholder },
    updatedAt: new Date(),
  };
  await tx.insert(schema.workflowCostEstimates).values(values)
    .onConflictDoUpdate({ target: schema.workflowCostEstimates.workflowId, set: values });
}
