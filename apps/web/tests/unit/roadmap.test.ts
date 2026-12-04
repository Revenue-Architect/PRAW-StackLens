import { describe, expect, it } from 'vitest';
import { pickFirstDomino, rankRoadmap, toolPath, type CatalogEntry, type WorkflowIn } from '../../lib/mcp/catalog';

const entry = (slug: string, over: Partial<CatalogEntry> = {}): CatalogEntry => ({
  slug, name: slug, category: 'crm', officialMcpUrl: null, chatgptConnectorAvailable: false, claudeConnectorAvailable: false,
  hermesSkillOrMcp: null, managedAggregatorOptions: [], webhookSupport: false, readCapabilities: ['read_records'],
  writeCapabilities: ['update_record', 'send_email'], recommendedGuardrail: `${slug} guardrail`, ...over,
});
const catalog = [
  entry('hubspot', { chatgptConnectorAvailable: true }),
  entry('quickbooks', { category: 'accounting', officialMcpUrl: 'https://mcp.example/qbo' }),
  entry('pipedrive', { managedAggregatorOptions: ['zapier'] }),
];
const wf = (over: Partial<WorkflowIn>): WorkflowIn => ({
  id: over.key ?? 'w', key: 'w', title: 'W', tools: [], painScore: 3, weeklyHoursEst: null, riskTier: 'review_required', estimate: null, ...over,
});
const tools = [
  { slug: 'hubspot', name: 'HubSpot', riskTier: 'human_approval' as const, abandoned: false },
  { slug: 'quickbooks', name: 'QuickBooks', riskTier: 'read_only' as const, abandoned: false },
  { slug: 'pipedrive', name: 'Pipedrive', riskTier: 'autonomous_safe' as const, abandoned: false },
];

describe('roadmap ranking', () => {
  it('maps paths to the spec readiness and friction weights', () => {
    expect(toolPath(catalog[0], 'chatgpt')).toMatchObject({ kind: 'native_connector', readiness: 1.3, friction: 1.0 });
    expect(toolPath(catalog[1], 'chatgpt')).toMatchObject({ kind: 'official_mcp', readiness: 1.3, friction: 1.5 });
    expect(toolPath(catalog[2], 'chatgpt')).toMatchObject({ kind: 'aggregator', readiness: 1.0, friction: 2.2 });
    expect(toolPath(undefined, 'chatgpt')).toMatchObject({ kind: 'custom_build', readiness: 0.75, friction: 3.5 });
  });

  it('computes roi = cost * (1 + 0.1 (pain - 3)) * readiness / friction', () => {
    const [item] = rankRoadmap({ workflows: [wf({ key: 'a', tools: ['hubspot'], painScore: 5, estimate: { monthlyCost: 1000, monthlyHours: 20, method: 'self_reported', confidence: 0.5 } })], tools, catalog, hosts: ['chatgpt'], hourlyRate: 50 });
    expect(item.roi_score).toBe(1560); // 1000 * 1.2 * 1.3 / 1.0
    expect(item.tier).toBe('ready_today');
  });

  it('falls back to weekly hours x 4.33 x rate when no estimate exists', () => {
    const [item] = rankRoadmap({ workflows: [wf({ key: 'a', tools: ['pipedrive'], weeklyHoursEst: 2 })], tools, catalog, hosts: ['chatgpt'], hourlyRate: 40 });
    expect(item.monthly_cost).toBe(346.4);
    expect(item.tier).toBe('orchestrated');
  });

  it('is deterministic for the same inputs', () => {
    const ws = ['a', 'b', 'c', 'd'].map((k, i) => wf({ key: k, title: k, tools: [['hubspot', 'quickbooks', 'pipedrive', 'acme'][i]], weeklyHoursEst: 3 }));
    const one = rankRoadmap({ workflows: ws, tools, catalog, hosts: ['chatgpt', 'claude'], hourlyRate: 60 });
    const two = rankRoadmap({ workflows: [...ws].reverse(), tools, catalog, hosts: ['chatgpt', 'claude'], hourlyRate: 60 });
    expect(two).toEqual(one);
  });

  it('governance override: a read_only tool never gets write actions', () => {
    const [item] = rankRoadmap({ workflows: [wf({ key: 'bills', tools: ['quickbooks', 'hubspot'], weeklyHoursEst: 5 })], tools, catalog, hosts: ['chatgpt'], hourlyRate: 50 });
    expect(item.pattern).toBe('draft_and_review');
    expect(item.allowed_actions.some((a) => /update_record|send_email/.test(a))).toBe(false);
    expect(item.allowed_actions).toContain('draft_for_human_review');
    expect(item.suppressed_write_actions).toContain('quickbooks.update_record');
  });

  it('only fully autonomous_safe workflows run writes on their own', () => {
    const [auto] = rankRoadmap({ workflows: [wf({ key: 'x', tools: ['pipedrive'], weeklyHoursEst: 1, riskTier: 'autonomous_safe' })], tools, catalog, hosts: ['chatgpt'], hourlyRate: 50 });
    expect(auto.pattern).toBe('autonomous');
    const [mixed] = rankRoadmap({ workflows: [wf({ key: 'y', tools: ['pipedrive', 'hubspot'], weeklyHoursEst: 1 })], tools, catalog, hosts: ['chatgpt'], hourlyRate: 50 });
    expect(mixed.pattern).toBe('approve_then_write');
  });

  it("First Domino prefers the team's pick, then the best non-custom item", () => {
    const items = rankRoadmap({ workflows: [
      wf({ key: 'custom', tools: ['acme'], weeklyHoursEst: 100 }), wf({ key: 'crm', tools: ['hubspot'], weeklyHoursEst: 1 }),
    ], tools, catalog, hosts: ['chatgpt'], hourlyRate: 50 });
    expect(pickFirstDomino(items)?.workflow_key).toBe('crm');
    expect(pickFirstDomino(items, 'custom')?.workflow_key).toBe('custom');
  });
});
