// Runs the scanners for the providers a member has connected and writes only aggregated signals.
import { eq } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { accessFor, usableGrant } from '../connectors/grants';
import { AllowlistViolation } from '../connectors/allowlist';
import { ProviderError } from '../connectors/http';
import { providerConfig, type ProviderId } from '../connectors/registry';
import { loadCatalog, matcherFor, upsertTool, upsertWorkflow, workflowKey } from '../audit/stack';
import { refreshScores } from '../interview/service';
import { fingerprint, stripCompanySuffix } from './fingerprinter';
import { scanGoogleWorkspace } from './google-workspace';
import { scanMicrosoft365 } from './microsoft-365';
import { QuickBooksReadClient, scanQuickBooks } from './quickbooks';
import type { ScanSignals } from './signals';
import type { BusinessSignals, ScanCtx } from './business-types';
import { scanGoogleAdmin, scanEntra } from './admin-inventory';
import { scanHubSpot, scanPipedrive, scanSalesforce } from './crm-pipelines';
import { scanIntercom, scanJira, scanZendesk } from './ticket-queues';
import { quickBooksBillChain, scanAsana, scanDocuSign, scanXero } from './approvals';
import { scanMake, scanN8n, scanZapier } from './automations';
import { deriveHandoffs, membersByEmail, writeBusiness, type WriteCounts } from '../process/store';

export type Level = 'personal' | 'admin';
export type ScanTarget = { p: ProviderId; level: Level };
export type ScanRequest = { workspaceId: string; memberId: string; auditRunId: string; targets: ScanTarget[]; lookbackDays: number; deadline?: number };
export type ScanOutput = {
  scanned_providers: string[]; tools_discovered: number; workflows_discovered: number; confidence_scores: Record<string, number>;
  warnings: string[]; automations_discovered: number; process_maps_discovered: number;
};

type Scanned = { mail?: ScanSignals; business?: BusinessSignals };

async function scanOne(t: ScanTarget, accessToken: string, extra: Record<string, string>, lookbackDays: number, deadline?: number): Promise<Scanned> {
  const c: ScanCtx = { accessToken, extra, now: new Date(), lookbackDays, deadline };
  if (t.level === 'admin') {
    if (t.p === 'google_workspace') return { business: await scanGoogleAdmin(c) };
    if (t.p === 'microsoft_365') return { business: await scanEntra(c) };
  }
  switch (t.p) {
    case 'google_workspace': return { mail: await scanGoogleWorkspace(accessToken, { lookbackDays, deadline }) };
    case 'microsoft_365': return { mail: await scanMicrosoft365(accessToken, { lookbackDays, deadline }) };
    case 'quickbooks': {
      if (!extra.realm_id) throw new ProviderError(t.p, 400, 'QuickBooks company id missing; reconnect needed');
      const qb = new QuickBooksReadClient(accessToken, extra.realm_id);
      return { mail: await scanQuickBooks(qb, { lookbackDays }), business: await quickBooksBillChain(qb, c.now) };
    }
    case 'xero': return { business: await scanXero(c) };
    case 'hubspot': return { business: await scanHubSpot(c) };
    case 'salesforce': return { business: await scanSalesforce(c) };
    case 'pipedrive': return { business: await scanPipedrive(c) };
    case 'zendesk': return { business: await scanZendesk(c) };
    case 'intercom': return { business: await scanIntercom(c) };
    case 'jira': return { business: await scanJira(c) };
    case 'asana': return { business: await scanAsana(c) };
    case 'docusign': return { business: await scanDocuSign(c) };
    case 'zapier': return { business: await scanZapier(c) };
    case 'make': return { business: await scanMake(c) };
    case 'n8n': return { business: await scanN8n(c) };
  }
}

export async function runConnectorScan(r: ScanRequest): Promise<ScanOutput> {
  const catalog = await loadCatalog();
  const lite = catalog.map((c) => ({ slug: c.slug, name: c.name, category: c.category, vendorDomains: c.vendorDomains }));
  const matcher = matcherFor(catalog);
  const warnings: string[] = [];
  const scanned: string[] = [];
  const counts: WriteCounts = { tools: new Set(), workflows: new Set(), maps: 0, automations: 0 };
  const base = { auditRunId: r.auditRunId, memberId: r.memberId };
  const byEmail = await membersByEmail(db(), r.workspaceId);

  for (const t of r.targets) {
    const p = t.p;
    const name = providerConfig(p).name + (t.level === 'admin' ? ' (organization)' : '');
    const grant = await usableGrant(r.workspaceId, r.memberId, p, t.level);
    if (!grant) { warnings.push(`${name} is not connected.`); continue; }
    let sig: Scanned;
    try {
      const { accessToken, extra } = await accessFor(grant);
      sig = await scanOne(t, accessToken, extra, r.lookbackDays, r.deadline);
    } catch (e) {
      if (e instanceof ProviderError) { warnings.push(e.status === 401 || e.status === 403 ? `${name} access was revoked or expired. Reconnect it.` : `${name} scan failed (HTTP ${e.status}).`); continue; }
      if (e instanceof AllowlistViolation) { console.error('[scan] allowlist', p, e.message); warnings.push(`${name} scan stopped: it tried a call outside the read-only allowlist.`); continue; }
      throw e;
    }
    warnings.push(...(sig.mail?.warnings ?? []), ...(sig.business?.warnings ?? []));
    scanned.push(t.level === 'admin' ? `${p}:admin` : p);

    await db().transaction(async (tx) => {
      if (sig.business) await writeBusiness(tx, { ...base, now: new Date(), catalog, membersByEmail: byEmail }, p, sig.business, counts);
      const m = sig.mail;
      if (!m) { await tx.update(schema.connectorGrants).set({ lastScannedAt: new Date(), updatedAt: new Date() }).where(eq(schema.connectorGrants.id, grant.id)); return; }
      // Mail receipts: per-tool counts only, keyed by member so the business view can sum without seeing anyone's inbox.
      const fp = fingerprint(m.mail, lite, new Date(), r.lookbackDays);
      for (const d of fp.detections) {
        const c = catalog.find((x) => x.slug === d.slug)!;
        await upsertTool(tx, { ...base, slug: d.slug, displayName: c.name, category: c.category, sourceHost: 'cloud_oauth', confidence: d.confidence,
          evidence: { [`mail:${p}:${r.memberId}`]: d.evidence } });
        counts.tools.add(d.slug);
      }
      // Accounting vendor list is the strongest signal (0.95).
      for (const v of m.vendorTools) {
        const hit = matcher.match(v.name) ?? matcher.match(stripCompanySuffix(v.name));
        if (!hit) continue;
        await upsertTool(tx, { ...base, slug: hit.slug, displayName: hit.name, category: hit.category, sourceHost: 'cloud_oauth', confidence: 0.95,
          evidence: { [`accounting_vendor:${p}`]: { transactions_lookback: v.transactions } } });
        counts.tools.add(hit.slug);
      }
      for (const meet of m.recurringMeetings) {
        const tools = matcher.findIn(meet.title).map((c) => c.slug);
        const key = workflowKey(`meeting ${meet.title}`);
        await upsertWorkflow(tx, { ...base, key, title: meet.title, trigger: `Recurring ${meet.frequency} meeting`, tools: [p, ...tools],
          sourceHost: 'cloud_oauth', confidence: 0.6, evidence: `${providerConfig(p).name} calendar: recurring ${meet.frequency} series`, frequency: meet.frequency });
        counts.workflows.add(key);
      }
      for (const f of m.trackerFiles) {
        const tools = matcher.findIn(f.name).map((c) => c.slug);
        const title = `Keep "${f.name.replace(/\.[a-z0-9]{2,5}$/i, '')}" up to date`;
        const key = workflowKey(`tracker ${f.name}`);
        await upsertWorkflow(tx, { ...base, key, title, trigger: f.kind === 'spreadsheet' ? 'Manual updates to a tracking spreadsheet' : 'Following a written procedure',
          tools: [p, ...tools], sourceHost: 'cloud_oauth', confidence: f.kind === 'spreadsheet' ? 0.6 : 0.5, evidence: `${providerConfig(p).name} file title (${f.kind})` });
        counts.workflows.add(key);
      }
      await tx.update(schema.connectorGrants).set({ lastScannedAt: new Date(), updatedAt: new Date() }).where(eq(schema.connectorGrants.id, grant.id));
    });
  }

  if (scanned.length) await db().transaction((tx) => deriveHandoffs(tx, r.auditRunId, r.memberId, counts));
  const [run] = await db().select().from(schema.auditRuns).where(eq(schema.auditRuns.id, r.auditRunId));
  const scores = await refreshScores(db(), run);
  return {
    scanned_providers: scanned, tools_discovered: counts.tools.size, workflows_discovered: counts.workflows.size, confidence_scores: scores,
    warnings, automations_discovered: counts.automations, process_maps_discovered: counts.maps,
  };
}

/** Targets this member still has to connect (business sources count as connected if anyone in the workspace connected them). */
export async function missingGrants(workspaceId: string, memberId: string, targets: ScanTarget[]) {
  const out: ScanTarget[] = [];
  for (const t of targets) if (!(await usableGrant(workspaceId, memberId, t.p, t.level))) out.push(t);
  return out;
}
