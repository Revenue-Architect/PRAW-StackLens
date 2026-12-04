// Shared writers for discovered tools and workflows. Every write records which member it came from.
import { and, eq, sql } from 'drizzle-orm';
import { db, schema, type Db } from '../db/client';
import type { SourceHost } from '../db/schema';
import { buildMatcher, customSlug, NOT_WORD, type CatalogLite } from './catalog-match';

export type CatalogRow = typeof schema.integrationCatalog.$inferSelect;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export async function loadCatalog(tx: Tx | Db = db()): Promise<CatalogRow[]> {
  return tx.select().from(schema.integrationCatalog);
}

export function matcherFor(catalog: CatalogRow[]) {
  return buildMatcher(catalog.map<CatalogLite>((c) => ({ slug: c.slug, name: c.name, category: c.category, vendorDomains: c.vendorDomains })));
}

/** Tools whose writes touch money, customers, contracts, people or outbound messages. */
export const HIGH_RISK_CATEGORIES = new Set(['accounting', 'crm', 'ecommerce', 'esign', 'hr', 'support', 'comms', 'productivity', 'marketing']);
export const isHighRisk = (c: CatalogRow | undefined) => !!c && c.writeCapabilities.length > 0 && HIGH_RISK_CATEGORIES.has(c.category);

export async function upsertTool(tx: Tx | Db, args: {
  auditRunId: string; memberId: string; slug: string; displayName: string; category: string; sourceHost: SourceHost;
  confidence: number; evidence?: Record<string, unknown>; verification?: 'confirmed' | 'abandoned';
  /** Seats seen by an admin inventory; the larger count wins. */ seatCount?: number;
  /** Extra workspace members the signal covers (admin inventories see the whole team). */ alsoMembers?: string[];
}) {
  const conf = args.confidence.toFixed(2);
  const members = [...new Set([args.memberId, ...(args.alsoMembers ?? [])])];
  await tx.insert(schema.discoveredTools).values({
    auditRunId: args.auditRunId, canonicalSlug: args.slug, displayName: args.displayName, category: args.category,
    sourceHost: args.sourceHost, confidence: conf, evidenceSignals: args.evidence ?? {}, observedMemberIds: members,
    verificationStatus: args.verification ?? 'unverified', seatCount: args.seatCount ?? null,
  }).onConflictDoUpdate({
    target: [schema.discoveredTools.auditRunId, schema.discoveredTools.canonicalSlug],
    set: {
      confidence: sql`greatest(${schema.discoveredTools.confidence}, ${conf}::numeric)`,
      observedMemberIds: sql`(select array_agg(distinct m) from unnest(${schema.discoveredTools.observedMemberIds} || array(select jsonb_array_elements_text(${JSON.stringify(members)}::jsonb)::uuid)) m)`,
      ...(args.seatCount !== undefined ? { seatCount: sql`greatest(${schema.discoveredTools.seatCount}, ${args.seatCount}::int)` } : {}),
      evidenceSignals: sql`${schema.discoveredTools.evidenceSignals} || ${JSON.stringify(args.evidence ?? {})}::jsonb`,
      ...(args.verification ? { verificationStatus: args.verification } : {}),
      updatedAt: new Date(),
    },
  });
}

/** Resolves a free-text tool name to a catalog slug (or custom slug) and records it. */
export async function recordNamedTool(tx: Tx | Db, catalog: CatalogRow[], name: string, base: {
  auditRunId: string; memberId: string; sourceHost: SourceHost; confidence: number; verification?: 'confirmed'; evidence?: Record<string, unknown>;
}) {
  const m = matcherFor(catalog).matchNamed(name);
  const slug = m?.slug ?? customSlug(name);
  if (slug === 'custom:') return null;
  await upsertTool(tx, { ...base, slug, displayName: m?.name ?? name.trim(), category: m?.category ?? 'other' });
  return { slug, matched: !!m };
}

/** The host agent read this tool through its own connection, or reported the app as connected. */
export const assistantCanReach = (e: Record<string, unknown>) => e.host_connected_app === true || 'agent_read:connected_app' in e;

/** Of these tools, the ones the assistant has its own connection for that it has not read yet, by connection or from a file. */
export async function assistantConnections(tx: Tx | Db, auditRunId: string, catalog: CatalogRow[], host: string | undefined, slugs: Iterable<string>) {
  const want = new Set(slugs);
  const has = (c: CatalogRow) => host === 'claude' ? c.claudeConnectorAvailable : host === 'hermes' ? !!c.hermesSkillOrMcp : c.chatgptConnectorAvailable;
  const available = new Set(catalog.filter((c) => want.has(c.slug) && has(c)).map((c) => c.slug));
  const tools = await tx.select().from(schema.discoveredTools).where(eq(schema.discoveredTools.auditRunId, auditRunId));
  return tools.filter((t) => available.has(t.canonicalSlug) && t.verificationStatus !== 'abandoned' && !assistantCanReach(t.evidenceSignals) && !('agent_read:file' in t.evidenceSignals)).map((t) => t.displayName).sort();
}

export const workflowKey = (title: string) =>
  title.toLowerCase().replace(NOT_WORD, '_').replace(/^_|_$/g, '').slice(0, 80) || 'workflow';

export async function upsertWorkflow(tx: Tx | Db, args: {
  auditRunId: string; memberId: string; key: string; title: string; trigger: string; tools: string[];
  sourceHost: SourceHost; confidence: number; evidence: string; frequency?: 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'ad_hoc';
  /** Replace the trigger stored earlier: this one is newer or more specific. */ refreshTrigger?: boolean;
}) {
  const conf = args.confidence.toFixed(2);
  const [row] = await tx.insert(schema.discoveredWorkflows).values({
    auditRunId: args.auditRunId, workflowKey: args.key, ownerMemberId: args.memberId, title: args.title.slice(0, 200),
    triggerPattern: args.trigger, involvedToolSlugs: [...new Set(args.tools)], sourceHost: args.sourceHost,
    evidenceSummary: args.evidence, confidence: conf, estimatedFrequency: args.frequency ?? null,
  }).onConflictDoUpdate({
    target: [schema.discoveredWorkflows.auditRunId, schema.discoveredWorkflows.workflowKey],
    set: {
      signalCount: sql`${schema.discoveredWorkflows.signalCount} + 1`,
      confidence: sql`greatest(${schema.discoveredWorkflows.confidence}, ${conf}::numeric)`,
      involvedToolSlugs: sql`(select coalesce(array_agg(distinct t), '{}') from unnest(${schema.discoveredWorkflows.involvedToolSlugs} || array(select jsonb_array_elements_text(${JSON.stringify([...new Set(args.tools)])}::jsonb))) t)`,
      evidenceSummary: sql`left(${schema.discoveredWorkflows.evidenceSummary} || '; ' || ${args.evidence}, 1000)`,
      estimatedFrequency: sql`coalesce(${args.frequency ?? null}::text, ${schema.discoveredWorkflows.estimatedFrequency})`,
      ...(args.refreshTrigger ? { triggerPattern: args.trigger } : {}),
      isActive: true,
      updatedAt: new Date(),
    },
  }).returning();
  return row;
}

export async function activeWorkflows(tx: Tx | Db, auditRunId: string) {
  return tx.select().from(schema.discoveredWorkflows)
    .where(and(eq(schema.discoveredWorkflows.auditRunId, auditRunId), eq(schema.discoveredWorkflows.isActive, true)))
    .orderBy(sql`${schema.discoveredWorkflows.weeklyHoursEst} desc nulls last`, sql`${schema.discoveredWorkflows.signalCount} desc`,
      sql`${schema.discoveredWorkflows.confidence} desc`, schema.discoveredWorkflows.createdAt);
}
