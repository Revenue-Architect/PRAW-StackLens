// Existing automations -> automation_inventory: Zapier (OAuth), Make and n8n (API token from the StackLens
// connect page). Native CRM/helpdesk workflows are read by their own scanners.
import { ReadOnlyClient } from '../connectors/allowlist';
import { mapLimit } from '../connectors/http';
import { emptyBusiness, type AutomationInput, type BusinessSignals, type ScanCtx } from './business-types';

const DAY = 86400000;
/** Spec §9: failure rate above 5% makes an automation fix-first. */
export const FAILURE_RATE_ERRORING = 0.05;
export function automationStatus(enabled: boolean, runs: number | null, failed: number | null): AutomationInput['status'] {
  if (!enabled) return 'paused';
  if (runs && failed !== null && failed / runs > FAILURE_RATE_ERRORING) return 'erroring';
  return 'active';
}

// ---------- Zapier ----------
export function zapierClient(token: string) {
  return new ReadOnlyClient('zapier', 'https://api.zapier.com', { authorization: `Bearer ${token}` }, [{ method: 'GET', path: /^\/v2\/zaps$/ }]);
}

type Zap = { id: string; title?: string; is_enabled: boolean; last_successful_run_date?: string | null; steps?: { title?: string | null; action?: { title?: string; app?: { title?: string } | string } | string }[] };

export async function scanZapier(c: ScanCtx, client = zapierClient(c.accessToken)): Promise<BusinessSignals> {
  const out = emptyBusiness();
  for (let offset = 0; offset < 2000; offset += 100) {
    const r = await client.get<{ data: Zap[]; links?: { next?: string | null } }>('/v2/zaps', { expand: 'steps.action', limit: 100, offset, include_shared: 'true' });
    for (const z of r.data ?? []) {
      const apps = (z.steps ?? []).flatMap((s) => {
        const a = typeof s.action === 'object' ? s.action : undefined;
        const app = typeof a?.app === 'object' ? a.app.title : undefined;
        return [app, a?.title, s.title].filter((x): x is string => !!x);
      });
      out.automations.push({ platformSlug: 'zapier', externalId: z.id, name: z.title || 'Untitled Zap', status: z.is_enabled ? 'active' : 'paused', apps,
        runs30d: null, failedRuns30d: null, lastRunAt: z.last_successful_run_date ? new Date(z.last_successful_run_date) : null });
    }
    if (!r.links?.next || (r.data ?? []).length < 100) break;
  }
  if (out.automations.length) out.warnings.push('Zapier does not share run counts over its API. Upload the task-history CSV to measure failures.');
  return out;
}

// ---------- Make ----------
export const MAKE_ZONES = ['eu1.make.com', 'eu2.make.com', 'us1.make.com', 'us2.make.com', 'eu1.make.celonis.com', 'us1.make.celonis.com'];
export function makeClient(token: string, zone: string) {
  if (!MAKE_ZONES.includes(zone)) throw new Error('unknown Make zone');
  return new ReadOnlyClient('make', `https://${zone}/api/v2`, { authorization: `Token ${token}` }, [
    { method: 'GET', path: /^\/users\/me$/ },
    { method: 'GET', path: /^\/organizations$/ },
    { method: 'GET', path: /^\/teams$/ },
    { method: 'GET', path: /^\/scenarios$/ },
    { method: 'GET', path: /^\/scenarios\/\d+\/logs$/ },
  ]);
}

type Scenario = { id: number; name: string; isActive: boolean; isPaused?: boolean; usedPackages?: string[] };

export async function scanMake(c: ScanCtx, client = makeClient(c.accessToken, c.extra.zone)): Promise<BusinessSignals> {
  const out = emptyBusiness();
  const orgs = (await client.get<{ organizations: { id: number }[] }>('/organizations')).organizations ?? [];
  const scenarios: Scenario[] = [];
  for (const o of orgs.slice(0, 10)) {
    const teams = (await client.get<{ teams: { id: number }[] }>('/teams', { organizationId: o.id })).teams ?? [];
    for (const t of teams.slice(0, 20)) scenarios.push(...((await client.get<{ scenarios: Scenario[] }>('/scenarios', { teamId: t.id, 'pg[limit]': 500 })).scenarios ?? []));
  }
  const from = c.now.getTime() - 30 * DAY;
  const logs = await mapLimit(scenarios.slice(0, 300), 4, async (s) => {
    let runs = 0, failed = 0, last: number | null = null;
    for (let off = 0; off < 2000; off += 200) {
      const r = await client.get<{ scenarioLogs: { status: number; timestamp: string }[] }>(`/scenarios/${s.id}/logs`, { from, to: c.now.getTime(), 'pg[limit]': 200, 'pg[offset]': off });
      const page = r.scenarioLogs ?? [];
      for (const l of page) { runs++; if (l.status === 3) failed++; last = Math.max(last ?? 0, Date.parse(l.timestamp)); }
      if (page.length < 200) break;
    }
    return { runs, failed, last };
  });
  scenarios.slice(0, 300).forEach((s, i) => {
    const l = logs[i];
    out.automations.push({ platformSlug: 'make', externalId: String(s.id), name: s.name, apps: (s.usedPackages ?? []).map((p) => p.replace(/[-_:]/g, ' ')),
      status: automationStatus(s.isActive && !s.isPaused, l.runs, l.failed), runs30d: l.runs, failedRuns30d: l.failed, lastRunAt: l.last ? new Date(l.last) : null });
  });
  return out;
}

// ---------- n8n (self-hosted or cloud; URL checked by lib/connectors/public-url.ts at connect time) ----------
export function n8nClient(apiKey: string, baseUrl: string) {
  return new ReadOnlyClient('n8n', `${baseUrl.replace(/\/$/, '')}/api/v1`, { 'x-n8n-api-key': apiKey }, [
    { method: 'GET', path: /^\/workflows$/ },
    { method: 'GET', path: /^\/executions$/ },
  ]);
}

type N8nWorkflow = { id: string; name: string; active: boolean; nodes?: { type: string; name?: string }[] };
/** "n8n-nodes-base.googleSheets" -> "google Sheets". */
export const n8nApp = (type: string) => type.split('.').pop()!.replace(/Trigger$/, '').replace(/([a-z])([A-Z])/g, '$1 $2');

export async function scanN8n(c: ScanCtx, client = n8nClient(c.accessToken, c.extra.base_url)): Promise<BusinessSignals> {
  const out = emptyBusiness();
  const wfs: N8nWorkflow[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 20; i++) {
    const r = await client.get<{ data: N8nWorkflow[]; nextCursor?: string | null }>('/workflows', { limit: 100, cursor });
    wfs.push(...(r.data ?? []));
    cursor = r.nextCursor ?? undefined;
    if (!cursor) break;
  }
  const from = c.now.getTime() - 30 * DAY;
  const stats = await mapLimit(wfs.slice(0, 300), 4, async (w) => {
    let runs = 0, failed = 0, last: number | null = null, cur: string | undefined;
    for (let i = 0; i < 10; i++) {
      const r = await client.get<{ data: { status?: string; startedAt: string }[]; nextCursor?: string | null }>('/executions', { workflowId: w.id, limit: 250, cursor: cur });
      let older = false;
      for (const e of r.data ?? []) {
        const t = Date.parse(e.startedAt);
        if (t < from) { older = true; break; }
        runs++; last = Math.max(last ?? 0, t);
        if (e.status === 'error' || e.status === 'crashed') failed++;
      }
      cur = r.nextCursor ?? undefined;
      if (older || !cur) break;
    }
    return { runs, failed, last };
  });
  wfs.slice(0, 300).forEach((w, i) => {
    const s = stats[i];
    out.automations.push({ platformSlug: 'n8n', externalId: w.id, name: w.name, apps: [...new Set((w.nodes ?? []).map((n) => n8nApp(n.type)))],
      status: automationStatus(w.active, s.runs, s.failed), runs30d: s.runs, failedRuns30d: s.failed, lastRunAt: s.last ? new Date(s.last) : null });
  });
  return out;
}
