// Runs the scanners for the providers a member has connected and writes only aggregated signals.
import { and, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { accessFor, findGrant } from '../connectors/grants';
import { ProviderError } from '../connectors/http';
import { providerConfig, type ProviderId } from '../connectors/registry';
import { loadCatalog, matcherFor, upsertTool, upsertWorkflow, workflowKey } from '../audit/stack';
import { refreshScores } from '../interview/service';
import { fingerprint, stripCompanySuffix } from './fingerprinter';
import { scanGoogleWorkspace } from './google-workspace';
import { scanMicrosoft365 } from './microsoft-365';
import { QuickBooksReadClient, scanQuickBooks } from './quickbooks';
import type { ScanSignals } from './signals';

export type ScanRequest = { workspaceId: string; memberId: string; auditRunId: string; providers: ProviderId[]; lookbackDays: number; level: 'personal' | 'admin'; deadline?: number };
export type ScanOutput = {
  scanned_providers: string[]; tools_discovered: number; workflows_discovered: number; confidence_scores: Record<string, number>;
  warnings: string[]; automations_discovered: number; process_maps_discovered: number;
};

async function scanOne(p: ProviderId, accessToken: string, realmId: string | undefined, lookbackDays: number, deadline?: number): Promise<ScanSignals> {
  if (p === 'google_workspace') return scanGoogleWorkspace(accessToken, { lookbackDays, deadline });
  if (p === 'microsoft_365') return scanMicrosoft365(accessToken, { lookbackDays, deadline });
  if (!realmId) throw new ProviderError(p, 400, 'QuickBooks company id missing; reconnect needed');
  return scanQuickBooks(new QuickBooksReadClient(accessToken, realmId), { lookbackDays });
}

export async function runConnectorScan(r: ScanRequest): Promise<ScanOutput> {
  const catalog = await loadCatalog();
  const lite = catalog.map((c) => ({ slug: c.slug, name: c.name, category: c.category, vendorDomains: c.vendorDomains }));
  const matcher = matcherFor(catalog);
  const warnings: string[] = [];
  const scanned: string[] = [];
  const toolSlugs = new Set<string>();
  const workflowKeys = new Set<string>();
  const base = { auditRunId: r.auditRunId, memberId: r.memberId };

  for (const p of r.providers) {
    const grant = await findGrant(r.workspaceId, r.memberId, p, r.level);
    if (!grant) { warnings.push(`${providerConfig(p).name} is not connected.`); continue; }
    let sig: ScanSignals;
    try {
      const { accessToken, realmId } = await accessFor(grant);
      sig = await scanOne(p, accessToken, realmId, r.lookbackDays, r.deadline);
    } catch (e) {
      if (e instanceof ProviderError) { warnings.push(e.status === 401 || e.status === 403 ? `${providerConfig(p).name} access was revoked or expired. Reconnect it.` : `${providerConfig(p).name} scan failed (HTTP ${e.status}).`); continue; }
      throw e;
    }
    warnings.push(...sig.warnings);
    scanned.push(p);

    await db().transaction(async (tx) => {
      // Mail receipts: per-tool counts only, keyed by member so the business view can sum without seeing anyone's inbox.
      const fp = fingerprint(sig.mail, lite, new Date(), r.lookbackDays);
      for (const d of fp.detections) {
        const c = catalog.find((x) => x.slug === d.slug)!;
        await upsertTool(tx, { ...base, slug: d.slug, displayName: c.name, category: c.category, sourceHost: 'cloud_oauth', confidence: d.confidence,
          evidence: { [`mail:${p}:${r.memberId}`]: d.evidence } });
        toolSlugs.add(d.slug);
      }
      // Accounting vendor list is the strongest signal (0.95).
      for (const v of sig.vendorTools) {
        const m = matcher.match(v.name) ?? matcher.match(stripCompanySuffix(v.name));
        if (!m) continue;
        await upsertTool(tx, { ...base, slug: m.slug, displayName: m.name, category: m.category, sourceHost: 'cloud_oauth', confidence: 0.95,
          evidence: { [`accounting_vendor:${p}`]: { transactions_lookback: v.transactions } } });
        toolSlugs.add(m.slug);
      }
      for (const meet of sig.recurringMeetings) {
        const tools = matcher.findIn(meet.title).map((c) => c.slug);
        const key = workflowKey(`meeting ${meet.title}`);
        await upsertWorkflow(tx, { ...base, key, title: meet.title, trigger: `Recurring ${meet.frequency} meeting`, tools: [p, ...tools],
          sourceHost: 'cloud_oauth', confidence: 0.6, evidence: `${providerConfig(p).name} calendar: recurring ${meet.frequency} series`, frequency: meet.frequency });
        workflowKeys.add(key);
      }
      for (const f of sig.trackerFiles) {
        const tools = matcher.findIn(f.name).map((c) => c.slug);
        const title = `Keep "${f.name.replace(/\.[a-z0-9]{2,5}$/i, '')}" up to date`;
        const key = workflowKey(`tracker ${f.name}`);
        await upsertWorkflow(tx, { ...base, key, title, trigger: f.kind === 'spreadsheet' ? 'Manual updates to a tracking spreadsheet' : 'Following a written procedure',
          tools: [p, ...tools], sourceHost: 'cloud_oauth', confidence: f.kind === 'spreadsheet' ? 0.6 : 0.5, evidence: `${providerConfig(p).name} file title (${f.kind})` });
        workflowKeys.add(key);
      }
      await tx.update(schema.connectorGrants).set({ lastScannedAt: new Date(), updatedAt: new Date() }).where(eq(schema.connectorGrants.id, grant.id));
      void fp.unresolved_intermediary_receipts;
    });
  }

  const [run] = await db().select().from(schema.auditRuns).where(eq(schema.auditRuns.id, r.auditRunId));
  const scores = await refreshScores(db(), run);
  return {
    scanned_providers: scanned, tools_discovered: toolSlugs.size, workflows_discovered: workflowKeys.size, confidence_scores: scores,
    warnings, automations_discovered: 0, process_maps_discovered: 0,
  };
}

/** Providers this member still has to connect at this scan level. */
export async function missingGrants(workspaceId: string, memberId: string, providers: ProviderId[], level: 'personal' | 'admin') {
  const rows = providers.length ? await db().select({ p: schema.connectorGrants.provider }).from(schema.connectorGrants).where(and(
    eq(schema.connectorGrants.workspaceId, workspaceId), eq(schema.connectorGrants.grantedByMemberId, memberId),
    eq(schema.connectorGrants.scanLevel, level), inArray(schema.connectorGrants.provider, providers))) : [];
  const have = new Set(rows.map((x) => x.p));
  return providers.filter((p) => !have.has(p));
}
