// build_integration_roadmap: joins the run's stack, workflows, costs and automations against the catalog.
import { eq } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { DEFAULT_MINUTES_TO_FIX, PLACEHOLDER_HOURLY_RATE, recomputeRun, round2, type CostInputs } from '../cost/model';
import { pickFirstDomino, rankRoadmap, roadmapMarkdown, type Host, type WorkflowIn } from '../mcp/catalog';
import type { MemberContext } from './members';
import { requireRun } from './runs';
import { activeWorkflows, assistantCanReach, isHighRisk, loadCatalog } from './stack';

export async function buildRoadmap(ctx: MemberContext, input: { audit_run_id: string; target_hosts?: Host[] }) {
  const run = await requireRun(ctx, input.audit_run_id);
  return db().transaction(async (tx) => {
    const [ws] = await tx.select().from(schema.workspaces).where(eq(schema.workspaces.id, run.workspaceId));
    const catalog = await loadCatalog(tx);
    const bySlug = new Map(catalog.map((c) => [c.slug, c]));
    const tools = await tx.select().from(schema.discoveredTools).where(eq(schema.discoveredTools.auditRunId, run.id));
    // Re-price every workflow first: the rate, the defaults table or a scan may have changed since the last estimate.
    const ests = await recomputeRun(tx, run.id, run.workspaceId);
    const wfs = await activeWorkflows(tx, run.id);
    const estBy = new Map(ests.map((e) => [e.workflowId, e]));
    const autos = await tx.select().from(schema.automationInventory).where(eq(schema.automationInventory.auditRunId, run.id));
    const rate = ws.defaultHourlyRate !== null ? Number(ws.defaultHourlyRate) : null;
    const deploy = run.deploymentPrefsJson as { first_domino_key?: string; surface?: string; host_agent?: Host };
    // Connections only another assistant has are no use to this user. The interview can name a different one to work in.
    const named = deploy.surface && deploy.surface !== 'inside_existing_tools' ? deploy.surface as Host : undefined;
    const hosts = input.target_hosts?.length ? input.target_hosts : [named ?? deploy.host_agent ?? 'chatgpt'];
    // A locked delivery surface narrows the hosts we route through.
    const routeHosts = deploy.surface && hosts.includes(deploy.surface as Host) ? [deploy.surface as Host] : hosts;

    const workflows: WorkflowIn[] = wfs.map((w) => {
      const e = estBy.get(w.id);
      return {
        id: w.id, key: w.workflowKey, title: w.title, tools: w.involvedToolSlugs, painScore: w.painScore, riskTier: w.riskTier,
        weeklyHoursEst: w.weeklyHoursEst !== null ? Number(w.weeklyHoursEst) : null,
        estimate: e ? { monthlyHours: Number(e.monthlyHours), monthlyCost: Number(e.monthlyCost), method: e.method, confidence: Number(e.confidence), basis: costBasis(e, ws.currency) } : null,
      };
    });
    const items = rankRoadmap({
      workflows, hosts: routeHosts, hourlyRate: rate,
      tools: tools.map((t) => ({ slug: t.canonicalSlug, name: t.displayName, riskTier: t.riskTier, abandoned: t.verificationStatus === 'abandoned',
        ...(assistantCanReach(t.evidenceSignals) ? { connectedIn: deploy.host_agent ?? 'chatgpt' } : {}),
        exportable: 'agent_read:file' in t.evidenceSignals })),
      catalog: catalog.map((c) => ({ ...c })),
    });
    const first = pickFirstDomino(items, deploy.first_domino_key);

    const effRate = rate ?? PLACEHOLDER_HOURLY_RATE;
    const broken = autos.filter((a) => a.status === 'erroring' || a.status === 'paused' || ((a.runs30d ?? 0) > 0 && (a.failedRuns30d ?? 0) / (a.runs30d ?? 1) > 0.05))
      .map((a) => ({
        automation_id: a.id, name: a.name, platform: a.platformSlug, status: a.status, failed_runs_30d: a.failedRuns30d ?? 0,
        monthly_cost: round2(((a.failedRuns30d ?? 0) * DEFAULT_MINUTES_TO_FIX / 60) * effRate),
        cost_basis: a.failedRuns30d === null ? 'Run history unavailable'
          : `${a.failedRuns30d} failed run${a.failedRuns30d === 1 ? '' : 's'} in 30 days × ${DEFAULT_MINUTES_TO_FIX} min estimated at ${ws.currency} ${effRate}/h (${rate === null ? 'placeholder' : 'team rate'})`,
      }))
      .sort((a, b) => b.monthly_cost - a.monthly_cost || a.name.localeCompare(b.name));

    const governance_matrix = tools.filter((t) => t.verificationStatus !== 'abandoned').map((t) => {
      const c = bySlug.get(t.canonicalSlug);
      return {
        tool: t.canonicalSlug, name: t.displayName, risk_tier: t.riskTier, high_risk: isHighRisk(c),
        writes_allowed: t.riskTier === 'autonomous_safe' ? 'autonomous' : t.riskTier === 'read_only' ? 'none (draft and review)' : 'after approval',
        guardrail: c?.recommendedGuardrail ?? 'Unknown tool: treat as read-only until reviewed.',
      };
    });

    const workflow_costs = items.filter((i) => i.cost_method !== 'unpriced').map((i) => ({
      workflow_id: i.workflow_id, title: i.title, monthly_hours: i.monthly_hours, monthly_cost: i.monthly_cost, currency: ws.currency,
      method: i.cost_method as 'measured_volume' | 'self_reported' | 'blended', confidence: i.cost_confidence, basis: i.cost_basis,
    }));

    const summary_markdown = roadmapMarkdown({ first, items, currency: ws.currency, rateIsPlaceholder: rate === null, broken });
    const result = {
      audit_run_id: run.id,
      first_domino: first ?? {},
      ready_today: items.filter((i) => i.tier === 'ready_today'),
      orchestrated: items.filter((i) => i.tier === 'orchestrated'),
      custom_or_local_agent: items.filter((i) => i.tier === 'custom_or_local_agent'),
      governance_matrix, summary_markdown, workflow_costs, broken_automations: broken,
    };
    await tx.update(schema.auditRuns).set({ roadmapJson: result, summaryMarkdown: summary_markdown, status: 'completed', updatedAt: new Date() })
      .where(eq(schema.auditRuns.id, run.id));
    return result;
  });
}

/** One line saying what a cost rests on, e.g. "42 a month (counted) × 6 min (typical for this kind of step) at $20/h (placeholder)". */
type BasisFields = Pick<typeof schema.workflowCostEstimates.$inferSelect,
  'inputsJson' | 'minutesSource' | 'failureReworkHoursMonth' | 'runsPerMonth' | 'minutesPerRun' | 'hourlyRate'>;

export function costBasis(e: BasisFields, currency: string) {
  const i = e.inputsJson as CostInputs & { runs_source?: string; rate_source?: string };
  const runs = i.runs_source === 'measured:agent_count' ? 'counted by your AI assistant' : i.runs_source?.startsWith('measured') ? 'counted' : i.runs_source === 'frequency' ? 'from how often it happens' : 'as told';
  const mins = e.minutesSource === 'interview' ? 'as told' : 'typical for this kind of step';
  const rate = i.rate_source === 'placeholder' ? 'placeholder' : i.rate_source === 'member' ? "owner's rate" : 'team rate';
  const cur = currency === 'USD' ? '$' : `${currency} `;
  const reworkHours = Number(e.failureReworkHoursMonth);
  let rework = '';
  if (reworkHours > 0) {
    const basis = i.interview?.rework_hours_month !== undefined ? 'interview'
      : i.automation_failures ? `${i.automation_failures.failed_runs_30d} failed runs × ${DEFAULT_MINUTES_TO_FIX} min estimated` : 'estimated';
    rework = ` + ${reworkHours} h rework (${basis})`;
  }
  return `${Number(e.runsPerMonth)} a month (${runs}) × ${Number(e.minutesPerRun)} min (${mins})${rework} at ${cur}${Number(e.hourlyRate)}/h (${rate})`;
}
