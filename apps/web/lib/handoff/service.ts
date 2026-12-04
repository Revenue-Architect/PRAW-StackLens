// generate_automation_handoff: roadmap item → build spec → export, saved as an automation_handoffs row.
import { and, eq, sql } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { UserFacingError } from '../audit/errors';
import type { MemberContext } from '../audit/members';
import { requireRun } from '../audit/runs';
import { buildRoadmap } from '../audit/roadmap';
import { loadCatalog } from '../audit/stack';
import type { RoadmapItem } from '../mcp/catalog';
import { exportHandoff } from './exporters';
import { buildSpec, FORMAT_FOR, pickBuildTarget, type BuildTarget, type SpecFacts } from './spec';

export async function generateHandoff(ctx: MemberContext, input: { audit_run_id: string; workflow_id?: string; build_target?: BuildTarget }) {
  const run = await requireRun(ctx, input.audit_run_id);
  const roadmap = await buildRoadmap(ctx, { audit_run_id: run.id });
  const items = [...roadmap.ready_today, ...roadmap.orchestrated, ...roadmap.custom_or_local_agent] as RoadmapItem[];
  const first = roadmap.first_domino as Partial<RoadmapItem>;
  const item: RoadmapItem | undefined = input.workflow_id ? items.find((i) => i.workflow_id === input.workflow_id) : first.workflow_id ? (first as RoadmapItem) : undefined;
  if (!item) throw new UserFacingError(input.workflow_id ? 'That workflow is not on this audit\'s roadmap.' : 'No workflows on the roadmap yet. Run a scan or answer the interview first.', 'not_found');

  const [wf] = await db().select().from(schema.discoveredWorkflows).where(eq(schema.discoveredWorkflows.id, item.workflow_id));
  const [est] = await db().select().from(schema.workflowCostEstimates).where(eq(schema.workflowCostEstimates.workflowId, wf.id));
  const [ws] = await db().select().from(schema.workspaces).where(eq(schema.workspaces.id, run.workspaceId));
  const catalog = await loadCatalog();
  const platforms = await db().select({ p: schema.automationInventory.platformSlug, n: sql<number>`count(*)::int` }).from(schema.automationInventory)
    .where(eq(schema.automationInventory.auditRunId, run.id)).groupBy(schema.automationInventory.platformSlug).orderBy(sql`count(*) desc`, schema.automationInventory.platformSlug);

  const measured = (est?.inputsJson as { measured?: { step?: string } } | undefined)?.measured;
  let trigger: SpecFacts['trigger'] = { kind: 'named', pattern: wf.triggerPattern };
  if (wf.processMapId) {
    const [map] = await db().select().from(schema.processMaps).where(eq(schema.processMaps.id, wf.processMapId));
    const steps = map ? await db().select().from(schema.processSteps).where(eq(schema.processSteps.processMapId, map.id)).orderBy(schema.processSteps.position) : [];
    if (map && wf.workflowKey.startsWith('handoff:')) {
      const [, platform, externalId] = wf.workflowKey.split(':');
      const [auto] = await db().select().from(schema.automationInventory).where(and(eq(schema.automationInventory.auditRunId, run.id),
        eq(schema.automationInventory.platformSlug, platform), eq(schema.automationInventory.externalId, externalId)));
      trigger = { kind: 'automation_handoff', automation: auto?.name ?? platform, platform, map: map.name, app: map.sourceToolSlug };
    } else if (map) {
      const idx = steps.findIndex((s) => s.name === measured?.step);
      trigger = { kind: 'process_step', map: map.name, step: measured?.step ?? steps[0]?.name ?? map.name, nextStep: idx >= 0 ? steps[idx + 1]?.name ?? null : null, app: map.sourceToolSlug };
    }
  }

  const gov = run.governanceRulesJson as { approvals?: { approver?: string }; data_rules?: { never_send_to_ai?: string[] } };
  const deploy = run.deploymentPrefsJson as { success_metric?: { metric: string; target?: string } };
  const target = input.build_target ?? pickBuildTarget(item, platforms.map((p) => p.p));
  const spec = buildSpec({
    item, currency: ws.currency, trigger, catalog: new Map(catalog.map((c) => [c.slug, c])),
    approver: gov.approvals?.approver ?? null, neverSendToAi: gov.data_rules?.never_send_to_ai ?? [],
    successMetric: deploy.success_metric ? `${deploy.success_metric.metric.replace(/_/g, ' ')}${deploy.success_metric.target ? `: ${deploy.success_metric.target}` : ''}` : null,
  }, target);
  const format = FORMAT_FOR[target];
  const payload = exportHandoff(spec, format);

  const [row] = await db().insert(schema.automationHandoffs).values({
    auditRunId: run.id, workflowId: wf.id, buildTarget: target, buildSpecJson: spec as unknown as Record<string, unknown>, exportFormat: format,
    status: 'exported', createdByMemberId: ctx.memberId,
  }).returning({ id: schema.automationHandoffs.id });

  const money = (n: number) => `${ws.currency === 'USD' ? '$' : `${ws.currency} `}${Math.round(n).toLocaleString('en-US')}`;
  const summary_markdown = [
    `# Build: ${spec.title}`,
    `Costs ${money(spec.monthly_cost_today)}/month today (${spec.cost_basis}). Expected to save about ${spec.expected_monthly_hours_saved} h and ${money(spec.expected_monthly_cost_saved)} a month.`,
    `Build with **${target.replace(/_/g, ' ')}** · export: \`${format}\` · pattern: ${spec.pattern.replace(/_/g, ' ')}.`,
    `\n**Trigger:** ${spec.trigger.app_name}: ${spec.trigger.detail}`,
    ...spec.steps.map((s) => `${s.n}. ${s.app_name}: ${s.detail}`),
    `\n**Guardrail:** ${spec.guardrail}`,
    `\n**Shadow test:** ${spec.shadow_test.runs_required} real runs within ${spec.shadow_test.time_limit_hours} hours, shadow mode on.`,
    ...spec.shadow_test.checklist.map((c) => `- [ ] ${c}`),
    `\nPass: ${spec.shadow_test.pass_criteria}`,
  ].join('\n');

  return {
    handoff_id: row.id, workflow_id: wf.id, workflow_title: spec.title, build_target: target,
    expected_monthly_hours_saved: spec.expected_monthly_hours_saved, expected_monthly_cost_saved: spec.expected_monthly_cost_saved,
    trigger: spec.trigger, steps: spec.steps, guardrail: spec.guardrail, rollback: spec.rollback,
    shadow_test: { runs_required: spec.shadow_test.runs_required, time_limit_hours: spec.shadow_test.time_limit_hours, pass_criteria: spec.shadow_test.pass_criteria, checklist: spec.shadow_test.checklist },
    export_format: format, export_payload: payload, summary_markdown,
  };
}
