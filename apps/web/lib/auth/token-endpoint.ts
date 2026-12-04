import { and, eq, isNull, gt } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { sha256Hex } from '../db/crypto';
import { resolveClient } from './clients';
import { OAuthHttpError, invalidGrant, invalidRequest } from './errors';
import { verifyPkceS256 } from './pkce';
import { issueAccessToken, issueRefreshToken, rotateRefreshToken } from './tokens';

async function readForm(req: Request): Promise<URLSearchParams> {
  const ct = req.headers.get('content-type') ?? '';
  if (!ct.includes('application/x-www-form-urlencoded')) throw invalidRequest('token requests must be application/x-www-form-urlencoded');
  return new URLSearchParams(await req.text());
}

const tokenResponse = (body: Record<string, unknown>) =>
  Response.json(body, { headers: { 'cache-control': 'no-store', pragma: 'no-cache' } });

export async function handleToken(req: Request): Promise<Response> {
  try {
    const f = await readForm(req);
    if (req.headers.get('authorization')) throw new OAuthHttpError(400, 'invalid_client', 'only public clients are supported');
    const client = await resolveClient(f.get('client_id'));
    const grant = f.get('grant_type');

    if (grant === 'authorization_code') {
      const code = f.get('code');
      if (!code) throw invalidRequest('code is required');
      const codes = schema.oauthAuthorizationCodes;
      const available = () => and(eq(codes.codeHash, sha256Hex(code)), isNull(codes.usedAt), gt(codes.expiresAt, new Date()));
      const [row] = await db().select().from(codes).where(available());
      if (!row) throw invalidGrant('authorization code is invalid, expired or already used');
      if (row.clientId !== client.clientId) throw invalidGrant('code was issued to another client');
      if (f.get('redirect_uri') !== row.redirectUri) throw invalidGrant('redirect_uri does not match');
      if (!verifyPkceS256(f.get('code_verifier'), row.codeChallenge)) throw invalidGrant('PKCE verification failed');
      const resource = f.get('resource') ?? row.resource;
      if (resource !== row.resource) throw new OAuthHttpError(400, 'invalid_target', 'resource does not match the authorization');
      const [used] = await db().update(codes).set({ usedAt: new Date() }).where(available()).returning({ codeHash: codes.codeHash });
      if (!used) throw invalidGrant('authorization code is invalid, expired or already used');
      const access = await issueAccessToken({ sub: row.userSub, client_id: client.clientId, scope: row.scope, resource });
      const refresh = await issueRefreshToken({ clientId: client.clientId, userSub: row.userSub, scope: row.scope, resource });
      return tokenResponse({ access_token: access.token, token_type: 'Bearer', expires_in: access.expiresIn, refresh_token: refresh, scope: row.scope });
    }

    if (grant === 'refresh_token') {
      const presented = f.get('refresh_token');
      if (!presented) throw invalidRequest('refresh_token is required');
      const r = await rotateRefreshToken(presented, client.clientId, f.get('resource'));
      const access = await issueAccessToken({ sub: r.userSub, client_id: client.clientId, scope: r.scope, resource: r.resource });
      return tokenResponse({ access_token: access.token, token_type: 'Bearer', expires_in: access.expiresIn, refresh_token: r.refreshToken, scope: r.scope });
    }

    throw new OAuthHttpError(400, 'unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
  } catch (e) {
    if (e instanceof OAuthHttpError) return e.toResponse();
    throw e;
  }
}
