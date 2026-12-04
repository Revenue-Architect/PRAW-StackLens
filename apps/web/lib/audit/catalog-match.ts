// Normalizes free-text tool mentions ("QBO", "GSuite", "Outlook") to integration_catalog slugs.
export type CatalogLite = { slug: string; name: string; category: string; vendorDomains: string[] };

const ALIASES: Record<string, string> = {
  qbo: 'quickbooks', quickbooksonline: 'quickbooks', intuitquickbooks: 'quickbooks',
  gsuite: 'google_workspace', googleapps: 'google_workspace', gmail: 'google_workspace', googledrive: 'google_workspace',
  googlecalendar: 'google_workspace', googlesheets: 'google_workspace', googledocs: 'google_workspace', gcal: 'google_workspace',
  o365: 'microsoft_365', office365: 'microsoft_365', m365: 'microsoft_365', outlook: 'microsoft_365', microsoftteams: 'microsoft_365',
  teams: 'microsoft_365', sharepoint: 'microsoft_365', onedrive: 'microsoft_365', excel: 'microsoft_365',
  sfdc: 'salesforce', salesforcecrm: 'salesforce', hubspotcrm: 'hubspot', jiraservicemanagement: 'jira', jsm: 'jira',
  integromat: 'make', makecom: 'make', mondaycom: 'monday', housecallpro: 'housecall_pro', servicetitan: 'servicetitan',
  docusignesign: 'docusign', zoomus: 'zoom', githubcom: 'github', macrocrm: 'macro_crm',
};

export const normalize = (s: string) => s.toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]/g, '');

export function buildMatcher(catalog: CatalogLite[]) {
  const index = new Map<string, string>();
  for (const c of catalog) {
    index.set(normalize(c.slug), c.slug);
    index.set(normalize(c.name), c.slug);
    for (const d of c.vendorDomains) index.set(normalize(d.split('.').slice(-2, -1)[0] ?? d), c.slug);
  }
  for (const [alias, slug] of Object.entries(ALIASES)) if (catalog.some((c) => c.slug === slug)) index.set(alias, slug);
  const bySlug = new Map(catalog.map((c) => [c.slug, c]));

  /** Exact (normalized) match on the whole mention. */
  function match(mention: string): CatalogLite | undefined {
    const n = normalize(mention);
    if (!n) return undefined;
    const slug = index.get(n) ?? index.get(n.replace(/(crm|app|online|cloud|hq)$/, ''));
    return slug ? bySlug.get(slug) : undefined;
  }

  /** Every catalog tool named anywhere inside a sentence (word-boundary, normalized). */
  function findIn(text: string): CatalogLite[] {
    const words = text.toLowerCase().split(/[^a-z0-9.]+/).filter(Boolean);
    const found = new Set<string>();
    for (let i = 0; i < words.length; i++) {
      for (let len = 3; len >= 1; len--) {
        const phrase = words.slice(i, i + len).join('');
        const slug = index.get(normalize(phrase));
        if (slug && normalize(phrase).length >= 3) { found.add(slug); break; }
      }
    }
    return [...found].map((s) => bySlug.get(s)!);
  }

  /** A name the user or assistant gave. "Shared Outlook inbox" or "Excel jobs spreadsheet" is something kept in that app. */
  function matchNamed(mention: string): CatalogLite | undefined {
    const kept = /\bexport/i.test(mention) ? null
      : (/\b(inbox|mailbox|e-?mails?)\b/i.test(mention) && mention.match(/\b(outlook|gmail)\b/i))
        || (/\b(spreadsheet|workbook|sheet|file)\b/i.test(mention) && mention.match(/\b(excel|google sheets)\b/i));
    return match(mention) ?? (kept ? match(kept[0]) : undefined);
  }

  return { match, matchNamed, findIn, bySlug };
}

/** Runs of anything that is not a letter or digit in any script. Keys must tell Japanese, Arabic or Cyrillic names apart. */
export const NOT_WORD = /[^\p{L}\p{M}\p{N}]+/gu;

/** Slug for a tool not in the catalog, e.g. "Acme Field Notes (old)" -> "custom:acme_field_notes". A note in brackets is not part of the name. */
export const customSlug = (name: string) => `custom:${(name.replace(/\(.*?\)/g, ' ').trim() || name).toLowerCase().replace(NOT_WORD, '_').replace(/^_|_$/g, '').slice(0, 60)}`;
