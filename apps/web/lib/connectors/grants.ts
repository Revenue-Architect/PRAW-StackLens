// connector_grants: encrypted tokens per (workspace, provider, member, scan level), refreshed on demand.
import { and, eq } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { decryptSecret, encryptSecret } from '../db/crypto';
import { providerConfig, tokenRequest, type ProviderId } from './registry';
import { ProviderError, providerFetch } from './http';

export type TokenSet = { access_token: string; refresh_token?: string; expires_in?: number; realm_id?: string; scope?: string };
type Grant = typeof schema.connectorGrants.$inferSelect;

const aad = (workspaceId: string, provider: string, memberId: string, kind: 'access' | 'refresh') => `grant:${workspaceId}:${provider}:${memberId}:${kind}`;

export async function saveGrant(a: { workspaceId: string; memberId: string; provider: ProviderId; level: 'personal' | 'admin'; tokens: TokenSet; scopes: string[] }) {
  const cfg = providerConfig(a.provider);
  const access = encryptSecret(JSON.stringify({ access_token: a.tokens.access_token, realm_id: a.tokens.realm_id }), aad(a.workspaceId, a.provider, a.memberId, 'access'));
  const refresh = a.tokens.refresh_token ? encryptSecret(a.tokens.refresh_token, aad(a.workspaceId, a.provider, a.memberId, 'refresh')) : null;
  const values = {
    workspaceId: a.workspaceId, provider: a.provider, grantedByMemberId: a.memberId, scanLevel: a.level, authMethod: 'oauth' as const,
    scopes: a.scopes, readOnlyEnforcedBy: cfg.readOnlyEnforcedBy, accessTokenEnc: access, refreshTokenEnc: refresh,
    expiresAt: a.tokens.expires_in ? new Date(Date.now() + a.tokens.expires_in * 1000) : null, updatedAt: new Date(),
  };
  await db().insert(schema.connectorGrants).values(values).onConflictDoUpdate({
    target: [schema.connectorGrants.workspaceId, schema.connectorGrants.provider, schema.connectorGrants.grantedByMemberId, schema.connectorGrants.scanLevel],
    set: { ...values, refreshTokenEnc: refresh ?? undefined },
  });
}

export async function findGrant(workspaceId: string, memberId: string, provider: ProviderId, level: 'personal' | 'admin') {
  const [g] = await db().select().from(schema.connectorGrants).where(and(
    eq(schema.connectorGrants.workspaceId, workspaceId), eq(schema.connectorGrants.grantedByMemberId, memberId),
    eq(schema.connectorGrants.provider, provider), eq(schema.connectorGrants.scanLevel, level)));
  return g ?? null;
}

/** A usable access token (plus QuickBooks realm), refreshing it first when it is about to expire. */
export async function accessFor(g: Grant): Promise<{ accessToken: string; realmId?: string }> {
  const cur = JSON.parse(decryptSecret(g.accessTokenEnc, aad(g.workspaceId, g.provider, g.grantedByMemberId, 'access'))) as { access_token: string; realm_id?: string };
  if (!g.expiresAt || g.expiresAt.getTime() > Date.now() + 60_000) return { accessToken: cur.access_token, realmId: cur.realm_id };
  if (!g.refreshTokenEnc) throw new ProviderError(g.provider, 401, `${g.provider} access expired; reconnect needed`);
  const cfg = providerConfig(g.provider as ProviderId);
  const refreshToken = decryptSecret(g.refreshTokenEnc, aad(g.workspaceId, g.provider, g.grantedByMemberId, 'refresh'));
  const res = await providerFetch(cfg.tokenUrl, tokenRequest(cfg, { grant_type: 'refresh_token', refresh_token: refreshToken }));
  if (!res.ok) throw new ProviderError(g.provider, res.status, `${g.provider} token refresh failed; reconnect needed`);
  const t = (await res.json()) as TokenSet;
  await saveGrant({ workspaceId: g.workspaceId, memberId: g.grantedByMemberId, provider: g.provider as ProviderId, level: g.scanLevel,
    tokens: { ...t, realm_id: cur.realm_id, refresh_token: t.refresh_token ?? refreshToken }, scopes: g.scopes });
  return { accessToken: t.access_token, realmId: cur.realm_id };
}
