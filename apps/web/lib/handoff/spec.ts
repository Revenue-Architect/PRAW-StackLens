// Build spec for one roadmap item (spec §11). Pure: the service gathers the facts, this shapes them.
import type { Pattern, RoadmapItem } from '../mcp/catalog';
import { round2 } from '../cost/model';

export type BuildTarget = 'native_connector' | 'zapier' | 'make' | 'n8n' | 'custom_code';
export type ExportFormat = 'n8n_workflow_json' | 'make_blueprint_json' | 'zapier_steps_md' | 'codex_prompt_md';
export const FORMAT_FOR: Record<BuildTarget, ExportFormat> = {
  native_connector: 'codex_prompt_md', custom_code: 'codex_prompt_md', n8n: 'n8n_workflow_json', make: 'make_blueprint_json', zapier: 'zapier_steps_md',
};

export type StepKind = 'read' | 'draft' | 'approval' | 'write' | 'log';
export type SpecStep = { n: number; kind: StepKind; app: string; app_name: string; action: string; detail: string; mapping?: Record<string, string> };
export type ShadowTest = { runs_required: 10; time_limit_hours: number; mode: 'shadow'; pass_criteria: string; checklist: string[] };
export type BuildSpec = {
  workflow_id: string; workflow_key: string; title: string; build_target: BuildTarget; host: string; pattern: Pattern;
  trigger: { app: string; app_name: string; event: string; detail: string };
  steps: SpecStep[]; guardrail: string; rollback: string; shadow_test: ShadowTest;
  expected_monthly_hours_saved: number; expected_monthly_cost_saved: number; monthly_cost_today: number; cost_basis: string; currency: string;
  approver: string | null; never_send_to_ai: string[]; success_metric: string | null;
};

export type SpecFacts = {
  item: RoadmapItem; currency: string;
  trigger: { kind: 'process_step'; map: string; step: string; nextStep: string | null; app: string }
    | { kind: 'automation_handoff'; automation: string; platform: string; map: string; app: string }
    | { kind: 'named'; pattern: string };
  catalog: Map<string, { name: string; readCapabilities: string[]; writeCapabilities: string[] }>;
  approver: string | null; neverSendToAi: string[]; successMetric: string | null;
};

/** Share of today's hours an automation with this pattern takes off people. Conservative; shown as an estimate. */
export const SAVINGS_SHARE: Record<Pattern, number> = { draft_and_review: 0.5, approve_then_write: 0.7, autonomous: 0.9 };

/** Spec §11: native/official MCP → native_connector; aggregator → the platform the business already runs, else n8n; custom → custom_code. */
export function pickBuildTarget(item: RoadmapItem, platformsInUse: string[]): BuildTarget {
  if (item.tier === 'ready_today') return 'native_connector';
  if (item.tier === 'custom_or_local_agent') return 'custom_code';
  return (platformsInUse.find((p) => p === 'zapier' || p === 'make' || p === 'n8n') as BuildTarget | undefined) ?? 'n8n';
}

const cap = (s: string | undefined, fallback: string) => (s ?? fallback).replace(/[._]/g, ' ');

export function buildSpec(f: SpecFacts, target: BuildTarget): BuildSpec {
  const { item } = f;
  const name = (slug: string) => item.tools.find((t) => t.slug === slug)?.name ?? f.catalog.get(slug)?.name ?? slug;
  const triggerApp = f.trigger.kind === 'named' ? item.tools[0]?.slug ?? 'manual' : f.trigger.app;
  const others = item.tools.map((t) => t.slug).filter((s) => s !== triggerApp);
  const writeApp = others.find((s) => f.catalog.get(s)?.writeCapabilities.length) ?? triggerApp;
  const readOf = (s: string) => f.catalog.get(s)?.readCapabilities[0];
  const writeOf = (s: string) => f.catalog.get(s)?.writeCapabilities[0];

  const trigger = f.trigger.kind === 'process_step'
    ? { app: triggerApp, app_name: name(triggerApp), event: 'record_stage_changed', detail: `A ${f.trigger.map} item reaches "${f.trigger.step}"` }
    : f.trigger.kind === 'automation_handoff'
      ? { app: triggerApp, app_name: name(triggerApp), event: 'record_created', detail: `"${f.trigger.automation}" (${f.trigger.platform}) creates an item in ${f.trigger.map}` }
      : { app: triggerApp, app_name: triggerApp === 'manual' ? 'Schedule' : name(triggerApp), event: triggerApp === 'manual' ? 'schedule' : 'record_changed', detail: f.trigger.pattern };

  const target_stage = f.trigger.kind === 'process_step' ? f.trigger.nextStep ?? 'the next stage' : null;
  const steps: Omit<SpecStep, 'n'>[] = [];
  if (triggerApp !== 'manual') steps.push({ kind: 'read', app: triggerApp, app_name: name(triggerApp), action: cap(readOf(triggerApp), 'read record'),
    detail: 'Fetch the full record that fired the trigger', mapping: { record_id: '{{trigger.id}}' } });
  for (const s of others) steps.push({ kind: 'read', app: s, app_name: name(s), action: cap(readOf(s), 'look up'),
    detail: `Look up the matching record in ${name(s)}`, mapping: { match_on: '{{record.email || record.name}}' } });
  steps.push({ kind: 'draft', app: 'ai', app_name: 'AI step', action: 'draft update',
    detail: target_stage ? `Draft what a person would do to move it to "${target_stage}"` : 'Draft the update a person would make',
    mapping: { record_id: '{{record.id}}', ...(target_stage ? { next_stage: target_stage } : {}), summary: '{{draft.summary}}', changes: '{{draft.changes}}' } });
  if (item.pattern !== 'autonomous') steps.push({ kind: 'approval', app: 'approval', app_name: f.approver ?? 'Approver', action: 'approve draft',
    detail: item.pattern === 'draft_and_review' ? `${f.approver ?? 'The owner'} reviews the draft and applies it by hand` : `${f.approver ?? 'The owner'} approves or rejects the draft` });
  if (item.pattern !== 'draft_and_review') steps.push({ kind: 'write', app: writeApp, app_name: name(writeApp), action: cap(writeOf(writeApp), 'update record'),
    detail: `Apply the approved change in ${name(writeApp)}`, mapping: { record_id: '{{record.id}}', changes: '{{draft.changes}}' } });
  steps.push({ kind: 'log', app: 'log', app_name: 'Run log', action: 'log run', detail: 'Record input, draft, decision and any write with the previous value' });

  const guardrail = [
    ...item.guardrails,
    ...(f.neverSendToAi.length ? [`Never send ${f.neverSendToAi.join(', ')} to the AI step.`] : []),
    'Writes only through the steps above; any other write stops the run.',
  ].join(' ');
  const saved = round2(item.monthly_hours * SAVINGS_SHARE[item.pattern]);
  return {
    workflow_id: item.workflow_id, workflow_key: item.workflow_key, title: item.title, build_target: target, host: item.host, pattern: item.pattern,
    trigger, steps: steps.map((s, i) => ({ n: i + 1, ...s })), guardrail,
    rollback: 'Switch the workflow off. Every write is logged with the record id and its previous value, so a person can put it back. In shadow mode nothing is written.',
    shadow_test: shadowTest(item.pattern),
    expected_monthly_hours_saved: saved, expected_monthly_cost_saved: round2(item.monthly_cost * SAVINGS_SHARE[item.pattern]),
    monthly_cost_today: item.monthly_cost, cost_basis: item.cost_basis, currency: f.currency,
    approver: f.approver, never_send_to_ai: f.neverSendToAi, success_metric: f.successMetric,
  };
}

export function shadowTest(pattern: Pattern): ShadowTest {
  return {
    runs_required: 10, time_limit_hours: 24, mode: 'shadow',
    pass_criteria: 'All 10 drafts match what a person would have done (or need only a trivial edit), zero writes outside the guardrail, zero failed runs. Any miss: fix it and run all 10 again inside the same 24 hours.',
    checklist: [
      'Turn on with shadow mode ON (drafts are logged, nothing is written)',
      'Let 10 real items run through within 24 hours',
      'Compare each draft with what the person actually did',
      'Confirm the run log shows zero writes',
      pattern === 'draft_and_review' ? 'Pass: keep it in draft-and-review and hand drafts to the team' : 'Pass: switch shadow mode OFF to go live',
    ],
  };
}
