// Browser sign-in session for the authorization endpoint (not used by MCP calls, which carry bearer tokens).
import { and, eq, gt } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { db, schema } from '../db/client';
import { randomToken, sha256Hex } from '../db/crypto';

export const SESSION_COOKIE = 'sl_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export async function upsertUser(upstreamIssuer: string, upstreamSubject: string, email?: string | null, displayName?: string | null) {
  const [existing] = await db().select().from(schema.users)
    .where(and(eq(schema.users.upstreamIssuer, upstreamIssuer), eq(schema.users.upstreamSubject, upstreamSubject)));
  if (existing) return existing;
  const [created] = await db().insert(schema.users).values({
    sub: `usr_${randomUUID()}`, upstreamIssuer, upstreamSubject, email: email ?? null, displayName: displayName ?? null,
  }).onConflictDoNothing().returning();
  if (created) return created;
  const [row] = await db().select().from(schema.users)
    .where(and(eq(schema.users.upstreamIssuer, upstreamIssuer), eq(schema.users.upstreamSubject, upstreamSubject)));
  return row;
}

export async function createSession(userSub: string) {
  const value = randomToken();
  await db().insert(schema.loginSessions).values({ sessionHash: sha256Hex(value), userSub, expiresAt: new Date(Date.now() + SESSION_TTL_MS) });
  return { value, maxAge: SESSION_TTL_MS / 1000 };
}

export async function sessionUser(cookieValue: string | undefined | null) {
  if (!cookieValue) return null;
  const [row] = await db().select({ sub: schema.users.sub, email: schema.users.email, displayName: schema.users.displayName })
    .from(schema.loginSessions).innerJoin(schema.users, eq(schema.users.sub, schema.loginSessions.userSub))
    .where(and(eq(schema.loginSessions.sessionHash, sha256Hex(cookieValue)), gt(schema.loginSessions.expiresAt, new Date())));
  return row ?? null;
}

export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.get('cookie');
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

export function sessionCookieHeader(value: string, maxAge: number, secure: boolean) {
  return `${SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

/** CSRF token for the consent form: HMAC-free, bound to the session by hashing. */
export const consentCsrf = (sessionValue: string, authorizeQuery: string) => sha256Hex(`${sessionValue}|consent|${authorizeQuery}`);
