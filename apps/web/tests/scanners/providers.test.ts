import { afterEach, describe, expect, it } from 'vitest';
import { setProviderFetch } from '../../lib/connectors/http';
import { providerConfig, tokenRequest } from '../../lib/connectors/registry';
import { verifyApiKey } from '../../lib/connectors/extras';
import { scanGoogleWorkspace } from '../../lib/scanners/google-workspace';
import { scanMicrosoft365 } from '../../lib/scanners/microsoft-365';
import { fakeProvider } from './fixtures';

const now = new Date('2026-12-01T12:00:00Z');
const ms = (daysAgo: number) => String(now.getTime() - daysAgo * 86400000);
afterEach(() => setProviderFetch(null));

it('uses Atlassian JSON token requests and prevents token request redirects', () => {
  const request = tokenRequest(providerConfig('jira'), { grant_type: 'refresh_token', refresh_token: 'fixture' });
  expect(request).toMatchObject({ method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' } });
  expect(JSON.parse(String(request.body))).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'fixture', client_id: '', client_secret: '' });
  expect(tokenRequest(providerConfig('google_workspace'), {}).redirect).toBe('error');
});

it('verifies a Make key using its declared organization read scope', async () => {
  const fake = fakeProvider([[/^https:\/\/eu1\.make\.com\/api\/v2\/organizations\?/, () => ({ organizations: [] })]]);
  setProviderFetch(fake.fetch);
  await verifyApiKey('make', 'fixture', { zone: 'eu1.make.com' });
  expect(fake.calls).toHaveLength(1);
});

it('never forwards a Graph bearer to a provider pagination URL outside the expected Graph resource', async () => {
  const fake = fakeProvider([[/^https:\/\/graph\.microsoft\.com\/v1\.0\/me\/messages\?/, () => ({
    value: [], '@odata.nextLink': 'https://unexpected.example/next-page',
  })]]);
  setProviderFetch(fake.fetch);
  await expect(scanMicrosoft365('fixture', { lookbackDays: 30 })).rejects.toThrow('unexpected pagination URL');
  expect(fake.calls).toHaveLength(1);
});

export function googleFixture() {
  const msgs: Record<string, { internalDate: string; from: string; subject: string }> = {
    m1: { internalDate: ms(3), from: 'Slack <feedback@slack.com>', subject: 'Your Slack invoice' },
    m2: { internalDate: ms(4), from: 'Mom <mom@example.com>', subject: 'Dinner Sunday?' },
    m3: { internalDate: ms(40), from: 'Notion via Stripe <invoice@stripe.com>', subject: 'Your receipt from Notion Labs #1' },
    m4: { internalDate: ms(400), from: 'Slack <feedback@slack.com>', subject: 'Your Slack invoice' },
    m5: { internalDate: ms(401), from: 'x <x@y.com>', subject: 'never fetched' },
  };
  return fakeProvider([
    [/gmail\/v1\/users\/me\/messages\?maxResults/, (u) => u.includes('pageToken=p2') ? { messages: [{ id: 'm4' }, { id: 'm5' }] } : { messages: [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }], nextPageToken: 'p2' }],
    [/gmail\/v1\/users\/me\/messages\/m\d/, (u) => {
      const m = msgs[/messages\/(m\d)/.exec(u)![1]];
      return { internalDate: m.internalDate, payload: { headers: [{ name: 'From', value: m.from }, { name: 'Subject', value: m.subject }] } };
    }],
    [/calendar\/v3/, () => ({ items: [
      { summary: 'Weekly pipeline review (HubSpot)', recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO'] },
      { summary: 'Gym', recurrence: ['RRULE:FREQ=DAILY'] },
      { summary: 'One-off', recurrence: undefined },
      { summary: 'Month-end close', recurrence: ['RRULE:FREQ=MONTHLY;BYMONTHDAY=1'], status: 'cancelled' },
    ] })],
    [/drive\/v3\/files/, () => ({ files: [
      { name: 'Client onboarding checklist', mimeType: 'application/vnd.google-apps.document' },
      { name: 'Invoice tracker 2026', mimeType: 'application/vnd.google-apps.spreadsheet' },
      { name: 'Processed photos', mimeType: 'image/jpeg' },
    ] })],
  ]);
}

describe('Google Workspace scanner', () => {
  it('pages Gmail without q, stops at the lookback date, keeps only receipt-like headers', async () => {
    const p = googleFixture();
    setProviderFetch(p.fetch);
    const s = await scanGoogleWorkspace('tok', { lookbackDays: 180, now });
    expect(p.calls.filter((u) => u.includes('/messages?')).every((u) => !/[?&]q=/.test(u))).toBe(true);
    expect(s.mail.map((m) => m.subject)).toEqual(['Your Slack invoice', 'Your receipt from Notion Labs #1']);
    expect(s.messagesScanned).toBe(5);
    expect(s.recurringMeetings).toEqual([{ title: 'Weekly pipeline review (HubSpot)', frequency: 'weekly' }]);
    expect(s.trackerFiles).toEqual([{ name: 'Client onboarding checklist', kind: 'document' }, { name: 'Invoice tracker 2026', kind: 'spreadsheet' }]);
  });

  it('warns when the message cap is hit before the lookback date', async () => {
    const p = googleFixture();
    setProviderFetch(p.fetch);
    const s = await scanGoogleWorkspace('tok', { lookbackDays: 180, now, maxMessages: 3 });
    expect(s.messagesScanned).toBe(3);
    expect(s.warnings[0]).toMatch(/3-message cap/);
  });
});

describe('inline time budget', () => {
  it('stops reading mail at the deadline and says how far it got', async () => {
    const p = googleFixture();
    setProviderFetch(p.fetch);
    const s = await scanGoogleWorkspace('tok', { lookbackDays: 180, now, deadline: Date.now() - 1 });
    expect(s.messagesScanned).toBe(0);
    expect(s.warnings[0]).toMatch(/before the time limit/);
    expect(s.recurringMeetings).toHaveLength(1);
  });
});

describe('Microsoft 365 scanner', () => {
  it('filters by date server-side, follows nextLink, reads series masters and drive titles', async () => {
    const p = fakeProvider([
      [/\/me\/messages\?page=2/, () => ({ value: [{ from: { emailAddress: { address: 'a@b.com' } }, subject: 'lunch', receivedDateTime: now.toISOString() }] })],
      [/\/me\/messages\?/, () => ({ value: [{ from: { emailAddress: { name: 'HubSpot', address: 'billing@hubspot.com' } }, subject: 'Receipt for your subscription', receivedDateTime: new Date(now.getTime() - 86400000).toISOString() }], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/messages?page=2' })],
      [/\/me\/events/, () => ({ value: [
        { subject: 'Biweekly ops sync', recurrence: { pattern: { type: 'weekly', interval: 2 } } },
        { subject: 'Board update', recurrence: { pattern: { type: 'absoluteMonthly', interval: 1 } } },
        { subject: 'Cancelled thing', isCancelled: true, recurrence: { pattern: { type: 'daily' } } },
      ] })],
      [/search\(q='sop'\)/, () => ({ value: [{ name: 'Refund SOP.docx', file: { mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' } }, { name: 'SOP', folder: {} }] })],
      [/search\(q='tracker'\)/, () => ({ value: [{ name: 'Lead tracker.xlsx', file: { mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } }] })],
      [/search\(q=/, () => ({ value: [] })],
    ]);
    setProviderFetch(p.fetch);
    const s = await scanMicrosoft365('tok', { lookbackDays: 90, now });
    expect(decodeURIComponent(p.calls[0])).toContain('receivedDateTime ge 2026-09-02');
    expect(s.messagesScanned).toBe(2);
    expect(s.mail).toHaveLength(1);
    expect(s.recurringMeetings).toEqual([{ title: 'Biweekly ops sync', frequency: 'biweekly' }, { title: 'Board update', frequency: 'monthly' }]);
    expect(s.trackerFiles).toEqual([{ name: 'Refund SOP.docx', kind: 'document' }, { name: 'Lead tracker.xlsx', kind: 'spreadsheet' }]);
  });
});
