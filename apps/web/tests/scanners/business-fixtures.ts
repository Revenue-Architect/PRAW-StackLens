// Recorded-shape API responses for business sources (no live calls).
import { fakeProvider } from './fixtures';

export const NOW = new Date();
const iso = (daysAgo: number, h = 0) => new Date(NOW.getTime() - daysAgo * 86400000 + h * 3600000).toISOString();

/** HubSpot: "Sales Pipeline" with 3 stages. 15 deals booked by people, qualified by a workflow; 2 stuck. Plus 2 workflows. */
export function hubspotFixture() {
  const deals: any[] = [];
  for (let i = 0; i < 15; i++) {
    const h = [{ value: 'appointmentscheduled', timestamp: iso(20 - i, 0), sourceType: 'CRM_UI' }];
    if (i < 13) h.push({ value: 'qualifiedtobuy', timestamp: iso(20 - i, 6 + i % 3), sourceType: 'AUTOMATION_PLATFORM' });
    if (i < 10) h.push({ value: 'closedwon', timestamp: iso(20 - i, 48), sourceType: 'CRM_UI' });
    deals.push({ id: String(100 + i), properties: { pipeline: 'default' }, propertiesWithHistory: { dealstage: h.reverse() } });
  }
  return fakeProvider([
    [/api\.hubapi\.com\/crm\/v3\/pipelines\/deals/, () => ({ results: [{ id: 'default', label: 'Sales Pipeline', stages: [
      { id: 'appointmentscheduled', label: 'Appointment scheduled', displayOrder: 0, metadata: { isClosed: 'false' } },
      { id: 'qualifiedtobuy', label: 'Qualified to buy', displayOrder: 1, metadata: { isClosed: 'false' } },
      { id: 'closedwon', label: 'Closed won', displayOrder: 2, metadata: { isClosed: 'true' } },
    ] }] })],
    [/deals\/search/, () => ({ results: deals.map((d) => ({ id: d.id })) })],
    [/deals\/batch\/read/, (_u, init) => { const ids = JSON.parse(String(init!.body)).inputs.map((x: any) => x.id); return { results: deals.filter((d) => ids.includes(d.id)) }; }],
    [/automation\/v4\/flows/, () => ({ results: [{ id: 'f1', name: 'Qualify new appointments', isEnabled: true }, { id: 'f2', name: 'Old nurture', isEnabled: false }] })],
  ]);
}

/** Zendesk: one "Support" group, 14 tickets; 2 triggers. */
export function zendeskFixture() {
  const tickets = Array.from({ length: 14 }, (_, i) => ({
    id: i + 1, group_id: 7, status: i < 11 ? 'solved' : 'open', created_at: iso(25 - i),
    metric_set: { initially_assigned_at: iso(25 - i, 1), reply_time_in_minutes: { calendar: 180 }, solved_at: i < 11 ? iso(25 - i, 30) : null },
  }));
  return fakeProvider([
    [/acme\.zendesk\.com\/api\/v2\/groups\.json/, () => ({ groups: [{ id: 7, name: 'Support' }] })],
    [/acme\.zendesk\.com\/api\/v2\/incremental\/tickets\/cursor\.json/, () => ({ tickets, end_of_stream: true })],
    [/acme\.zendesk\.com\/api\/v2\/triggers\.json/, () => ({ triggers: [{ id: 1, title: 'Notify requester', active: true }] })],
    [/acme\.zendesk\.com\/api\/v2\/automations\.json/, () => ({ automations: [{ id: 2, title: 'Close solved after 4 days', active: true }] })],
  ]);
}

/** DocuSign: 12 envelopes, Client then Owner, owner signs slowly. */
export function docusignFixture() {
  const envelopes = Array.from({ length: 12 }, (_, i) => ({
    envelopeId: `e${i}`, status: i < 10 ? 'completed' : 'sent', sentDateTime: iso(28 - i * 2), completedDateTime: i < 10 ? iso(28 - i * 2, 50) : undefined,
    recipients: { signers: [
      { routingOrder: '1', roleName: 'Client', status: 'completed', deliveredDateTime: iso(28 - i * 2), signedDateTime: iso(28 - i * 2, 2) },
      { routingOrder: '2', roleName: 'Owner', status: i < 10 ? 'completed' : 'delivered', signedDateTime: i < 10 ? iso(28 - i * 2, 50) : undefined, email: 'owner@acme.test', name: 'Pat Owner' },
    ] },
  }));
  return fakeProvider([[/na4\.docusign\.net\/restapi\/v2\.1\/accounts\/[0-9a-f-]+\/envelopes/, () => ({ envelopes, totalSetSize: '12', endPosition: '11' })]]);
}

/** Make: one scenario failing 2 of 10 runs; n8n: one healthy workflow. */
export function automationFixture() {
  return fakeProvider([
    [/eu1\.make\.com\/api\/v2\/users\/me/, () => ({ authUser: { id: 1 } })],
    [/eu1\.make\.com\/api\/v2\/organizations/, () => ({ organizations: [{ id: 1 }] })],
    [/eu1\.make\.com\/api\/v2\/teams/, () => ({ teams: [{ id: 2 }] })],
    [/eu1\.make\.com\/api\/v2\/scenarios\/\d+\/logs/, () => ({ scenarioLogs: Array.from({ length: 10 }, (_, i) => ({ status: i < 2 ? 3 : 1, timestamp: iso(i + 1) })) })],
    [/eu1\.make\.com\/api\/v2\/scenarios/, () => ({ scenarios: [{ id: 55, name: 'New HubSpot deal to QuickBooks invoice', isActive: true, usedPackages: ['hubspotcrm', 'quickbooks'] }] })],
    [/n8n\.acme\.example\/api\/v1\/workflows/, () => ({ data: [{ id: 'w1', name: 'Zendesk to Slack alerts', active: true, nodes: [{ type: 'n8n-nodes-base.zendeskTrigger' }, { type: 'n8n-nodes-base.slack' }] }] })],
    [/n8n\.acme\.example\/api\/v1\/executions/, () => ({ data: [{ status: 'success', startedAt: iso(1) }, { status: 'success', startedAt: iso(2) }, { status: 'success', startedAt: iso(40) }] })],
    [/api\.zapier\.com\/v2\/zaps/, () => ({ data: [{ id: 'z1', title: 'Calendly to HubSpot', is_enabled: true, steps: [{ action: { title: 'Invitee Created', app: { title: 'Calendly' } } }, { action: { title: 'Create Contact', app: { title: 'HubSpot' } } }] }], links: { next: null } })],
  ]);
}

/** Google Admin: 3 users; Notion granted by 2, an unknown app by 1. */
export function googleAdminFixture(owner = 'owner@acme.test', sam = 'sam@acme.test') {
  const tokens: Record<string, any[]> = {
    u1: [{ clientId: 'notion-cid', displayText: 'Notion' }, { clientId: 'x-cid', displayText: 'Acme Quote Builder' }],
    u2: [{ clientId: 'notion-cid', displayText: 'Notion' }],
    u3: [],
  };
  return fakeProvider([
    [/directory\/v1\/users\/u\d\/tokens/, (u) => ({ items: tokens[/users\/(u\d)\//.exec(u)![1]] })],
    [/directory\/v1\/users\?/, () => ({ users: [
      { id: 'u1', primaryEmail: owner, organizations: [{ department: 'Ops', primary: true }] },
      { id: 'u2', primaryEmail: sam, organizations: [{ department: 'Sales', primary: true }] },
      { id: 'u3', primaryEmail: 'gone@acme.test', suspended: true },
    ] })],
    [/applications\/token/, () => ({ items: [{ id: { time: iso(3) }, events: [{ parameters: [{ name: 'client_id', value: 'notion-cid' }] }] }] })],
  ]);
}

/** Tries each fake in order; the first that routes the URL answers. */
export function mergeFakes(...fakes: ReturnType<typeof fakeProvider>[]) {
  const calls: string[] = [];
  return {
    calls,
    fetch: async (url: string, init?: RequestInit) => {
      calls.push(url);
      for (const f of fakes) {
        const r = await f.fetch(url, init);
        if (r.status !== 404 || !(await r.clone().text()).includes('"unrouted"')) return r;
      }
      return new Response(JSON.stringify({ error: 'unrouted', url }), { status: 404 });
    },
  };
}
