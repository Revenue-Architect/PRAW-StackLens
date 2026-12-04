import { afterEach, describe, expect, it } from 'vitest';
import { setProviderFetch } from '../../lib/connectors/http';
import { AllowlistViolation, QuickBooksReadClient, scanQuickBooks } from '../../lib/scanners/quickbooks';
import { fakeProvider } from './fixtures';

const BASE = 'https://sandbox-quickbooks.api.intuit.com';
afterEach(() => setProviderFetch(null));

describe('QuickBooks read-only allowlist', () => {
  it('rejects writes, other paths and non-allowlisted queries before any request is made', async () => {
    const p = fakeProvider([[/./, () => ({})]]);
    setProviderFetch(p.fetch);
    const c = new QuickBooksReadClient('tok', '123', BASE);
    await expect(c.request('POST', '/v3/company/123/purchase')).rejects.toThrow(AllowlistViolation);
    await expect(c.request('GET', '/v3/company/123/companyinfo/123')).rejects.toThrow(AllowlistViolation);
    await expect(c.request('GET', '/v3/company/999/query', 'select * from Vendor')).rejects.toThrow(AllowlistViolation);
    await expect(c.query('select * from Customer')).rejects.toThrow(AllowlistViolation);
    await expect(c.query("select * from Vendor where Active = 'true'; delete from Vendor")).rejects.toThrow(AllowlistViolation);
    await expect(c.query("select * from Vendor where Active = 'true' -- x")).rejects.toThrow(AllowlistViolation);
    await expect(c.query('select Id from Vendor')).rejects.toThrow(AllowlistViolation);
    expect(() => new QuickBooksReadClient('tok', '12/../3', BASE)).toThrow(AllowlistViolation);
    expect(p.calls).toEqual([]);
  });

  it('pages vendors and counts purchases and bills per vendor', async () => {
    const vendors = Array.from({ length: 1000 }, (_, i) => ({ DisplayName: `Vendor ${i}` }));
    const p = fakeProvider([
      [/from%20Vendor.*startposition%201%20/, () => ({ QueryResponse: { Vendor: [{ DisplayName: 'Slack Technologies' }, ...vendors.slice(1)] } })],
      [/from%20Vendor.*startposition%201001/, () => ({ QueryResponse: { Vendor: [{ DisplayName: 'HubSpot Inc' }] } })],
      [/from%20Purchase/, () => ({ QueryResponse: { Purchase: [{ EntityRef: { name: 'Slack Technologies' } }, { EntityRef: { name: 'Slack Technologies' } }] } })],
      [/from%20Bill/, () => ({ QueryResponse: { Bill: [{ VendorRef: { name: 'HubSpot Inc' } }] } })],
    ]);
    setProviderFetch(p.fetch);
    const s = await scanQuickBooks(new QuickBooksReadClient('tok', '123', BASE), { lookbackDays: 180, now: new Date('2026-12-01') });
    expect(s.vendorTools).toContainEqual({ name: 'Slack Technologies', transactions: 2 });
    expect(s.vendorTools).toContainEqual({ name: 'HubSpot Inc', transactions: 1 });
    expect(p.calls.every((u) => u.startsWith(`${BASE}/v3/company/123/query?query=`))).toBe(true);
    expect(decodeURIComponent(p.calls.find((u) => u.includes('Purchase'))!)).toContain("TxnDate >= '2026-06-04'");
  });
});
