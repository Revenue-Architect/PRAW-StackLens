// Fixture coverage for the remaining business sources.
import { afterEach, describe, expect, it } from 'vitest';
import { setProviderFetch } from '../../lib/connectors/http';
import { scanPipedrive, scanSalesforce } from '../../lib/scanners/crm-pipelines';
import { scanIntercom, scanJira } from '../../lib/scanners/ticket-queues';
import { scanAsana, scanXero } from '../../lib/scanners/approvals';
import { scanEntra } from '../../lib/scanners/admin-inventory';
import { measureProcess } from '../../lib/process/math';
import { fakeProvider } from './fixtures';

const NOW = new Date('2026-12-01T00:00:00Z');
const iso = (d: number, h = 0) => new Date(NOW.getTime() - d * 86400000 + h * 3600000).toISOString();
const ctx = (extra: Record<string, string> = {}) => ({ accessToken: 't', extra, now: NOW, lookbackDays: 180 });
const CLOUD = '11111111-2222-3333-4444-555555555555';
afterEach(() => setProviderFetch(null));

describe('more business sources', () => {
  it('Salesforce: OpportunityHistory -> stages; automated-process users count as automation; flows inventoried', async () => {
    const hist = Array.from({ length: 6 }, (_, i) => [
      { OpportunityId: `o${i}`, StageName: 'Prospecting', CreatedDate: iso(20 - i), CreatedBy: { UserType: 'Standard' } },
      { OpportunityId: `o${i}`, StageName: 'Prospecting', CreatedDate: iso(20 - i, 1), CreatedBy: { UserType: 'Standard' } },
      { OpportunityId: `o${i}`, StageName: 'Closed Won', CreatedDate: iso(20 - i, 24), CreatedBy: { UserType: 'AutomatedProcess' } },
    ]).flat();
    setProviderFetch(fakeProvider([
      [/FROM%20OpportunityStage|FROM\+OpportunityStage/, () => ({ records: [{ MasterLabel: 'Prospecting', SortOrder: 1, IsClosed: false }, { MasterLabel: 'Closed Won', SortOrder: 2, IsClosed: true }] })],
      [/FROM(%20|\+)OpportunityHistory/, () => ({ records: hist })],
      [/FROM(%20|\+)FlowDefinitionView/, () => ({ records: [{ ApiName: 'Lead_Assign', Label: 'Lead assignment', IsActive: true }] })],
    ]).fetch);
    const s = await scanSalesforce(ctx({ instance_url: 'https://acme.my.salesforce.com' }));
    const m = measureProcess(s.maps[0].stages, s.maps[0].items, NOW);
    expect(m.steps[0]).toMatchObject({ name: 'Prospecting', medianDwellHours: 24, manualTouch: true });
    expect(m.steps[1]).toMatchObject({ manualTouch: false });
    expect(s.automations[0].name).toBe('Lead assignment');
  });

  it('Pipedrive: deal flow stage changes, app vs api source', async () => {
    setProviderFetch(fakeProvider([
      [/\/api\/v1\/pipelines/, () => ({ data: [{ id: 1, name: 'Sales' }] })],
      [/\/api\/v1\/stages/, () => ({ data: [{ id: 10, name: 'Lead in', pipeline_id: 1, order_nr: 1 }, { id: 11, name: 'Proposal', pipeline_id: 1, order_nr: 2 }] })],
      [/\/api\/v2\/deals/, () => ({ data: [{ id: 5, pipeline_id: 1, stage_id: 11, status: 'won', add_time: iso(10), close_time: iso(5) }] })],
      [/\/api\/v1\/deals\/5\/flow/, () => ({ data: [
        { object: 'dealChange', timestamp: iso(10), data: { field_key: 'stage_id', new_value: 10, log_time: iso(10).replace('T', ' ').slice(0, 19), change_source: 'api' } },
        { object: 'dealChange', timestamp: iso(8), data: { field_key: 'stage_id', new_value: 11, log_time: iso(8).replace('T', ' ').slice(0, 19), change_source: 'app' } },
      ] })],
    ]).fetch);
    const s = await scanPipedrive(ctx({ api_domain: 'https://acme.pipedrive.com' }));
    const m = measureProcess(s.maps[0].stages, s.maps[0].items, NOW);
    expect(m.steps.map((x) => x.name)).toEqual(['Lead in', 'Proposal', 'Won', 'Lost']);
    expect(m.steps[0]).toMatchObject({ manualTouch: false, medianDwellHours: 48 });
    expect(m.steps[1]).toMatchObject({ manualTouch: true, medianDwellHours: 72 });
  });

  it('Intercom: one queue per team from conversation statistics', async () => {
    const s0 = Math.floor(Date.parse(iso(4)) / 1000);
    setProviderFetch(fakeProvider([
      [/\/teams/, () => ({ teams: [{ id: '9', name: 'Billing' }] })],
      [/\/conversations\/search/, () => ({ conversations: [{ id: 'c1', created_at: s0, state: 'closed', team_assignee_id: 9, statistics: { first_assignment_at: s0 + 600, first_admin_reply_at: s0 + 3600, last_close_at: s0 + 7200 } }] })],
    ]).fetch);
    const s = await scanIntercom(ctx());
    expect(s.maps[0]).toMatchObject({ name: 'Billing', sourceToolSlug: 'intercom' });
    expect(measureProcess(s.maps[0].stages, s.maps[0].items, NOW).itemsCompleted30d).toBe(1);
  });

  it('Jira: statuses from changelog, apps are automation, service desks are ticket queues', async () => {
    setProviderFetch(fakeProvider([[/\/rest\/api\/3\/search\/jql/, () => ({ issues: [{
      id: '1', fields: { created: iso(6), resolutiondate: iso(2), status: { id: '3', name: 'Done', statusCategory: { key: 'done' } }, project: { id: 'p', key: 'HELP', name: 'Helpdesk', projectTypeKey: 'service_desk' } },
      changelog: { histories: [
        { created: iso(5), author: { accountType: 'app' }, items: [{ field: 'status', from: '1', fromString: 'Open', to: '2', toString: 'In Progress' }] },
        { created: iso(2), author: { accountType: 'atlassian' }, items: [{ field: 'status', from: '2', fromString: 'In Progress', to: '3', toString: 'Done' }] },
      ] } }] })]]).fetch);
    const s = await scanJira(ctx({ cloud_id: CLOUD }));
    expect(s.maps[0]).toMatchObject({ kind: 'ticket_queue', name: 'Helpdesk (HELP)' });
    expect(s.maps[0].stages.map((x) => x.name)).toEqual(['Open', 'In Progress', 'Done']);
    const m = measureProcess(s.maps[0].stages, s.maps[0].items, NOW);
    expect(m.steps[1]).toMatchObject({ manualTouch: false, medianDwellHours: 72 });
  });

  it('Asana approvals and Xero bills; Xero suppliers feed the vendor list', async () => {
    setProviderFetch(fakeProvider([
      [/\/workspaces\/\d+\/tasks\/search/, () => ({ data: [{ gid: 't1', created_at: iso(3), completed: true, completed_at: iso(1), memberships: [{ project: { gid: '7', name: 'Purchasing' } }] }] })],
      [/\/workspaces/, () => ({ data: [{ gid: '42', name: 'Acme' }] })],
      [/api\.xro\/2\.0\/Invoices/, () => ({ Invoices: [{ InvoiceID: 'i1', Status: 'PAID', DateString: iso(10), FullyPaidOnDate: `/Date(${Date.parse(iso(2))}+0000)/` }, { InvoiceID: 'i2', Status: 'SUBMITTED', DateString: iso(5), UpdatedDateUTC: iso(4) }] })],
      [/api\.xro\/2\.0\/Contacts/, () => ({ Contacts: [{ Name: 'Slack Technologies' }] })],
    ]).fetch);
    const a = await scanAsana(ctx());
    expect(a.maps[0]).toMatchObject({ name: 'Approvals: Purchasing', kind: 'approval_chain' });
    const x = await scanXero(ctx({ tenant_id: CLOUD }));
    const m = measureProcess(x.maps[0].stages, x.maps[0].items, NOW);
    expect(m.steps.map((s) => s.itemsOpen)).toEqual([0, 1, 0, 0]);
    expect(m.itemsCompleted30d).toBe(1);
    expect(x.vendorNames).toEqual(['Slack Technologies']);
  });

  it('Entra: user consents and SSO assignments, Microsoft first-party apps excluded', async () => {
    const SP1 = 'aaaaaaaa-0000-0000-0000-000000000001', SP2 = 'aaaaaaaa-0000-0000-0000-000000000002';
    setProviderFetch(fakeProvider([
      [/\/users\?/, () => ({ value: [{ id: 'u1', mail: 'a@acme.test', userPrincipalName: 'a@acme.test', department: 'Ops' }, { id: 'u2', mail: 'b@acme.test', userPrincipalName: 'b@acme.test', department: 'Sales' }] })],
      [/servicePrincipals\/aaaaaaaa-0000-0000-0000-000000000002\/appRoleAssignedTo/, () => ({ value: [{ principalId: 'u2', principalType: 'User' }] })],
      [/servicePrincipals\?/, () => ({ value: [
        { id: SP1, appId: 'app-hub', displayName: 'HubSpot', appOwnerOrganizationId: 'x' },
        { id: SP2, appId: 'app-zoom', displayName: 'Zoom', appOwnerOrganizationId: 'y', tags: ['WindowsAzureActiveDirectoryIntegratedApp'] },
        { id: 'aaaaaaaa-0000-0000-0000-000000000003', appId: 'ms', displayName: 'Microsoft Teams', appOwnerOrganizationId: 'f8cdef31-a31e-4b4a-93e4-5f571e91255a' },
      ] })],
      [/oauth2PermissionGrants/, () => ({ value: [{ clientId: SP1, consentType: 'Principal', principalId: 'u1' }, { clientId: 'aaaaaaaa-0000-0000-0000-000000000003', consentType: 'AllPrincipals' }] })],
      [/auditLogs\/signIns/, () => new Response('{"error":{"code":"Authentication_RequestFromNonPremiumTenantOrB2CTenant"}}', { status: 403 })],
    ]).fetch);
    const s = await scanEntra(ctx());
    expect(s.apps.map((a) => [a.name, a.userEmails])).toEqual([['HubSpot', ['a@acme.test']], ['Zoom', ['b@acme.test']]]);
    expect(s.warnings[0]).toMatch(/Entra ID P1/);
  });
});
