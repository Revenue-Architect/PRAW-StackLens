import { afterEach, describe, expect, it } from 'vitest';
import { setProviderFetch } from '../../lib/connectors/http';
import { AllowlistViolation } from '../../lib/connectors/allowlist';
import { hubspotClient, salesforceClient, scanHubSpot } from '../../lib/scanners/crm-pipelines';
import { scanZendesk } from '../../lib/scanners/ticket-queues';
import { docusignClient, scanDocuSign } from '../../lib/scanners/approvals';
import { scanMake, scanN8n, scanZapier, automationStatus } from '../../lib/scanners/automations';
import { scanGoogleAdmin } from '../../lib/scanners/admin-inventory';
import { parseZapierHistory } from '../../lib/uploads/automation-csv';
import { measureProcess } from '../../lib/process/math';
import { assertPublicHttpsUrl, isPrivateAddress, setHostResolver } from '../../lib/connectors/public-url';
import { automationFixture, docusignFixture, googleAdminFixture, hubspotFixture, NOW, zendeskFixture } from './business-fixtures';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const ctx = (extra: Record<string, string> = {}) => ({ accessToken: 't', extra, now: NOW, lookbackDays: 180 });
const ACCT = '0b1d2c3e-4f50-6172-8394-a5b6c7d8e9f0';
afterEach(() => { setProviderFetch(null); setHostResolver(null); });

describe('CRM, helpdesk and approval fixtures', () => {
  it('HubSpot: stages from history, people vs workflows, workflows inventoried', async () => {
    setProviderFetch(hubspotFixture().fetch);
    const s = await scanHubSpot(ctx());
    expect(s.maps).toHaveLength(1);
    const m = measureProcess(s.maps[0].stages, s.maps[0].items, NOW);
    expect(m.steps.map((x) => x.name)).toEqual(['Appointment scheduled', 'Qualified to buy', 'Closed won']);
    expect(m.steps[0]).toMatchObject({ entries30d: 15, manualTouch: true, itemsOpen: 2 });
    expect(m.steps[1]).toMatchObject({ entries30d: 13, manualTouch: false, itemsOpen: 3 });
    expect(m.itemsCompleted30d).toBe(10);
    expect(s.automations.map((a) => [a.name, a.status])).toEqual([['Qualify new appointments', 'active'], ['Old nurture', 'paused']]);
  });

  it('Zendesk: one queue per group with the support lifecycle; triggers inventoried', async () => {
    setProviderFetch(zendeskFixture().fetch);
    const s = await scanZendesk(ctx({ subdomain: 'acme' }));
    expect(s.maps.map((m) => m.name)).toEqual(['Support']);
    const m = measureProcess(s.maps[0].stages, s.maps[0].items, NOW);
    expect(m.steps.map((x) => x.name)).toEqual(['New, not assigned', 'Waiting for first reply', 'Being worked', 'Solved']);
    expect(m.steps[0].medianDwellHours).toBe(1);
    expect(m.steps[1].medianDwellHours).toBe(2);
    expect(m.steps[2]).toMatchObject({ entries30d: 14, manualTouch: true, itemsOpen: 3, medianDwellHours: 27 });
    expect(s.automations).toHaveLength(2);
  });

  it('DocuSign: one chain per signer sequence, named by role only', async () => {
    setProviderFetch(docusignFixture().fetch);
    const s = await scanDocuSign(ctx({ base_uri: 'https://na4.docusign.net', account_id: ACCT }));
    expect(s.maps.map((m) => m.name)).toEqual(['Signatures: Client → Owner']);
    expect(JSON.stringify(s)).not.toMatch(/owner@acme|Pat Owner/);
    const m = measureProcess(s.maps[0].stages, s.maps[0].items, NOW);
    expect(m.steps[0]).toMatchObject({ name: 'Waiting for Client', medianDwellHours: 2, entries30d: 12 });
    expect(m.steps[1]).toMatchObject({ name: 'Waiting for Owner', medianDwellHours: 48, itemsOpen: 2, handoffRole: 'Owner' });
  });
});

describe('automation fixtures', () => {
  it('Make counts runs and failures and flags > 5% failure as erroring; n8n counts 30-day runs; Zapier lists Zaps', async () => {
    setProviderFetch(automationFixture().fetch);
    const make = await scanMake(ctx({ zone: 'eu1.make.com' }));
    expect(make.automations[0]).toMatchObject({ name: 'New HubSpot deal to QuickBooks invoice', runs30d: 10, failedRuns30d: 2, status: 'erroring' });
    const n8n = await scanN8n(ctx({ base_url: 'https://n8n.acme.example' }));
    expect(n8n.automations[0]).toMatchObject({ runs30d: 2, failedRuns30d: 0, status: 'active' });
    expect(n8n.automations[0].apps).toEqual(['zendesk', 'slack']);
    const zap = await scanZapier(ctx());
    expect(zap.automations[0]).toMatchObject({ name: 'Calendly to HubSpot', status: 'active', runs30d: null });
    expect(zap.automations[0].apps).toEqual(expect.arrayContaining(['Calendly', 'HubSpot']));
    expect(automationStatus(true, 100, 5)).toBe('active');
    expect(automationStatus(true, 100, 6)).toBe('erroring');
  });

  it('parses a Zapier task-history CSV (quoted fields, other columns ignored)', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sl-csv-'));
    const f = path.join(dir, 'h.csv');
    const d = (n: number) => new Date(NOW.getTime() - n * 86400000).toISOString();
    await writeFile(f, `﻿Zap ID,Zap Title,Status,Date,Task Data\n` +
      `z1,"Calendly to HubSpot, v2",success,${d(1)},"{""a"":1}"\n` + `z1,"Calendly to HubSpot, v2",error,${d(2)},"line1\nline2"\n` +
      `z1,"Calendly to HubSpot, v2",success,${d(45)},x\n` + `z2,Invoices,halted,${d(3)},x\n`);
    const r = await parseZapierHistory(f, NOW);
    expect(r).toEqual([
      { externalId: 'z1', name: 'Calendly to HubSpot, v2', runs30d: 2, failedRuns30d: 1, lastRunAt: new Date(d(1)) },
      { externalId: 'z2', name: 'Invoices', runs30d: 1, failedRuns30d: 1, lastRunAt: new Date(d(3)) },
    ]);
    await writeFile(f, 'name,age\nbob,3\n');
    await expect(parseZapierHistory(f, NOW)).rejects.toThrow(/not a Zapier task history/);
    await rm(dir, { recursive: true });
  });
});

describe('admin inventory fixture', () => {
  it('Google: apps granted across users with seats, departments and last use; suspended users skipped', async () => {
    setProviderFetch(googleAdminFixture().fetch);
    const s = await scanGoogleAdmin(ctx());
    const notion = s.apps.find((a) => a.name === 'Notion')!;
    expect(notion).toMatchObject({ userEmails: ['owner@acme.test', 'sam@acme.test'], departments: ['Ops', 'Sales'] });
    expect(notion.lastUsed).not.toBeNull();
    expect(s.apps.find((a) => a.name === 'Acme Quote Builder')!.userEmails).toEqual(['owner@acme.test']);
  });
});

describe('read-only allowlists', () => {
  it('Salesforce: only SELECTs on allowlisted objects', () => {
    const c = salesforceClient('t', 'https://acme.my.salesforce.com');
    const q = (soql: string) => c.permits('GET', '/services/data/v62.0/query', { q: soql });
    expect(q('SELECT Id FROM OpportunityHistory WHERE CreatedDate = LAST_N_DAYS:120')).toBe(true);
    expect(q('SELECT Id, Email FROM Contact')).toBe(false);
    expect(q("SELECT Id FROM Opportunity WHERE Name = 'x'; DELETE")).toBe(false);
    expect(c.permits('POST', '/services/data/v62.0/sobjects/Opportunity')).toBe(false);
    expect(c.permits('GET', '/services/data/v62.0/sobjects/Opportunity/006')).toBe(false);
  });

  it('DocuSign: envelope list only; HubSpot: read endpoints only', async () => {
    const d = docusignClient('t', 'https://na4.docusign.net', ACCT);
    expect(d.permits('GET', '/envelopes')).toBe(true);
    expect(d.permits('POST', '/envelopes')).toBe(false);
    expect(d.permits('GET', '/envelopes/e1/documents/combined')).toBe(false);
    expect(() => docusignClient('t', 'https://evil.example', ACCT)).toThrow(AllowlistViolation);
    const h = hubspotClient('t');
    expect(h.permits('POST', '/crm/v3/objects/deals/search')).toBe(true);
    expect(h.permits('POST', '/crm/v3/objects/deals')).toBe(false);
    expect(h.permits('GET', '/crm/v3/objects/deals/../contacts')).toBe(false);
    await expect(h.post('/automation/v4/flows', {})).rejects.toThrow(AllowlistViolation);
  });

  it('n8n URLs must be public https', async () => {
    expect(isPrivateAddress('10.1.2.3')).toBe(true);
    expect(isPrivateAddress('169.254.169.254')).toBe(true);
    expect(isPrivateAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateAddress('93.184.216.34')).toBe(false);
    setHostResolver(async (h) => (h === 'n8n.acme.example' ? [{ address: '93.184.216.34' }] : [{ address: '10.0.0.5' }]));
    await expect(assertPublicHttpsUrl('https://n8n.acme.example/api/v1/')).resolves.toBe('https://n8n.acme.example');
    await expect(assertPublicHttpsUrl('http://n8n.acme.example')).rejects.toThrow(/https/);
    await expect(assertPublicHttpsUrl('https://internal.acme.example')).rejects.toThrow(/not reachable/);
    await expect(assertPublicHttpsUrl('https://127.0.0.1')).rejects.toThrow(/not reachable/);
    await expect(assertPublicHttpsUrl('https://n8n.local')).rejects.toThrow(/not reachable/);
  });
});
