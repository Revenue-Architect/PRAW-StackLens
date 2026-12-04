// Turns mail header metadata (From, Subject, Date only) into per-tool detections. Pure and deterministic.
// Privacy: output holds per-tool counts and the vendor's root domain only, never sender addresses or subjects.
import { buildMatcher, normalize, type CatalogLite } from '../audit/catalog-match';

export type MailHeader = { from: string; subject: string; date: Date };
export type Detection = {
  slug: string;
  confidence: number;
  evidence: { domain: string; receipts_90d: number; receipts_total: number; welcome_emails: number; last_seen: string; via?: string };
};
export type FingerprintResult = { detections: Detection[]; unresolved_intermediary_receipts: number; considered: number };

export const SUBJECT_FILTER = /invoice|receipt|subscription|welcome to|reset your password|statement|payment received/i;
const BILLING = /invoice|receipt|subscription|statement|payment received|renewal|your order/i;
const WELCOME = /welcome to|reset your password|verify your|confirm your (email|account)/i;

/** Payment processors and app stores that send receipts on behalf of other vendors. */
export const INTERMEDIARIES: Record<string, string> = {
  'stripe.com': 'stripe', 'paddle.com': 'paddle', 'paddle.net': 'paddle', 'chargebee.com': 'chargebee', 'recurly.com': 'recurly',
  'apple.com': 'apple', 'email.apple.com': 'apple', 'google.com': 'google', 'microsoft.com': 'microsoft',
};
// Platform senders whose receipts can be for the platform's own product or for something else entirely.
const PLATFORM_PRODUCTS: Record<string, { re: RegExp; slug: string | null }[]> = {
  google: [{ re: /google workspace|g suite|gsuite/i, slug: 'google_workspace' }, { re: /google play|youtube|google one|google cloud|google ads|google store/i, slug: null }],
  microsoft: [{ re: /microsoft 365|office 365|m365/i, slug: 'microsoft_365' }, { re: /xbox|microsoft store|azure/i, slug: null }],
  apple: [],
};

const TWO_LEVEL_SUFFIXES = new Set(['co.uk', 'com.au', 'co.nz', 'co.jp', 'com.br', 'co.in', 'com.mx', 'co.za']);

export function parseFrom(from: string): { name: string; address: string; domain: string; rootDomain: string } {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(from);
  const address = (m ? m[2] : from).trim().toLowerCase();
  const name = (m ? m[1] : '').trim();
  const domain = address.includes('@') ? address.split('@').pop()! : address;
  const parts = domain.split('.');
  const lastTwo = parts.slice(-2).join('.');
  const rootDomain = TWO_LEVEL_SUFFIXES.has(lastTwo) ? parts.slice(-3).join('.') : lastTwo;
  return { name, address, domain, rootDomain };
}

const COMPANY_SUFFIX = /\b(inc|llc|ltd|limited|labs|technologies|software|hq|corp|corporation|gmbh|co|team|billing|payments?)\b\.?/gi;
/** "Slack Technologies, LLC" -> "Slack". */
export const stripCompanySuffix = (name: string) => name.replace(COMPANY_SUFFIX, ' ').replace(/[,.]/g, ' ').replace(/\s+/g, ' ').trim();

/** "Your receipt from Notion Labs #2041" -> "Notion"; "Notion via Stripe" -> "Notion". */
export function merchantFrom(displayName: string, subject: string): string[] {
  const out: string[] = [];
  const s = /(?:receipt|invoice|order|subscription|payment|statement)\s+(?:from|for|to)\s+([^#\-–|(:]+)/i.exec(subject);
  if (s) out.push(s[1]);
  const via = /^(.+?)\s+(?:via|through|by)\s+/i.exec(displayName);
  if (via) out.push(via[1]);
  if (displayName) out.push(displayName);
  return out.map((x) => x.replace(COMPANY_SUFFIX, ' ').replace(/\s+/g, ' ').trim()).filter((x) => x.length >= 2);
}

export function fingerprint(headers: MailHeader[], catalog: CatalogLite[], now = new Date(), lookbackDays = 180): FingerprintResult {
  const matcher = buildMatcher(catalog);
  const byDomain: [string, string][] = catalog.flatMap((c) => c.vendorDomains.map((d) => [d.toLowerCase(), c.slug] as [string, string]))
    .sort((a, b) => b[0].length - a[0].length);
  const day = 86400000;
  const cutoff = now.getTime() - lookbackDays * day;
  const acc = new Map<string, { domain: string; r90: number; rAll: number; welcome: number; welcomeRecent: number; last: number; via?: string }>();
  let unresolved = 0;
  let considered = 0;

  for (const h of headers) {
    const t = h.date.getTime();
    if (!Number.isFinite(t) || t < cutoff || t > now.getTime() + day) continue;
    if (!SUBJECT_FILTER.test(h.subject)) continue;
    considered++;
    const billing = BILLING.test(h.subject);
    const welcome = !billing && WELCOME.test(h.subject);
    if (!billing && !welcome) continue;
    const f = parseFrom(h.from);
    const intermediary = INTERMEDIARIES[f.domain] ?? INTERMEDIARIES[f.rootDomain];

    let slug: string | undefined;
    let via: string | undefined;
    if (intermediary) {
      // Resolve the real merchant BEFORE domain matching, so a Google Play receipt never counts as Google Workspace.
      const products = PLATFORM_PRODUCTS[intermediary];
      if (products) {
        const hit = products.find((p) => p.re.test(`${f.name} ${h.subject}`));
        if (hit) slug = hit.slug ?? undefined;
        else if (intermediary === 'apple') slug = undefined;
        if (!hit && intermediary !== 'apple') slug = resolveMerchant(matcher, f.name, h.subject, intermediary);
      } else {
        slug = resolveMerchant(matcher, f.name, h.subject, intermediary);
        // A receipt from the processor about the processor itself ("Your Stripe invoice") is the processor as a tool.
        if (!slug && new RegExp(`\\b${intermediary}\\b`, 'i').test(h.subject) && catalog.some((c) => c.slug === intermediary)) slug = intermediary;
      }
      if (slug && slug !== intermediary) via = intermediary;
      if (!slug) { unresolved++; continue; }
    } else {
      slug = byDomain.find(([d]) => f.domain === d || f.domain.endsWith(`.${d}`))?.[1];
      if (!slug) continue;
    }

    const a = acc.get(slug) ?? { domain: catalog.find((c) => c.slug === slug)!.vendorDomains[0], r90: 0, rAll: 0, welcome: 0, welcomeRecent: 0, last: 0 };
    if (billing) { a.rAll++; if (t >= now.getTime() - 90 * day) a.r90++; }
    if (welcome) { a.welcome++; if (t >= now.getTime() - 90 * day) a.welcomeRecent++; }
    a.last = Math.max(a.last, t);
    if (via) a.via = via;
    acc.set(slug, a);
  }

  const detections: Detection[] = [...acc.entries()].map(([slug, a]) => ({
    slug,
    confidence: a.r90 >= 2 ? 0.9 : a.r90 === 1 ? 0.75 : 0.55,
    evidence: { domain: a.domain, receipts_90d: a.r90, receipts_total: a.rAll, welcome_emails: a.welcome, last_seen: new Date(a.last).toISOString().slice(0, 10), ...(a.via ? { via: a.via } : {}) },
  })).sort((x, y) => y.confidence - x.confidence || x.slug.localeCompare(y.slug));
  return { detections, unresolved_intermediary_receipts: unresolved, considered };
}

function resolveMerchant(matcher: ReturnType<typeof buildMatcher>, name: string, subject: string, intermediary: string): string | undefined {
  for (const cand of merchantFrom(name, subject)) {
    if (normalize(cand) === intermediary) continue;
    const m = matcher.match(cand);
    if (m && m.slug !== intermediary) return m.slug;
  }
  return undefined;
}
