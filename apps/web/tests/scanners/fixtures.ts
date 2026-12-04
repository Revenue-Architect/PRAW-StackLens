import type { CatalogLite } from '../../lib/audit/catalog-match';

export const CATALOG: CatalogLite[] = [
  { slug: 'google_workspace', name: 'Google Workspace', category: 'productivity', vendorDomains: ['google.com', 'workspace.google.com'] },
  { slug: 'microsoft_365', name: 'Microsoft 365', category: 'productivity', vendorDomains: ['microsoft.com', 'office.com'] },
  { slug: 'stripe', name: 'Stripe', category: 'payments', vendorDomains: ['stripe.com'] },
  { slug: 'notion', name: 'Notion', category: 'docs', vendorDomains: ['notion.so', 'makenotion.com'] },
  { slug: 'slack', name: 'Slack', category: 'communication', vendorDomains: ['slack.com'] },
  { slug: 'hubspot', name: 'HubSpot', category: 'crm', vendorDomains: ['hubspot.com', 'hubspotemail.net'] },
  { slug: 'linear', name: 'Linear', category: 'project', vendorDomains: ['linear.app'] },
  { slug: 'quickbooks', name: 'QuickBooks', category: 'accounting', vendorDomains: ['intuit.com', 'quickbooks.com'] },
  { slug: 'trello', name: 'Trello', category: 'project', vendorDomains: ['trello.com'] },
] as any;

/** Routes provider fetches by URL substring; records every URL called. */
export function fakeProvider(routes: [RegExp, (url: string, init?: RequestInit) => unknown][]) {
  const calls: string[] = [];
  const f = async (url: string, init?: RequestInit) => {
    calls.push(url);
    const r = routes.find(([re]) => re.test(url));
    if (!r) return new Response(JSON.stringify({ error: 'unrouted', url }), { status: 404 });
    const body = await r[1](url, init);
    return body instanceof Response ? body : Response.json(body);
  };
  return { fetch: f, calls };
}
