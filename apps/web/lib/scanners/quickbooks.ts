// QuickBooks has no read-only scope, so every call passes this allowlist: GET query of Vendor, Purchase or Bill only.
import { env } from '../env';
import { providerJson } from '../connectors/http';
import { emptySignals, type ScanSignals } from './signals';

import { AllowlistViolation } from '../connectors/allowlist';
export { AllowlistViolation };

const ALLOWED_QUERY = /^select \* from (Vendor|Purchase|Bill)( where [A-Za-z.]+ (=|>=|<=|>|<) '[0-9A-Za-z\- :]+'( and [A-Za-z.]+ (=|>=|<=|>|<) '[0-9A-Za-z\- :]+')*)?( startposition \d+)?( maxresults \d+)?$/i;

export class QuickBooksReadClient {
  constructor(private accessToken: string, private realmId: string, private base = env().INTUIT_ENVIRONMENT === 'sandbox'
    ? 'https://sandbox-quickbooks.api.intuit.com' : 'https://quickbooks.api.intuit.com') {
    if (!/^\d+$/.test(realmId)) throw new AllowlistViolation('invalid realm id');
  }

  /** The only network path. Anything other than an allowlisted GET query throws before a request is made. */
  async request(method: string, path: string, query?: string): Promise<any> {
    if (method !== 'GET') throw new AllowlistViolation(`QuickBooks ${method} is not allowed (read-only allowlist)`);
    if (path !== `/v3/company/${this.realmId}/query`) throw new AllowlistViolation(`QuickBooks path ${path} is not allowed (read-only allowlist)`);
    if (!query || !ALLOWED_QUERY.test(query.trim()) || /;|--|\/\*/.test(query)) throw new AllowlistViolation(`QuickBooks query not allowed: ${query}`);
    return providerJson('quickbooks', `${this.base}${path}?query=${encodeURIComponent(query.trim())}&minorversion=75`, {
      headers: { authorization: `Bearer ${this.accessToken}`, accept: 'application/json' },
    });
  }

  query(q: string) { return this.request('GET', `/v3/company/${this.realmId}/query`, q); }

  /** Pages a query 1000 rows at a time, up to `max` rows. */
  async all(entity: 'Vendor' | 'Purchase' | 'Bill', where = '', max = 5000): Promise<any[]> {
    const rows: any[] = [];
    for (let start = 1; rows.length < max; start += 1000) {
      const r = await this.query(`select * from ${entity}${where ? ` where ${where}` : ''} startposition ${start} maxresults 1000`);
      const page = r?.QueryResponse?.[entity] ?? [];
      rows.push(...page);
      if (page.length < 1000) break;
    }
    return rows;
  }
}

/** Active vendors, ranked by how often the business paid them in the lookback window. */
export async function scanQuickBooks(client: QuickBooksReadClient, opts: { lookbackDays: number; now?: Date }): Promise<ScanSignals> {
  const out = emptySignals();
  const since = new Date((opts.now ?? new Date()).getTime() - opts.lookbackDays * 86400000).toISOString().slice(0, 10);
  const vendors = await client.all('Vendor', "Active = 'true'");
  const counts = new Map<string, number>();
  for (const entity of ['Purchase', 'Bill'] as const) {
    for (const t of await client.all(entity, `TxnDate >= '${since}'`)) {
      const name: string | undefined = t.EntityRef?.name ?? t.VendorRef?.name;
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  for (const v of vendors) {
    const name: string = v.DisplayName ?? v.CompanyName;
    if (name) out.vendorTools.push({ name, transactions: counts.get(name) ?? 0 });
  }
  return out;
}
