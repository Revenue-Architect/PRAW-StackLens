// Approval chains -> process maps: DocuSign envelopes (signer by signer), Asana approval tasks,
// QuickBooks and Xero supplier bills (entered -> approved -> paid).
import { AllowlistViolation, ReadOnlyClient } from '../connectors/allowlist';
import type { ProcessItem, StageVisit } from '../process/math';
import { emptyBusiness, type BusinessSignals, type ScanCtx } from './business-types';
import type { QuickBooksReadClient } from './quickbooks';

const DAY = 86400000;

// ---------- DocuSign (only scope is `signature`: allowlist the envelope list) ----------
export function docusignClient(token: string, baseUri: string, accountId: string) {
  if (!/^[a-f0-9-]{36}$/i.test(accountId)) throw new AllowlistViolation('invalid DocuSign account id');
  const u = new URL(baseUri);
  if (!/(^|\.)docusign\.(net|com)$/.test(u.hostname)) throw new AllowlistViolation('DocuSign base URI must be a docusign host');
  return new ReadOnlyClient('docusign', `${u.origin}/restapi/v2.1/accounts/${accountId}`, { authorization: `Bearer ${token}` }, [
    { method: 'GET', path: /^\/envelopes$/ },
  ]);
}

type Signer = { routingOrder: string; roleName?: string; status: string; deliveredDateTime?: string; signedDateTime?: string; declinedDateTime?: string };
type Envelope = { envelopeId: string; status: string; sentDateTime?: string; completedDateTime?: string; recipients?: { signers?: Signer[] } };

export async function scanDocuSign(c: ScanCtx, client = docusignClient(c.accessToken, c.extra.base_uri, c.extra.account_id)): Promise<BusinessSignals> {
  const out = emptyBusiness();
  const envs: Envelope[] = [];
  let start = 0;
  const from = new Date(c.now.getTime() - 90 * DAY).toISOString();
  while (envs.length < 3000) {
    const r = await client.get<{ envelopes?: Envelope[]; totalSetSize?: string; endPosition?: string }>('/envelopes', { from_date: from, include: 'recipients', count: 100, start_position: start });
    envs.push(...(r.envelopes ?? []));
    const end = Number(r.endPosition ?? -1);
    if (!r.envelopes?.length || end + 1 >= Number(r.totalSetSize ?? 0)) break;
    start = end + 1;
  }
  // Envelopes with the same signer sequence (by role, never by name or email) form one approval chain.
  const chains = new Map<string, { roles: string[]; items: ProcessItem[] }>();
  for (const e of envs) {
    if (!e.sentDateTime) continue;
    const signers = [...(e.recipients?.signers ?? [])].sort((a, b) => Number(a.routingOrder) - Number(b.routingOrder));
    if (!signers.length) continue;
    const roles = signers.map((s, i) => (s.roleName?.trim() || `Signer ${i + 1}`).slice(0, 40));
    const key = roles.join(' → ');
    const ch = chains.get(key) ?? { roles, items: [] };
    const visits: StageVisit[] = [];
    let at = new Date(e.sentDateTime);
    signers.forEach((s, i) => {
      visits.push({ stage: `s${i}`, enteredAt: at, by: 'person' });
      if (s.signedDateTime) at = new Date(s.signedDateTime);
    });
    const done = e.status === 'completed' && e.completedDateTime ? new Date(e.completedDateTime) : null;
    if (done) visits.push({ stage: 'done', enteredAt: done, by: 'person' });
    ch.items.push({ id: e.envelopeId, visits, closedAt: done ?? (['declined', 'voided'].includes(e.status) ? at : null) });
    chains.set(key, ch);
  }
  for (const [key, ch] of chains) {
    out.maps.push({ kind: 'approval_chain', sourceToolSlug: 'docusign', externalId: `roles:${key}`.slice(0, 200), name: `Signatures: ${key}`,
      stages: [...ch.roles.map((r, i) => ({ id: `s${i}`, name: `Waiting for ${r}`, role: r })), { id: 'done', name: 'Completed', terminal: true }], items: ch.items });
  }
  return out;
}

// ---------- Asana approvals ----------
export function asanaClient(token: string) {
  return new ReadOnlyClient('asana', 'https://app.asana.com/api/1.0', { authorization: `Bearer ${token}` }, [
    { method: 'GET', path: /^\/workspaces$/ },
    { method: 'GET', path: /^\/workspaces\/\d+\/tasks\/search$/ },
  ]);
}

export async function scanAsana(c: ScanCtx, client = asanaClient(c.accessToken)): Promise<BusinessSignals> {
  const out = emptyBusiness();
  const ws = (await client.get<{ data: { gid: string; name: string }[] }>('/workspaces')).data ?? [];
  for (const w of ws.slice(0, 5)) {
    type T = { gid: string; created_at: string; completed: boolean; completed_at?: string | null; approval_status?: string; memberships?: { project?: { gid: string; name: string } }[] };
    let tasks: T[];
    try {
      tasks = (await client.get<{ data: T[] }>(`/workspaces/${w.gid}/tasks/search`, {
        resource_subtype: 'approval', 'modified_at.after': new Date(c.now.getTime() - 90 * DAY).toISOString(), limit: 100, sort_by: 'modified_at',
        opt_fields: 'created_at,completed,completed_at,approval_status,memberships.project.name',
      })).data ?? [];
    } catch (e) {
      if (e instanceof AllowlistViolation) throw e;
      out.warnings.push('Asana approval search needs a paid Asana plan; skipped.');
      continue;
    }
    const byProject = new Map<string, { name: string; items: ProcessItem[] }>();
    for (const t of tasks) {
      const p = t.memberships?.find((m) => m.project)?.project ?? { gid: 'none', name: 'No project' };
      const g = byProject.get(p.gid) ?? { name: p.name, items: [] };
      const done = t.completed && t.completed_at ? new Date(t.completed_at) : null;
      const visits: StageVisit[] = [{ stage: 'pending', enteredAt: new Date(t.created_at), by: 'person' }];
      if (done) visits.push({ stage: 'decided', enteredAt: done, by: 'person' });
      g.items.push({ id: t.gid, visits, closedAt: done });
      byProject.set(p.gid, g);
    }
    for (const [gid, g] of byProject) out.maps.push({ kind: 'approval_chain', sourceToolSlug: 'asana', externalId: `${w.gid}:${gid}`, name: `Approvals: ${g.name}`,
      stages: [{ id: 'pending', name: 'Waiting for approval' }, { id: 'decided', name: 'Decided', terminal: true }], items: g.items });
  }
  return out;
}

// ---------- QuickBooks supplier bills (through the existing allowlist client) ----------
export async function quickBooksBillChain(client: QuickBooksReadClient, now: Date): Promise<BusinessSignals> {
  const out = emptyBusiness();
  const since = new Date(now.getTime() - 90 * DAY).toISOString().slice(0, 10);
  type Bill = { Id: string; TxnDate: string; Balance: number; MetaData?: { CreateTime?: string; LastUpdatedTime?: string } };
  const bills: Bill[] = await client.all('Bill', `TxnDate >= '${since}'`);
  const items: ProcessItem[] = bills.map((b) => {
    const entered = new Date(b.MetaData?.CreateTime ?? b.TxnDate);
    const paid = Number(b.Balance) === 0 ? new Date(b.MetaData?.LastUpdatedTime ?? b.TxnDate) : null;
    const visits: StageVisit[] = [{ stage: 'unpaid', enteredAt: entered, by: 'person' }];
    if (paid) visits.push({ stage: 'paid', enteredAt: paid, by: 'unknown' });
    return { id: b.Id, visits, closedAt: paid };
  });
  if (items.length) out.maps.push({ kind: 'approval_chain', sourceToolSlug: 'quickbooks', externalId: 'bills', name: 'Supplier bills: entered to paid',
    stages: [{ id: 'unpaid', name: 'Entered, waiting to be paid' }, { id: 'paid', name: 'Paid', terminal: true }], items });
  return out;
}

// ---------- Xero (granular read scopes) ----------
export function xeroClient(token: string, tenantId: string) {
  if (!/^[a-f0-9-]{36}$/i.test(tenantId)) throw new AllowlistViolation('invalid Xero tenant id');
  return new ReadOnlyClient('xero', 'https://api.xero.com/api.xro/2.0', { authorization: `Bearer ${token}`, 'xero-tenant-id': tenantId }, [
    { method: 'GET', path: /^\/Invoices$/ },
    { method: 'GET', path: /^\/Contacts$/ },
  ]);
}

const XERO_STAGES = [
  { id: 'DRAFT', name: 'Draft' }, { id: 'SUBMITTED', name: 'Waiting for approval' },
  { id: 'AUTHORISED', name: 'Approved, waiting to be paid' }, { id: 'PAID', name: 'Paid', terminal: true },
];
const xeroDate = (s?: string) => { const m = /\/Date\((\d+)/.exec(s ?? ''); return m ? new Date(Number(m[1])) : s ? new Date(s) : null; };

export async function scanXero(c: ScanCtx, client = xeroClient(c.accessToken, c.extra.tenant_id)): Promise<BusinessSignals> {
  const out = emptyBusiness();
  type Inv = { InvoiceID: string; Status: string; Date?: string; DateString?: string; UpdatedDateUTC?: string; FullyPaidOnDate?: string; Contact?: { Name?: string } };
  const invs: Inv[] = [];
  const since = new Date(c.now.getTime() - 90 * DAY);
  for (let page = 1; page <= 20; page++) {
    const r = await client.get<{ Invoices: Inv[] }>('/Invoices', { where: `Type=="ACCPAY" AND Date>=DateTime(${since.getUTCFullYear()},${since.getUTCMonth() + 1},${since.getUTCDate()})`, page, pageSize: 100 });
    invs.push(...(r.Invoices ?? []));
    if ((r.Invoices ?? []).length < 100) break;
  }
  const items: ProcessItem[] = invs.filter((i) => XERO_STAGES.some((s) => s.id === i.Status)).map((i) => {
    const start = xeroDate(i.DateString ?? i.Date) ?? since;
    const visits: StageVisit[] = [{ stage: 'DRAFT', enteredAt: start, by: 'person' }];
    const upd = xeroDate(i.UpdatedDateUTC) ?? start;
    if (i.Status !== 'DRAFT') visits.push({ stage: i.Status, enteredAt: i.Status === 'PAID' ? xeroDate(i.FullyPaidOnDate) ?? upd : upd, by: 'person' });
    return { id: i.InvoiceID, visits, closedAt: i.Status === 'PAID' ? visits[visits.length - 1].enteredAt : null };
  });
  if (items.length) out.maps.push({ kind: 'approval_chain', sourceToolSlug: 'xero', externalId: 'bills', name: 'Supplier bills: draft to paid', stages: XERO_STAGES, items });
  const contacts = await client.get<{ Contacts: { Name: string }[] }>('/Contacts', { where: 'IsSupplier==true', summaryOnly: 'true' });
  out.vendorNames.push(...(contacts.Contacts ?? []).map((x) => x.Name).filter(Boolean));
  return out;
}
