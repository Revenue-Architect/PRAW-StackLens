// connector_grants: encrypted tokens per (workspace, provider, member, scan level), refreshed on demand.
// Provider extras (QuickBooks realm, Salesforce instance, Jira cloud id, DocuSign account, Zendesk subdomain,
// Make zone, n8n URL...) are encrypted together with the access token.
import { and, desc, eq } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { decryptSecret, encryptSecret } from '../db/crypto';
import { providerConfig, tokenRequest, type ProviderId } from './registry';
import { ProviderError, providerFetch } from './http';

export type TokenSet = { access_token: string; refresh_token?: string; expires_in?: number; scope?: string; extra?: Record<string, string> };
export type Grant = typeof schema.connectorGrants.$inferSelect;
export type Level = 'personal' | 'admin';

const aad = (workspaceId: string, provider: string, memberId: string, kind: 'access' | 'refresh') => `grant:${workspaceId}:${provider}:${memberId}:${kind}`;

export async function saveGrant(a: { workspaceId: string; memberId: string; provider: ProviderId; level: Level; tokens: TokenSet; scopes: string[] }) {
  const cfg = providerConfig(a.provider);
  const access = encryptSecret(JSON.stringify({ access_token: a.tokens.access_token, extra: a.tokens.extra ?? {} }), aad(a.workspaceId, a.provider, a.memberId, 'access'));
  const refresh = a.tokens.refresh_token ? encryptSecret(a.tokens.refresh_token, aad(a.workspaceId, a.provider, a.memberId, 'refresh')) : null;
  const values = {
    workspaceId: a.workspaceId, provider: a.provider, grantedByMemberId: a.memberId, scanLevel: a.level, authMethod: cfg.auth,
    scopes: a.scopes, readOnlyEnforcedBy: a.provider === 'google_workspace' && a.level === 'admin' ? 'app_allowlist' as const : cfg.readOnlyEnforcedBy,
    accessTokenEnc: access, refreshTokenEnc: refresh,
    expiresAt: a.tokens.expires_in ? new Date(Date.now() + a.tokens.expires_in * 1000) : null, updatedAt: new Date(),
  };
  await db().insert(schema.connectorGrants).values(values).onConflictDoUpdate({
    target: [schema.connectorGrants.workspaceId, schema.connectorGrants.provider, schema.connectorGrants.grantedByMemberId, schema.connectorGrants.scanLevel],
    set: values,
  });
}

export async function findGrant(workspaceId: string, memberId: string, provider: ProviderId, level: Level) {
  const [g] = await db().select().from(schema.connectorGrants).where(and(
    eq(schema.connectorGrants.workspaceId, workspaceId), eq(schema.connectorGrants.grantedByMemberId, memberId),
    eq(schema.connectorGrants.provider, provider), eq(schema.connectorGrants.scanLevel, level)));
  return g ?? null;
}

/**
 * The grant a scan uses: the caller's own; or, for business sources (CRM, helpdesk, approvals, automations, accounting),
 * the workspace's most recently connected one, so a teammate never has to reconnect what the owner already connected.
 */
export async function usableGrant(workspaceId: string, memberId: string, provider: ProviderId, level: Level) {
  const own = await findGrant(workspaceId, memberId, provider, level);
  if (own || providerConfig(provider).reach !== 'business') return own;
  const [g] = await db().select().from(schema.connectorGrants).where(and(
    eq(schema.connectorGrants.workspaceId, workspaceId), eq(schema.connectorGrants.provider, provider), eq(schema.connectorGrants.scanLevel, level)))
    .orderBy(desc(schema.connectorGrants.updatedAt)).limit(1);
  return g ?? null;
}

type Stored = { access_token: string; extra?: Record<string, string>; realm_id?: string };
const readStored = (g: Grant): Stored => JSON.parse(decryptSecret(g.accessTokenEnc, aad(g.workspaceId, g.provider, g.grantedByMemberId, 'access')));
const extraOf = (s: Stored) => ({ ...(s.realm_id ? { realm_id: s.realm_id } : {}), ...(s.extra ?? {}) });

/** A usable access token plus provider extras, refreshing it first when it is about to expire. */
export async function accessFor(g: Grant): Promise<{ accessToken: string; extra: Record<string, string> }> {
  const cur = readStored(g);
  const extra = extraOf(cur);
  if (!g.expiresAt || g.expiresAt.getTime() > Date.now() + 60_000) return { accessToken: cur.access_token, extra };
  if (!g.refreshTokenEnc) throw new ProviderError(g.provider, 401, `${g.provider} access expired; reconnect needed`);
  const cfg = providerConfig(g.provider as ProviderId);
  const refreshToken = decryptSecret(g.refreshTokenEnc, aad(g.workspaceId, g.provider, g.grantedByMemberId, 'refresh'));
  const res = await providerFetch(cfg.tokenUrl(extra), tokenRequest(cfg, { grant_type: 'refresh_token', refresh_token: refreshToken }));
  if (!res.ok) throw new ProviderError(g.provider, res.status, `${g.provider} token refresh failed; reconnect needed`);
  const t = (await res.json()) as TokenSet;
  await saveGrant({ workspaceId: g.workspaceId, memberId: g.grantedByMemberId, provider: g.provider as ProviderId, level: g.scanLevel,
    tokens: { ...t, extra, refresh_token: t.refresh_token ?? refreshToken }, scopes: g.scopes });
  return { accessToken: t.access_token, extra };
}
