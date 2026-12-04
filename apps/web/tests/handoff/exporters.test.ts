import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildSpec, pickBuildTarget, type SpecFacts } from '../../lib/handoff/spec';
import { exportHandoff, toN8n } from '../../lib/handoff/exporters';
import { n8nWorkflowSchema } from '../../lib/handoff/n8n-schema';
import type { RoadmapItem } from '../../lib/mcp/catalog';

const item = (o: Partial<RoadmapItem> = {}): RoadmapItem => ({
  workflow_id: '3f1d2c4b-5a69-4788-9a0b-1c2d3e4f5a6b', workflow_key: 'process:hubspot:default:appointmentscheduled',
  title: 'Move Sales Pipeline deals past "Appointment scheduled"', tier: 'orchestrated', host: 'chatgpt',
  roi_score: 120, monthly_cost: 375, monthly_hours: 7.5, cost_method: 'measured_volume', cost_confidence: 0.7, cost_is_estimate: true,
  cost_basis: '75 a month (counted) × 6 min (typical for this kind of step) at $50/h (placeholder)', pain_score: 3, readiness: 1, friction: 2.2,
  tools: [{ slug: 'hubspot', name: 'HubSpot CRM', path: 'aggregator', via: 'n8n', risk_tier: 'human_approval' },
    { slug: 'quickbooks', name: 'QuickBooks Online', path: 'aggregator', via: 'n8n', risk_tier: 'human_approval' }],
  pattern: 'approve_then_write', allowed_actions: [], suppressed_write_actions: [],
  guardrails: ['Never change deal amounts without approval.', 'Every write waits for a person to approve it.'], ...o,
});
const facts = (o: Partial<SpecFacts> = {}): SpecFacts => ({
  item: item(), currency: 'USD',
  trigger: { kind: 'process_step', map: 'Sales Pipeline', step: 'Appointment scheduled', nextStep: 'Qualified to buy', app: 'hubspot' },
  catalog: new Map([
    ['hubspot', { name: 'HubSpot CRM', readCapabilities: ['deals.read', 'contacts.read'], writeCapabilities: ['deals.update'] }],
    ['quickbooks', { name: 'QuickBooks Online', readCapabilities: ['customers.read'], writeCapabilities: ['invoices.create'] }],
  ]),
  approver: 'Dana (owner)', neverSendToAi: ['bank details'], successMetric: 'hours saved', ...o,
});

const GOLDEN = path.join(import.meta.dirname, 'golden');
const golden = (name: string, actual: string) => {
  const f = path.join(GOLDEN, name);
  if (process.env.UPDATE_GOLDEN || !existsSync(f)) writeFileSync(f, actual);
  expect(actual).toBe(readFileSync(f, 'utf8'));
};

describe('handoff exporters', () => {
  const spec = buildSpec(facts(), 'n8n');

  it('builds an ordered spec with approval before the write and the shadow test', () => {
    expect(spec.steps.map((s) => `${s.kind}:${s.app}`)).toEqual(['read:hubspot', 'read:quickbooks', 'draft:ai', 'approval:approval', 'write:quickbooks', 'log:log']);
    expect(spec.shadow_test).toMatchObject({ runs_required: 10, time_limit_hours: 24 });
    expect(spec.guardrail).toContain('Never send bank details to the AI step.');
    expect(spec).toMatchObject({ expected_monthly_hours_saved: 5.25, expected_monthly_cost_saved: 262.5 });
  });

  it('golden files: n8n, Make, Zapier, Codex', () => {
    golden('n8n.json', exportHandoff(spec, 'n8n_workflow_json'));
    golden('make.json', exportHandoff({ ...spec, build_target: 'make' }, 'make_blueprint_json'));
    golden('zapier.md', exportHandoff({ ...spec, build_target: 'zapier' }, 'zapier_steps_md'));
    golden('codex.md', exportHandoff(buildSpec(facts({ item: item({ tier: 'custom_or_local_agent' }) }), 'custom_code'), 'codex_prompt_md'));
    golden('assistant.md', exportHandoff(buildSpec(facts(), 'native_connector'), 'codex_prompt_md'));
  });

  it('n8n export validates against the workflow schema, wires every node, and gates writes on shadow mode', () => {
    const wf = n8nWorkflowSchema.parse(JSON.parse(exportHandoff(spec, 'n8n_workflow_json')));
    const reached = new Set([wf.nodes[0].name]);
    for (const c of Object.values(wf.connections)) c.main.flat().forEach((t) => reached.add(t.node));
    expect([...reached].sort()).toEqual(wf.nodes.map((n) => n.name).sort());
    const gate = wf.connections['Shadow mode on?'].main;
    expect(gate[0][0].node).toBe('Log draft only (shadow)');
    expect(gate[1][0].node).toMatch(/QuickBooks Online/);
    const setNode = wf.nodes.find((n) => n.name === 'Prepare update')!;
    expect(JSON.stringify(setNode.parameters)).toContain('={{ $json.id }}');
  });

  it('preserves trigger fields, checks approval before writing, and maps only permitted AI inputs', () => {
    const n8n = toN8n(spec);
    expect(n8n.nodes.find((n) => n.name === 'Shadow mode')?.parameters).toMatchObject({ includeOtherFields: true });
    const gate = n8n.nodes.find((n) => n.name === 'Shadow mode on?')!;
    expect(JSON.stringify(gate.parameters)).toContain('json.shadow !== false || $json.data?.approved !== true');
    expect(JSON.stringify(n8n.nodes.find((n) => n.type.endsWith('.openAi')))).toContain('JSON.stringify($json.stacklens_ai_input ?? {})');
    const make = JSON.parse(exportHandoff(spec, 'make_blueprint_json'));
    const router = make.flow.find((m: any) => m.module === 'builtin:BasicRouter');
    expect(router.routes[1].flow[0].filter.conditions).toEqual([[
      { a: expect.stringMatching(/\.shadow\}\}$/), o: 'text:equal', b: 'false' },
      { a: expect.stringMatching(/\.data\.approved\}\}$/), o: 'text:equal', b: 'true' },
    ]]);
    expect(JSON.stringify(make.flow.find((m: any) => m.module === 'openai-gpt-3:CreateCompletion'))).toContain('.data.stacklens_ai_input');
    expect(exportHandoff(spec, 'zapier_steps_md')).toContain('and the approval step returned Approved');
  });

  it('draft-and-review exports never write, and an unknown trigger app becomes a webhook', () => {
    const s = buildSpec(facts({ item: item({ pattern: 'draft_and_review', tools: [{ slug: 'custom:acme', name: 'Acme', path: 'custom_build', risk_tier: 'read_only' }] }),
      trigger: { kind: 'named', pattern: 'A quote is requested' } }), 'n8n');
    expect(s.steps.some((x) => x.kind === 'write')).toBe(false);
    const wf = toN8n(s);
    expect(wf.nodes[0]).toMatchObject({ type: 'n8n-nodes-base.webhook' });
    expect(wf.nodes.some((n) => n.name === 'Shadow mode on?')).toBe(false);
    const mk = JSON.parse(exportHandoff(s, 'make_blueprint_json'));
    expect(mk.flow.some((m: any) => m.module === 'builtin:BasicRouter')).toBe(false);
  });

  it('the schema rejects broken workflows', () => {
    const wf = JSON.parse(exportHandoff(spec, 'n8n_workflow_json'));
    expect(n8nWorkflowSchema.safeParse({ ...wf, connections: { ...wf.connections, Ghost: { main: [[{ node: 'Nowhere', type: 'main', index: 0 }]] } } }).success).toBe(false);
    expect(n8nWorkflowSchema.safeParse({ ...wf, nodes: [...wf.nodes, wf.nodes[1]] }).success).toBe(false);
    expect(n8nWorkflowSchema.safeParse({ ...wf, nodes: wf.nodes.slice(1) }).success).toBe(false);
  });

  it('build target follows the roadmap tier and the platform already in use', () => {
    expect(pickBuildTarget(item({ tier: 'ready_today' }), [])).toBe('native_connector');
    expect(pickBuildTarget(item(), ['hubspot', 'make', 'zapier'])).toBe('make');
    expect(pickBuildTarget(item(), [])).toBe('native_connector');
    expect(pickBuildTarget(item({ tier: 'custom_or_local_agent' }), ['zapier'])).toBe('native_connector');
  });

  it('is deterministic', () => {
    expect(exportHandoff(spec, 'n8n_workflow_json')).toBe(exportHandoff(buildSpec(facts(), 'n8n'), 'n8n_workflow_json'));
  });
});
