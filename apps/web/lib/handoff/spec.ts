// Build spec for one roadmap item (spec §11). Pure: the service gathers the facts, this shapes them.
import { CONNECTED_VIA, HOST_NAME, type Host, type Pattern, type RoadmapItem } from '../mcp/catalog';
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
  /** How the assistant reaches each app: already connected, a connector it can add, or not at all. */
  access: { app_name: string; status: 'connected' | 'connector_available' | 'export' | 'none' }[];
  /** How people do this work now, as the user described it. */ done_today: string | null;
};

export type SpecFacts = {
  item: RoadmapItem; currency: string;
  trigger: { kind: 'process_step'; map: string; step: string; nextStep: string | null; app: string }
    | { kind: 'automation_handoff'; automation: string; platform: string; map: string; app: string }
    | { kind: 'named'; pattern: string };
  catalog: Map<string, { name: string; readCapabilities: string[]; writeCapabilities: string[] }>;
  approver: string | null; neverSendToAi: string[]; successMetric: string | null; doneToday?: string | null;
};

/** Share of today's hours an automation with this pattern takes off people. Conservative; shown as an estimate. */
export const SAVINGS_SHARE: Record<Pattern, number> = { draft_and_review: 0.5, approve_then_write: 0.7, autonomous: 0.9 };

/**
 * Spec §11: the AI assistant runs the work itself (native_connector), unless no connector reaches the tools and the
 * business already runs an automation platform that does. Nobody is sent to a platform they do not use.
 */
export function pickBuildTarget(item: RoadmapItem, platformsInUse: string[]): BuildTarget {
  const platform = platformsInUse.find((p) => p === 'zapier' || p === 'make' || p === 'n8n') as BuildTarget | undefined;
  return platform && item.tier === 'orchestrated' && !item.tools.some((t) => t.path === 'export_file') ? platform : 'native_connector';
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

  const access = item.tools.map((t) => ({ slug: t.slug, app_name: t.name, status: t.via === CONNECTED_VIA[item.host as Host] ? 'connected' as const
    : t.path === 'native_connector' || t.path === 'official_mcp' ? 'connector_available' as const : t.path === 'export_file' ? 'export' as const : 'none' as const }));
  // The assistant cannot open an app it has no connection to; it works from an export or from what the person gives it.
  const reach = (s: string) => target === 'native_connector' ? access.find((a) => a.slug === s)?.status ?? 'connected' : 'connected';
  const byHand = (s: string) => reach(s) === 'export' || reach(s) === 'none';

  const target_stage = f.trigger.kind === 'process_step' ? f.trigger.nextStep ?? 'the next stage' : null;
  const steps: Omit<SpecStep, 'n'>[] = [];
  if (triggerApp !== 'manual') steps.push({ kind: 'read', app: triggerApp, app_name: name(triggerApp), action: cap(readOf(triggerApp), 'read record'),
    detail: target === 'native_connector' ? (reach(triggerApp) === 'export' ? `Read the record in the latest export or scan from ${name(triggerApp)}`
      : reach(triggerApp) === 'none' ? `Ask the person for the record from ${name(triggerApp)}` : `Open the full record in ${name(triggerApp)}`) : 'Fetch the full record that fired the trigger', mapping: { record_id: '{{trigger.id}}' } });
  for (const s of others) steps.push({ kind: 'read', app: s, app_name: name(s), action: cap(readOf(s), 'look up'),
    detail: reach(s) === 'export' ? `Find the matching record in the latest export or scan from ${name(s)}`
      : reach(s) === 'none' ? `Ask the person what ${name(s)} shows for it` : `Look up the matching record in ${name(s)}`, mapping: { match_on: '{{record.email || record.name}}' } });
  steps.push({ kind: 'draft', app: 'ai', app_name: target === 'native_connector' ? HOST_NAME[item.host] : 'AI step', action: 'draft update',
    detail: target_stage ? `Draft what a person would do to move it to "${target_stage}"` : 'Draft the update a person would make',
    mapping: { record_id: '{{record.id}}', ...(target_stage ? { next_stage: target_stage } : {}), summary: '{{draft.summary}}', changes: '{{draft.changes}}' } });
  if (item.pattern !== 'autonomous') steps.push({ kind: 'approval', app: 'approval', app_name: f.approver ?? 'Approver', action: 'approve draft',
    detail: item.pattern === 'draft_and_review' ? `${f.approver ?? 'The owner'} reviews the draft and applies it by hand` : `${f.approver ?? 'The owner'} approves or rejects the draft` });
  if (item.pattern !== 'draft_and_review') steps.push({ kind: 'write', app: writeApp, app_name: name(writeApp), action: cap(writeOf(writeApp), 'update record'),
    detail: byHand(writeApp) ? `Give the person the exact change to make in ${name(writeApp)}` : `Apply the approved change in ${name(writeApp)}`, mapping: { record_id: '{{record.id}}', changes: '{{draft.changes}}' } });
  steps.push({ kind: 'log', app: 'log', app_name: 'Run log', action: 'log run', detail: 'Record input, draft, decision and any write with the previous value' });

  const guardrail = [
    ...item.guardrails,
    ...(f.neverSendToAi.length ? [target === 'native_connector' ? `Do not open or use ${f.neverSendToAi.join(', ')}.` : `Never send ${f.neverSendToAi.join(', ')} to the AI step.`] : []),
    'Writes only through the steps above; any other write stops the run.',
  ].join(' ');
  const saved = round2(item.monthly_hours * SAVINGS_SHARE[item.pattern]);
  return {
    workflow_id: item.workflow_id, workflow_key: item.workflow_key, title: item.title, build_target: target, host: item.host, pattern: item.pattern,
    trigger, steps: steps.map((s, i) => ({ n: i + 1, ...s })), guardrail,
    rollback: target === 'native_connector' ? 'Stop the scheduled task, if there is one. Keep the previous value of everything changed, so a person can put it back.' : 'Switch the workflow off. Every write is logged with the record id and its previous value, so a person can put it back. In shadow mode nothing is written.',
    shadow_test: target === 'native_connector' ? assistantTest(item.pattern) : shadowTest(item.pattern),
    expected_monthly_hours_saved: saved, expected_monthly_cost_saved: round2(item.monthly_cost * SAVINGS_SHARE[item.pattern]),
    monthly_cost_today: item.monthly_cost, cost_basis: item.cost_basis, currency: f.currency,
    approver: f.approver, never_send_to_ai: f.neverSendToAi, success_metric: f.successMetric,
    access: access.map(({ app_name, status }) => ({ app_name, status })),
    done_today: f.doneToday ?? null,
  };
}

/** The assistant can replay finished items, so the test needs no waiting for new ones. */
function assistantTest(pattern: Pattern): ShadowTest {
  return {
    runs_required: 10, time_limit_hours: 24, mode: 'shadow',
    pass_criteria: 'All 10 drafts match what the person did (or need only a trivial edit) and nothing was changed or sent. Any miss: correct the instructions and run all 10 again.',
    checklist: [
      'Take the last 10 items a person already handled',
      'Draft each one from what was known at the time, changing and sending nothing',
      'Show each draft beside what the person did',
      pattern === 'draft_and_review' ? 'Pass: run it on new items and hand the drafts over' : 'Pass: run it on new items',
    ],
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
