// CRM pipelines -> process maps. Stage history comes from each CRM's own history fields, so we can tell
// a person moving a deal from a workflow moving it.
import { mapLimit } from '../connectors/http';
import { AllowlistViolation, ReadOnlyClient } from '../connectors/allowlist';
import type { Actor, ProcessItem } from '../process/math';
import { emptyBusiness, type BusinessSignals, type ScanCtx } from './business-types';

const DAY = 86400000;
const MAX_DEALS = 1000;

// ---------- HubSpot ----------
export function hubspotClient(token: string) {
  return new ReadOnlyClient('hubspot', 'https://api.hubapi.com', { authorization: `Bearer ${token}` }, [
    { method: 'GET', path: /^\/crm\/v3\/pipelines\/deals$/ },
    { method: 'POST', path: /^\/crm\/v3\/objects\/deals\/search$/ },
    { method: 'POST', path: /^\/crm\/v3\/objects\/deals\/batch\/read$/ },
    { method: 'GET', path: /^\/automation\/v4\/flows$/ },
  ]);
}

const HUBSPOT_PERSON = new Set(['CRM_UI', 'MOBILE_IOS', 'MOBILE_ANDROID', 'EMAIL', 'SALES', 'CONTACTS_WEB']);
const HUBSPOT_AUTO = new Set(['AUTOMATION_PLATFORM', 'WORKFLOWS', 'INTEGRATION', 'API', 'CALCULATED', 'BATCH_UPDATE', 'IMPORT', 'MIGRATION', 'BOT']);
export const hubspotActor = (sourceType?: string): Actor => (!sourceType ? 'unknown' : HUBSPOT_PERSON.has(sourceType) ? 'person' : HUBSPOT_AUTO.has(sourceType) ? 'automation' : 'unknown');

export async function scanHubSpot(c: ScanCtx, client = hubspotClient(c.accessToken)): Promise<BusinessSignals> {
  const out = emptyBusiness();
  const pipes = await client.get<{ results: { id: string; label: string; stages: { id: string; label: string; displayOrder: number; metadata?: { isClosed?: string } }[] }[] }>('/crm/v3/pipelines/deals');
  const since = c.now.getTime() - 90 * DAY;
  const ids: string[] = [];
  let after: string | undefined;
  while (ids.length < MAX_DEALS) {
    const page = await client.post<{ results: { id: string }[]; paging?: { next?: { after: string } } }>('/crm/v3/objects/deals/search', {
      filterGroups: [{ filters: [{ propertyName: 'hs_lastmodifieddate', operator: 'GTE', value: String(since) }] }],
      sorts: [{ propertyName: 'hs_lastmodifieddate', direction: 'DESCENDING' }], properties: ['pipeline'], limit: 100, ...(after ? { after } : {}),
    });
    ids.push(...page.results.map((r) => r.id));
    after = page.paging?.next?.after;
    if (!after) break;
  }
  type Deal = { id: string; properties: { pipeline?: string; dealstage?: string }; propertiesWithHistory?: { dealstage?: { value: string; timestamp: string; sourceType?: string }[] } };
  const deals: Deal[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const r = await client.post<{ results: Deal[] }>('/crm/v3/objects/deals/batch/read', {
      inputs: ids.slice(i, i + 50).map((id) => ({ id })), properties: ['pipeline', 'dealstage'], propertiesWithHistory: ['dealstage'],
    });
    deals.push(...r.results);
  }
  for (const p of pipes.results) {
    const stages = [...p.stages].sort((a, b) => a.displayOrder - b.displayOrder)
      .map((s) => ({ id: s.id, name: s.label, terminal: s.metadata?.isClosed === 'true' }));
    const items: ProcessItem[] = deals.filter((d) => d.properties.pipeline === p.id).map((d) => {
      const visits = (d.propertiesWithHistory?.dealstage ?? []).map((h) => ({ stage: h.value, enteredAt: new Date(h.timestamp), by: hubspotActor(h.sourceType) }));
      const last = [...visits].sort((a, b) => b.enteredAt.getTime() - a.enteredAt.getTime())[0];
      const closed = last && stages.find((s) => s.id === last.stage)?.terminal ? last.enteredAt : null;
      return { id: d.id, visits, closedAt: closed };
    });
    out.maps.push({ kind: 'crm_pipeline', sourceToolSlug: 'hubspot', externalId: p.id, name: p.label, stages, items });
  }
  try {
    const flows = await client.get<{ results: { id: string; name: string; isEnabled: boolean; flowType?: string }[] }>('/automation/v4/flows');
    for (const f of flows.results) out.automations.push({ platformSlug: 'hubspot', externalId: f.id, name: f.name, status: f.isEnabled ? 'active' : 'paused', apps: ['hubspot'], runs30d: null, failedRuns30d: null, lastRunAt: null });
  } catch (e) {
    if (e instanceof AllowlistViolation) throw e;
    out.warnings.push('HubSpot workflows could not be listed (needs a Professional or Enterprise plan).');
  }
  if (ids.length >= MAX_DEALS) out.warnings.push(`HubSpot: measured the ${MAX_DEALS} most recently updated deals.`);
  return out;
}

// ---------- Pipedrive ----------
export function pipedriveClient(token: string, apiDomain: string) {
  return new ReadOnlyClient('pipedrive', apiDomain, { authorization: `Bearer ${token}` }, [
    { method: 'GET', path: /^\/api\/v1\/pipelines$/ },
    { method: 'GET', path: /^\/api\/v1\/stages$/ },
    { method: 'GET', path: /^\/api\/v2\/deals$/ },
    { method: 'GET', path: /^\/api\/v1\/deals\/\d+\/flow$/ },
  ]);
}

export async function scanPipedrive(c: ScanCtx, client = pipedriveClient(c.accessToken, c.extra.api_domain)): Promise<BusinessSignals> {
  const out = emptyBusiness();
  const pipes = (await client.get<{ data: { id: number; name: string }[] }>('/api/v1/pipelines')).data ?? [];
  const stages = (await client.get<{ data: { id: number; name: string; pipeline_id: number; order_nr: number }[] }>('/api/v1/stages')).data ?? [];
  const since = new Date(c.now.getTime() - 90 * DAY).toISOString().slice(0, 19) + 'Z';
  type Deal = { id: number; pipeline_id: number; stage_id: number; status: string; add_time: string; close_time?: string | null };
  const deals: Deal[] = [];
  let cursor: string | undefined;
  while (deals.length < MAX_DEALS) {
    const r = await client.get<{ data: Deal[]; additional_data?: { next_cursor?: string } }>('/api/v2/deals', { updated_since: since, limit: 100, sort_by: 'update_time', sort_direction: 'desc', cursor });
    deals.push(...(r.data ?? []));
    cursor = r.additional_data?.next_cursor;
    if (!cursor) break;
  }
  const sample = deals.slice(0, 300);
  type Flow = { object: string; timestamp: string; data: { field_key?: string; new_value?: string | number; log_time?: string; change_source?: string } };
  const flows = await mapLimit(sample, 5, (d) => client.get<{ data: Flow[] | null }>(`/api/v1/deals/${d.id}/flow`, { all_changes: 1, limit: 100 }));
  const WON = '__won', LOST = '__lost';
  for (const p of pipes) {
    const ps = stages.filter((s) => s.pipeline_id === p.id).sort((a, b) => a.order_nr - b.order_nr);
    const defs = [...ps.map((s) => ({ id: String(s.id), name: s.name })), { id: WON, name: 'Won', terminal: true }, { id: LOST, name: 'Lost', terminal: true }];
    const items: ProcessItem[] = [];
    sample.forEach((d, i) => {
      if (d.pipeline_id !== p.id) return;
      const changes = (flows[i].data ?? []).filter((f) => f.object === 'dealChange' && f.data.field_key === 'stage_id');
      const visits = changes.map((f) => ({ stage: String(f.data.new_value), enteredAt: new Date((f.data.log_time ?? f.timestamp).replace(' ', 'T') + (/(Z|[+-]\d\d:?\d\d)$/.test(f.data.log_time ?? f.timestamp) ? '' : 'Z')),
        by: (f.data.change_source === 'app' || f.data.change_source === 'mobile' ? 'person' : f.data.change_source ? 'automation' : 'unknown') as Actor }));
      if (!visits.length) visits.push({ stage: String(d.stage_id), enteredAt: new Date(d.add_time), by: 'unknown' });
      if (d.status === 'won' || d.status === 'lost') visits.push({ stage: d.status === 'won' ? WON : LOST, enteredAt: new Date(d.close_time ?? d.add_time), by: 'person' });
      items.push({ id: String(d.id), visits, closedAt: d.status === 'open' ? null : new Date(d.close_time ?? d.add_time) });
    });
    out.maps.push({ kind: 'crm_pipeline', sourceToolSlug: 'pipedrive', externalId: String(p.id), name: p.name, stages: defs, items });
  }
  if (deals.length > sample.length) out.warnings.push(`Pipedrive: stage history measured on the ${sample.length} most recently updated deals.`);
  return out;
}

// ---------- Salesforce (no read-only scope: SOQL allowlist) ----------
export const SF_API = 'v62.0';
const SOQL = /^SELECT [A-Za-z0-9_.,\s]+ FROM (Opportunity|OpportunityHistory|OpportunityStage|FlowDefinitionView)( WHERE [A-Za-z0-9_.:'=<>\s-]+)?( ORDER BY [A-Za-z0-9_.,\s]+( (ASC|DESC))?)?( LIMIT \d+)?$/i;

export function salesforceClient(token: string, instanceUrl: string) {
  return new ReadOnlyClient('salesforce', instanceUrl, { authorization: `Bearer ${token}` }, [
    { method: 'GET', path: new RegExp(`^/services/data/${SF_API.replace('.', '\\.')}/query$`), check: (u) => { const q = u.searchParams.get('q') ?? ''; return SOQL.test(q) && !/;|--|\/\*/.test(q); } },
    { method: 'GET', path: new RegExp(`^/services/data/${SF_API.replace('.', '\\.')}/query/[A-Za-z0-9]+-\\d+$`) },
  ]);
}

async function soql<T>(client: ReadOnlyClient, q: string, max = 20000): Promise<T[]> {
  const rows: T[] = [];
  let r = await client.get<{ records: T[]; nextRecordsUrl?: string }>(`/services/data/${SF_API}/query`, { q });
  rows.push(...r.records);
  while (r.nextRecordsUrl && rows.length < max) {
    r = await client.get(r.nextRecordsUrl);
    rows.push(...r.records);
  }
  return rows;
}

export async function scanSalesforce(c: ScanCtx, client = salesforceClient(c.accessToken, c.extra.instance_url)): Promise<BusinessSignals> {
  const out = emptyBusiness();
  const stages = await soql<{ MasterLabel: string; SortOrder: number; IsClosed: boolean }>(client, 'SELECT MasterLabel, SortOrder, IsClosed FROM OpportunityStage WHERE IsActive = true ORDER BY SortOrder');
  const hist = await soql<{ OpportunityId: string; StageName: string; CreatedDate: string; CreatedBy?: { UserType?: string } }>(client,
    'SELECT OpportunityId, StageName, CreatedDate, CreatedBy.UserType FROM OpportunityHistory WHERE CreatedDate = LAST_N_DAYS:120 ORDER BY CreatedDate');
  const byOpp = new Map<string, ProcessItem>();
  for (const h of hist) {
    const it = byOpp.get(h.OpportunityId) ?? { id: h.OpportunityId, visits: [], closedAt: null };
    const prev = it.visits[it.visits.length - 1];
    if (prev?.stage === h.StageName) continue; // amount-only history rows repeat the stage
    it.visits.push({ stage: h.StageName, enteredAt: new Date(h.CreatedDate), by: h.CreatedBy?.UserType === 'AutomatedProcess' ? 'automation' : h.CreatedBy?.UserType === 'Standard' ? 'person' : 'unknown' });
    const st = stages.find((s) => s.MasterLabel === h.StageName);
    it.closedAt = st?.IsClosed ? new Date(h.CreatedDate) : null;
    byOpp.set(h.OpportunityId, it);
  }
  out.maps.push({ kind: 'crm_pipeline', sourceToolSlug: 'salesforce', externalId: 'opportunity', name: 'Opportunities',
    stages: stages.map((s) => ({ id: s.MasterLabel, name: s.MasterLabel, terminal: s.IsClosed })), items: [...byOpp.values()] });
  const flows = await soql<{ ApiName: string; Label: string; IsActive: boolean; TriggerObjectOrEventLabel?: string }>(client,
    'SELECT ApiName, Label, IsActive, ProcessType, TriggerObjectOrEventLabel FROM FlowDefinitionView WHERE IsActive = true', 2000);
  for (const f of flows) out.automations.push({ platformSlug: 'salesforce', externalId: f.ApiName, name: f.Label, status: 'active', apps: ['salesforce'], runs30d: null, failedRuns30d: null, lastRunAt: null });
  return out;
}
