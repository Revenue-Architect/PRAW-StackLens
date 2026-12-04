// Roadmap ranking (docs/ARCHITECTURE-SPEC.md Section 6). rankRoadmap is pure and deterministic.
import type { RiskTier } from '../db/schema';
import { PLACEHOLDER_HOURLY_RATE, WEEKS_PER_MONTH, round2 } from '../cost/model';

export type Host = 'chatgpt' | 'claude' | 'hermes';
export type Tier = 'ready_today' | 'orchestrated' | 'custom_or_local_agent';
export type PathKind = 'native_connector' | 'official_mcp' | 'aggregator' | 'webhook' | 'export_file' | 'custom_build';

export type CatalogEntry = {
  slug: string; name: string; category: string;
  officialMcpUrl: string | null; chatgptConnectorAvailable: boolean; claudeConnectorAvailable: boolean; hermesSkillOrMcp: string | null;
  managedAggregatorOptions: string[]; webhookSupport: boolean; readCapabilities: string[]; writeCapabilities: string[]; recommendedGuardrail: string;
};
export type ToolState = { slug: string; name: string; riskTier: RiskTier; abandoned: boolean; /** The assistant that already has a working connection to this tool. */ connectedIn?: Host;
  /** The business has already produced an export, scan or photo from it, so the assistant can work from those. */ exportable?: boolean };
export type WorkflowIn = {
  id: string; key: string; title: string; tools: string[]; painScore: number | null; weeklyHoursEst: number | null; riskTier: RiskTier;
  estimate: { monthlyHours: number; monthlyCost: number; method: 'measured_volume' | 'self_reported' | 'blended'; confidence: number; basis?: string } | null;
};

export const READINESS = { native: 1.3, aggregator: 1.0, custom: 0.75 } as const;
export const FRICTION: Record<PathKind, number> = { native_connector: 1.0, official_mcp: 1.5, aggregator: 2.2, webhook: 2.2, export_file: 2.2, custom_build: 3.5 };

export const HOST_NAME: Record<Host, string> = { chatgpt: 'ChatGPT', claude: 'Claude', hermes: 'Hermes' };
export const CONNECTED_VIA: Record<Host, string> = { chatgpt: 'its ChatGPT connection', claude: 'its Claude connection', hermes: 'its Hermes connection' };

/** The easiest way to reach one tool from one host. */
export function toolPath(c: CatalogEntry | undefined, host: Host): { kind: PathKind; readiness: number; friction: number; via?: string } {
  if (c) {
    const native = host === 'chatgpt' ? c.chatgptConnectorAvailable : host === 'claude' ? c.claudeConnectorAvailable : !!c.hermesSkillOrMcp;
    if (native) return { kind: 'native_connector', readiness: READINESS.native, friction: FRICTION.native_connector, via: host === 'hermes' ? c.hermesSkillOrMcp ?? undefined : `${host} connector` };
    if (c.officialMcpUrl) return { kind: 'official_mcp', readiness: READINESS.native, friction: FRICTION.official_mcp, via: c.officialMcpUrl };
    if (c.managedAggregatorOptions.length) return { kind: 'aggregator', readiness: READINESS.aggregator, friction: FRICTION.aggregator, via: c.managedAggregatorOptions[0] };
    if (c.webhookSupport) return { kind: 'webhook', readiness: READINESS.aggregator, friction: FRICTION.webhook, via: 'webhook' };
  }
  return { kind: 'custom_build', readiness: READINESS.custom, friction: FRICTION.custom_build };
}

const tierOf = (kind: PathKind): Tier =>
  kind === 'native_connector' || kind === 'official_mcp' ? 'ready_today' : kind === 'custom_build' ? 'custom_or_local_agent' : 'orchestrated';

export type Pattern = 'draft_and_review' | 'approve_then_write' | 'autonomous';

export type RoadmapItem = {
  workflow_id: string; workflow_key: string; title: string; tier: Tier; host: Host;
  roi_score: number; monthly_cost: number; monthly_hours: number; cost_method: string; cost_confidence: number; cost_is_estimate: boolean; cost_basis: string;
  pain_score: number; readiness: number; friction: number;
  tools: { slug: string; name: string; path: PathKind; via?: string; risk_tier: RiskTier }[];
  pattern: Pattern; allowed_actions: string[]; suppressed_write_actions: string[]; guardrails: string[];
};

export function rankRoadmap(input: { workflows: WorkflowIn[]; tools: ToolState[]; catalog: CatalogEntry[]; hosts: Host[]; hourlyRate: number | null }) {
  const cat = new Map(input.catalog.map((c) => [c.slug, c]));
  const tools = new Map(input.tools.map((t) => [t.slug, t]));
  const rate = input.hourlyRate ?? PLACEHOLDER_HOURLY_RATE;
  const items: RoadmapItem[] = [];

  for (const w of input.workflows) {
    const slugs = w.tools.filter((s) => !tools.get(s)?.abandoned);
    let best: RoadmapItem | null = null;
    for (const host of input.hosts) {
      // A workflow is only as easy as its hardest tool: friction is the max, readiness the min.
      const paths: ({ slug: string } & ReturnType<typeof toolPath>)[] = slugs.map((s) => {
        if (tools.get(s)?.connectedIn === host) return { slug: s, kind: 'native_connector', readiness: READINESS.native, friction: FRICTION.native_connector, via: CONNECTED_VIA[host] };
        const p = toolPath(cat.get(s), host);
        return p.kind === 'custom_build' && tools.get(s)?.exportable ? { slug: s, kind: 'export_file', readiness: READINESS.aggregator, friction: FRICTION.export_file, via: 'files you export' } : { slug: s, ...p };
      });
      if (!paths.length) paths.push({ slug: '', ...toolPath(undefined, host) });
      const friction = Math.max(...paths.map((p) => p.friction));
      const readiness = Math.min(...paths.map((p) => p.readiness));
      const hardest = paths.find((p) => p.friction === friction)!.kind;

      const monthlyCost = w.estimate ? w.estimate.monthlyCost : w.weeklyHoursEst !== null ? round2(w.weeklyHoursEst * WEEKS_PER_MONTH * rate) : 0;
      const monthlyHours = w.estimate ? w.estimate.monthlyHours : w.weeklyHoursEst !== null ? round2(w.weeklyHoursEst * WEEKS_PER_MONTH) : 0;
      const pain = w.painScore ?? 3;
      const roi = round2((monthlyCost * (1 + 0.1 * (pain - 3)) * readiness) / friction);

      // Governance override: any read_only tool (or a read_only workflow) means draft-and-review, never writes.
      const tiers = [w.riskTier, ...slugs.map((s) => tools.get(s)?.riskTier ?? 'review_required')];
      const pattern: Pattern = tiers.includes('read_only') ? 'draft_and_review'
        : tiers.every((t) => t === 'autonomous_safe') ? 'autonomous' : 'approve_then_write';
      const reads = slugs.flatMap((s) => (cat.get(s)?.readCapabilities ?? []).map((a) => `${s}.${a}`));
      const writes = slugs.flatMap((s) => (cat.get(s)?.writeCapabilities ?? []).map((a) => `${s}.${a}`));
      const allowed = pattern === 'draft_and_review' ? [...reads, 'draft_for_human_review'] : [...reads, ...writes];
      const guardrails = [
        ...slugs.map((s) => cat.get(s)?.recommendedGuardrail).filter((g): g is string => !!g),
        pattern === 'draft_and_review' ? 'Read-only tools in this workflow: the automation drafts, a person reviews and applies.'
          : pattern === 'approve_then_write' ? 'Every write waits for a person to approve it.' : 'Writes run on their own; every run is logged.',
      ];

      const item: RoadmapItem = {
        workflow_id: w.id, workflow_key: w.key, title: w.title, tier: tierOf(hardest), host, roi_score: roi,
        monthly_cost: monthlyCost, monthly_hours: monthlyHours,
        cost_method: w.estimate?.method ?? (w.weeklyHoursEst !== null ? 'self_reported' : 'unpriced'),
        cost_confidence: w.estimate?.confidence ?? (w.weeklyHoursEst !== null ? 0.5 : 0),
        cost_is_estimate: input.hourlyRate === null || w.estimate?.method === 'measured_volume' || (w.estimate?.confidence ?? 0.5) < 0.5,
        cost_basis: w.estimate?.basis ?? (w.weeklyHoursEst !== null ? `${w.weeklyHoursEst} h a week (as told)` : 'not priced yet'),
        pain_score: pain, readiness, friction,
        tools: paths.filter((p) => p.slug).map((p) => ({ slug: p.slug, name: tools.get(p.slug)?.name ?? cat.get(p.slug)?.name ?? p.slug, path: p.kind, via: p.via, risk_tier: tools.get(p.slug)?.riskTier ?? 'review_required' })),
        pattern, allowed_actions: allowed, suppressed_write_actions: pattern === 'draft_and_review' ? writes : [], guardrails: [...new Set(guardrails)],
      };
      if (!best || item.roi_score > best.roi_score) best = item;
    }
    items.push(best!);
  }

  // Deterministic order (spec §6/§10): what the work costs today, then ROI (ease of the path), then key.
  items.sort((a, b) => b.monthly_cost - a.monthly_cost || b.roi_score - a.roi_score || a.workflow_key.localeCompare(b.workflow_key));
  return items;
}

/** First Domino: the team's pick when they made one; otherwise the best-ROI item that isn't a custom build. */
export function pickFirstDomino(items: RoadmapItem[], chosenKey?: string) {
  return items.find((i) => i.workflow_key === chosenKey)
    ?? items.filter((i) => i.tier !== 'custom_or_local_agent' && i.monthly_cost > 0)
      .reduce<RoadmapItem | null>((best, i) => (!best || i.roi_score > best.roi_score ? i : best), null)
    ?? items[0] ?? null;
}

const money = (n: number, cur: string) => `${cur === 'USD' ? '$' : `${cur} `}${Math.round(n).toLocaleString('en-US')}`;

export function roadmapMarkdown(r: { first: RoadmapItem | null; items: RoadmapItem[]; currency: string; rateIsPlaceholder: boolean; broken: { name: string; monthly_cost: number; status?: string; cost_basis?: string }[] }) {
  const cost = (i: RoadmapItem) => i.cost_method === 'unpriced' ? 'not priced yet' : `${money(i.monthly_cost, r.currency)}/mo, ${i.monthly_hours} h/mo`;
  const line = (i: RoadmapItem) => `- **${i.title}** — ${cost(i)} · ${i.tools.map((t) => t.name).join(' + ') || 'no tools named'} · ${i.pattern.replace(/_/g, ' ')}${i.cost_method === 'unpriced' ? '' : `\n  ${i.cost_basis} (confidence ${i.cost_confidence}).`}`;
  const group = (t: Tier, h: string) => {
    const xs = r.items.filter((i) => i.tier === t && i !== r.first);
    return xs.length ? `\n### ${h}\n${xs.map(line).join('\n')}\n` : '';
  };
  return [
    '# StackLens integration roadmap',
    r.first ? `\n## First Domino: ${r.first.title}\n${money(r.first.monthly_cost, r.currency)}/month today: ${r.first.cost_basis} (confidence ${r.first.cost_confidence}). Path: ${r.first.tools.map((t) => `${t.name} via ${t.via ?? t.path.replace(/_/g, ' ')}`).join(', ') || 'custom build'}. Pattern: ${r.first.pattern.replace(/_/g, ' ')}.\n${r.first.guardrails.map((g) => `- ${g}`).join('\n')}` : '\n_No workflows yet. Answer the interview to build the roadmap._',
    r.broken.length ? `\n### Fix first\n${r.broken.map((b) => `- **${b.name}** — ${b.monthly_cost > 0 ? `${money(b.monthly_cost, r.currency)}/mo in rework` : (b.status ?? 'erroring')}${b.cost_basis ? `\n  ${b.cost_basis}.` : ''}`).join('\n')}\n` : '',
    group('ready_today', 'Ready today'), group('orchestrated', 'Needs an export or a link between apps'), group('custom_or_local_agent', 'No direct connection yet'),
    r.rateIsPlaceholder ? `\n_Costs use a placeholder rate of $${PLACEHOLDER_HOURLY_RATE}/hour until the owner sets the real one._` : '',
  ].join('\n');
}
