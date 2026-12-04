// Org-wide app inventory (scan_level "admin", owner/admin only): every third-party app any user granted,
// with seat counts, departments and last-used dates. Google Admin SDK and Microsoft Entra (Graph).
import { ReadOnlyClient } from '../connectors/allowlist';
import { mapLimit, ProviderError } from '../connectors/http';
import { emptyBusiness, type AppGrantInput, type BusinessSignals, type ScanCtx } from './business-types';

const DAY = 86400000;
const MAX_USERS = 2000;
const INLINE_USERS = 300;

type Acc = Map<string, { name: string; users: Set<string>; depts: Set<string>; last: number }>;
const add = (acc: Acc, key: string, name: string, email: string, dept?: string | null) => {
  const a = acc.get(key) ?? { name, users: new Set(), depts: new Set(), last: 0 };
  a.users.add(email.toLowerCase());
  if (dept) a.depts.add(dept);
  acc.set(key, a);
};
const toApps = (acc: Acc, source: string): AppGrantInput[] => [...acc.entries()].map(([key, a]) => ({
  name: a.name, key, userEmails: [...a.users].sort(), departments: [...a.depts].sort(), lastUsed: a.last ? new Date(a.last) : null, source,
}));

// ---------- Google Workspace ----------
export function googleAdminClient(token: string) {
  return new ReadOnlyClient('google_admin', 'https://admin.googleapis.com', { authorization: `Bearer ${token}` }, [
    { method: 'GET', path: /^\/admin\/directory\/v1\/users$/ },
    { method: 'GET', path: /^\/admin\/directory\/v1\/users\/[^/]+\/tokens$/ },
    { method: 'GET', path: /^\/admin\/reports\/v1\/activity\/users\/all\/applications\/token$/ },
  ]);
}

export async function scanGoogleAdmin(c: ScanCtx, client = googleAdminClient(c.accessToken)): Promise<BusinessSignals> {
  const out = emptyBusiness();
  type U = { id: string; primaryEmail: string; suspended?: boolean; organizations?: { department?: string; primary?: boolean }[] };
  const users: U[] = [];
  let pageToken: string | undefined;
  while (users.length < MAX_USERS) {
    const r = await client.get<{ users?: U[]; nextPageToken?: string }>('/admin/directory/v1/users', { customer: 'my_customer', maxResults: 500, projection: 'full', pageToken });
    users.push(...(r.users ?? []).filter((u) => !u.suspended));
    pageToken = r.nextPageToken;
    if (!pageToken) break;
  }
  const acc: Acc = new Map();
  // Inline scans must answer inside a tool call; background (task) scans read every user.
  if (c.deadline && users.length > INLINE_USERS) { out.warnings.push(`Google: read app grants for ${INLINE_USERS} of ${users.length} users; run the scan as a background task for all of them.`); users.length = INLINE_USERS; }
  type Tok = { clientId: string; displayText?: string; nativeApp?: boolean; anonymous?: boolean };
  const toks = await mapLimit(users, 5, (u) => client.get<{ items?: Tok[] }>(`/admin/directory/v1/users/${encodeURIComponent(u.id)}/tokens`).catch((e) => {
    if (e instanceof ProviderError && e.status === 404) return { items: [] as Tok[] };
    throw e;
  }));
  users.forEach((u, i) => {
    const dept = u.organizations?.find((o) => o.primary)?.department ?? u.organizations?.[0]?.department;
    for (const t of toks[i].items ?? []) if (!t.anonymous && t.displayText) add(acc, t.clientId, t.displayText, u.primaryEmail, dept);
  });
  try {
    let pt: string | undefined;
    for (let p = 0; p < 10; p++) {
      const r = await client.get<{ items?: { id: { time: string }; events?: { parameters?: { name: string; value?: string }[] }[] }[]; nextPageToken?: string }>(
        '/admin/reports/v1/activity/users/all/applications/token', { startTime: new Date(c.now.getTime() - 90 * DAY).toISOString(), maxResults: 1000, pageToken: pt });
      for (const it of r.items ?? []) for (const ev of it.events ?? []) {
        const cid = ev.parameters?.find((x) => x.name === 'client_id')?.value;
        const a = cid ? acc.get(cid) : undefined;
        if (a) a.last = Math.max(a.last, Date.parse(it.id.time));
      }
      pt = r.nextPageToken;
      if (!pt) break;
    }
  } catch (e) {
    if (!(e instanceof ProviderError)) throw e;
    out.warnings.push('Google: token activity report unavailable, so last-used dates are missing.');
  }
  out.apps = toApps(acc, 'google_admin_tokens');
  if (users.length >= MAX_USERS) out.warnings.push(`Google: inventoried the first ${MAX_USERS} users.`);
  return out;
}

// ---------- Microsoft Entra ----------
const MS_FIRST_PARTY = 'f8cdef31-a31e-4b4a-93e4-5f571e91255a';
export function entraClient(token: string) {
  return new ReadOnlyClient('microsoft_admin', 'https://graph.microsoft.com/v1.0', { authorization: `Bearer ${token}` }, [
    { method: 'GET', path: /^\/users$/ },
    { method: 'GET', path: /^\/oauth2PermissionGrants$/ },
    { method: 'GET', path: /^\/servicePrincipals$/ },
    { method: 'GET', path: /^\/servicePrincipals\/[0-9a-f-]{36}\/appRoleAssignedTo$/ },
    { method: 'GET', path: /^\/auditLogs\/signIns$/ },
  ]);
}

async function pages<T>(client: ReadOnlyClient, path: string, query: Record<string, string | number>, max = 5000): Promise<T[]> {
  const rows: T[] = [];
  let r = await client.get<{ value: T[]; '@odata.nextLink'?: string }>(path, query);
  rows.push(...(r.value ?? []));
  while (r['@odata.nextLink'] && rows.length < max) {
    const next = new URL(r['@odata.nextLink']);
    r = await client.get(next.pathname.replace(/^\/v1\.0/, ''), Object.fromEntries(next.searchParams));
    rows.push(...(r.value ?? []));
  }
  return rows;
}

export async function scanEntra(c: ScanCtx, client = entraClient(c.accessToken)): Promise<BusinessSignals> {
  const out = emptyBusiness();
  type U = { id: string; mail?: string | null; userPrincipalName: string; department?: string | null; accountEnabled?: boolean };
  const users = await pages<U>(client, '/users', { $select: 'id,mail,userPrincipalName,department,accountEnabled', $top: 999 }, MAX_USERS);
  const byId = new Map(users.filter((u) => u.accountEnabled !== false).map((u) => [u.id, u]));
  type SP = { id: string; appId: string; displayName: string; appOwnerOrganizationId?: string | null; tags?: string[] };
  const sps = await pages<SP>(client, '/servicePrincipals', { $select: 'id,appId,displayName,appOwnerOrganizationId,tags', $top: 999 }, 10000);
  const third = new Map(sps.filter((s) => s.appOwnerOrganizationId !== MS_FIRST_PARTY).map((s) => [s.id, s]));
  const acc: Acc = new Map();
  const grants = await pages<{ clientId: string; consentType: string; principalId?: string | null }>(client, '/oauth2PermissionGrants', { $top: 999 }, 20000);
  for (const g of grants) {
    const sp = third.get(g.clientId);
    if (!sp) continue;
    const who = g.consentType === 'AllPrincipals' ? [...byId.values()] : g.principalId && byId.get(g.principalId) ? [byId.get(g.principalId)!] : [];
    for (const u of who) add(acc, sp.appId, sp.displayName, u.mail ?? u.userPrincipalName, u.department);
  }
  // Enterprise (SSO) apps with explicit user assignments.
  const sso = [...third.values()].filter((s) => s.tags?.includes('WindowsAzureActiveDirectoryIntegratedApp')).slice(0, 200);
  const assigned = await mapLimit(sso, 5, (s) => pages<{ principalId: string; principalType: string }>(client, `/servicePrincipals/${s.id}/appRoleAssignedTo`, { $top: 999 }, 5000));
  sso.forEach((s, i) => {
    for (const a of assigned[i]) { const u = a.principalType === 'User' ? byId.get(a.principalId) : undefined; if (u) add(acc, s.appId, s.displayName, u.mail ?? u.userPrincipalName, u.department); }
  });
  try {
    const signins = await pages<{ appId: string; createdDateTime: string }>(client, '/auditLogs/signIns',
      { $filter: `createdDateTime ge ${new Date(c.now.getTime() - 30 * DAY).toISOString()}`, $select: 'appId,createdDateTime', $top: 999 }, 20000);
    for (const s of signins) { const a = acc.get(s.appId); if (a) a.last = Math.max(a.last, Date.parse(s.createdDateTime)); }
  } catch (e) {
    if (!(e instanceof ProviderError)) throw e;
    out.warnings.push('Microsoft 365: sign-in logs need Entra ID P1, so last-used dates are missing.');
  }
  out.apps = toApps(acc, 'entra_grants');
  return out;
}
