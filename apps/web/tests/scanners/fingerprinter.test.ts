import { describe, expect, it } from 'vitest';
import { fingerprint, merchantFrom, parseFrom } from '../../lib/scanners/fingerprinter';
import { CATALOG } from './fixtures';

const now = new Date('2026-12-01T12:00:00Z');
const d = (daysAgo: number) => new Date(now.getTime() - daysAgo * 86400000);

describe('receipt fingerprinter', () => {
  it('parses From headers and root domains', () => {
    expect(parseFrom('"Notion Labs" <billing@mail.notion.so>')).toMatchObject({ name: 'Notion Labs', domain: 'mail.notion.so', rootDomain: 'notion.so' });
    expect(parseFrom('receipts@shop.example.co.uk').rootDomain).toBe('example.co.uk');
    expect(merchantFrom('Linear via Stripe', 'Your receipt from Linear Orbit Inc. #1234')).toContain('Linear Orbit');
  });

  it('matches direct vendor domains and scores by receipts in the last 90 days', () => {
    const r = fingerprint([
      { from: 'Slack <feedback@slack.com>', subject: 'Your Slack invoice for November', date: d(5) },
      { from: 'Slack <feedback@slack.com>', subject: 'Your Slack invoice for October', date: d(35) },
      { from: 'HubSpot <billing@hubspot.com>', subject: 'Receipt for your HubSpot subscription', date: d(20) },
      { from: 'Trello <no-reply@trello.com>', subject: 'Welcome to Trello!', date: d(150) },
      { from: 'Slack <feedback@slack.com>', subject: 'Someone mentioned you', date: d(2) },
    ], CATALOG, now);
    const by = Object.fromEntries(r.detections.map((x) => [x.slug, x]));
    expect(by.slack.confidence).toBe(0.9);
    expect(by.hubspot.confidence).toBe(0.75);
    expect(by.trello.confidence).toBe(0.55);
    expect(by.slack.evidence).toEqual({ domain: 'slack.com', receipts_90d: 2, receipts_total: 2, welcome_emails: 0, last_seen: d(5).toISOString().slice(0, 10) });
  });

  it('resolves Stripe and Paddle receipts to the real merchant, not the processor', () => {
    const r = fingerprint([
      { from: 'Notion via Stripe <invoice+statements@stripe.com>', subject: 'Your receipt from Notion Labs, Inc. #2041-7781', date: d(10) },
      { from: 'Notion via Stripe <invoice+statements@stripe.com>', subject: 'Your receipt from Notion Labs, Inc. #2041-7782', date: d(40) },
      { from: 'Paddle <help@paddle.com>', subject: 'Your receipt for Linear', date: d(12) },
      { from: 'Stripe <receipts@stripe.com>', subject: 'Your receipt from Acme Bakery #11', date: d(3) },
    ], CATALOG, now);
    const slugs = r.detections.map((x) => x.slug);
    expect(slugs).toContain('notion');
    expect(slugs).toContain('linear');
    expect(slugs).not.toContain('stripe');
    expect(r.detections.find((x) => x.slug === 'notion')!.evidence).toMatchObject({ via: 'stripe', receipts_90d: 2, domain: 'notion.so' });
    expect(r.unresolved_intermediary_receipts).toBe(1);
  });

  it('never counts a Google Play receipt as Google Workspace', () => {
    const r = fingerprint([
      { from: 'Google Play <googleplay-noreply@google.com>', subject: 'Your Google Play Order Receipt from Nov 3, 2026', date: d(20) },
      { from: 'Google Payments <payments-noreply@google.com>', subject: 'Your Google One receipt', date: d(25) },
    ], CATALOG, now);
    expect(r.detections.map((x) => x.slug)).not.toContain('google_workspace');
    const ws = fingerprint([
      { from: 'Google Workspace <payments-noreply@google.com>', subject: 'Your Google Workspace invoice is available', date: d(20) },
    ], CATALOG, now);
    expect(ws.detections.map((x) => x.slug)).toEqual(['google_workspace']);
  });

  it('leaves Apple receipts unresolved and ignores mail outside the lookback window', () => {
    const r = fingerprint([
      { from: 'Apple <no_reply@email.apple.com>', subject: 'Your receipt from Apple.', date: d(5) },
      { from: 'Slack <feedback@slack.com>', subject: 'Your Slack invoice', date: d(400) },
    ], CATALOG, now, 180);
    expect(r.detections).toEqual([]);
    expect(r.unresolved_intermediary_receipts).toBe(1);
  });

  it('keeps no sender addresses or subjects in its output', () => {
    const r = fingerprint([{ from: 'Jane Doe <jane.doe@notion.so>', subject: 'Invoice 4471 for Jane Doe secret project', date: d(1) }], CATALOG, now);
    const s = JSON.stringify(r);
    expect(s).not.toMatch(/jane|4471|secret/i);
  });
});
