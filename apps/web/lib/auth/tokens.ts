// Access tokens: short-lived ES256 JWTs bound to the MCP resource (RFC 8707 audience).
// Refresh tokens: opaque, hashed at rest, rotated on every use; reuse of a rotated token revokes the family.
import { SignJWT, jwtVerify, errors as joseErrors } from 'jose';
import { and, eq, isNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { db, schema } from '../db/client';
import { randomToken, sha256Hex } from '../db/crypto';
import { env, mcpResourceUrl } from '../env';
import { signingKeys } from './keys';
import { issuer } from './metadata';
import { invalidGrant, OAuthHttpError } from './errors';

export type AccessClaims = { sub: string; client_id: string; scope: string };

export async function issueAccessToken(c: AccessClaims & { resource: string }) {
  const { privateKey, kid } = await signingKeys();
  const ttl = env().ACCESS_TOKEN_TTL_SECONDS;
  const token = await new SignJWT({ client_id: c.client_id, scope: c.scope })
    .setProtectedHeader({ alg: 'ES256', kid, typ: 'at+jwt' })
    .setIssuer(issuer()).setSubject(c.sub).setAudience(c.resource)
    .setIssuedAt().setExpirationTime(`${ttl}s`).setJti(randomUUID())
    .sign(privateKey);
  return { token, expiresIn: ttl };
}

export type VerifiedAccess = AccessClaims & { exp: number };

export async function verifyAccessToken(token: string): Promise<VerifiedAccess | null> {
  const { publicKey } = await signingKeys();
  try {
    const { payload } = await jwtVerify(token, publicKey, {
      issuer: issuer(), audience: mcpResourceUrl(), algorithms: ['ES256'], typ: 'at+jwt',
    });
    if (typeof payload.sub !== 'string' || typeof payload.client_id !== 'string') return null;
    return { sub: payload.sub, client_id: payload.client_id, scope: String(payload.scope ?? ''), exp: payload.exp! };
  } catch (e) {
    if (e instanceof joseErrors.JOSEError) return null;
    throw e;
  }
}

export async function issueRefreshToken(c: { clientId: string; userSub: string; scope: string; resource: string }) {
  const token = randomToken();
  await db().insert(schema.oauthRefreshTokens).values({
    tokenHash: sha256Hex(token), clientId: c.clientId, userSub: c.userSub, scope: c.scope, resource: c.resource,
    expiresAt: new Date(Date.now() + env().REFRESH_TOKEN_TTL_SECONDS * 1000),
  });
  return token;
}

/** Rotates a refresh token. Presenting an already-rotated token revokes every live token for that user+client. */
export async function rotateRefreshToken(presented: string, clientId: string, resource: string | null) {
  const hash = sha256Hex(presented);
  // The reuse revocation must commit, so the transaction returns a marker and the error is thrown after commit.
  const out = await db().transaction(async (tx) => {
    const [row] = await tx.select().from(schema.oauthRefreshTokens).where(eq(schema.oauthRefreshTokens.tokenHash, hash)).for('update');
    if (!row || row.clientId !== clientId) throw invalidGrant('refresh token is invalid');
    if (resource !== null && resource !== row.resource) throw new OAuthHttpError(400, 'invalid_target', 'resource does not match the grant');
    if (row.revokedAt || row.replacedByHash) {
      await tx.update(schema.oauthRefreshTokens).set({ revokedAt: new Date() })
        .where(and(eq(schema.oauthRefreshTokens.userSub, row.userSub), eq(schema.oauthRefreshTokens.clientId, row.clientId), isNull(schema.oauthRefreshTokens.revokedAt)));
      return 'reused' as const;
    }
    if (row.expiresAt.getTime() < Date.now()) throw invalidGrant('refresh token expired');
    const next = randomToken();
    const nextHash = sha256Hex(next);
    await tx.insert(schema.oauthRefreshTokens).values({
      tokenHash: nextHash, clientId: row.clientId, userSub: row.userSub, scope: row.scope, resource: row.resource,
      expiresAt: new Date(Date.now() + env().REFRESH_TOKEN_TTL_SECONDS * 1000),
    });
    await tx.update(schema.oauthRefreshTokens).set({ replacedByHash: nextHash }).where(eq(schema.oauthRefreshTokens.tokenHash, hash));
    return { refreshToken: next, userSub: row.userSub, scope: row.scope, resource: row.resource };
  });
  if (out === 'reused') throw invalidGrant('refresh token was already used');
  return out;
}
