// Signed connect links: opened outside chat, bound to the member (owner_sub) and, when present, the waiting task.
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { env } from '../env';
import type { ProviderId } from './registry';

export type ConnectClaims = { sub: string; ws: string; mem: string; run: string; p: ProviderId; lvl: 'personal' | 'admin'; task?: string; exp: number };
export const CONNECT_LINK_TTL_MS = 30 * 60 * 1000;

const key = () => Buffer.from(hkdfSync('sha256', Buffer.from(env().TOKEN_ENCRYPTION_KEY, 'base64'), Buffer.alloc(0), 'stacklens-connect-link', 32));

export function signConnect(c: Omit<ConnectClaims, 'exp'>, ttlMs = CONNECT_LINK_TTL_MS): string {
  const body = Buffer.from(JSON.stringify({ ...c, exp: Date.now() + ttlMs })).toString('base64url');
  return `${body}.${createHmac('sha256', key()).update(body).digest('base64url')}`;
}

export function verifyConnect(token: string | null): ConnectClaims | null {
  if (!token) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const want = createHmac('sha256', key()).update(body).digest();
  const got = Buffer.from(sig, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  const c = JSON.parse(Buffer.from(body, 'base64url').toString()) as ConnectClaims;
  return c.exp > Date.now() ? c : null;
}

export const connectUrl = (token: string, p: ProviderId) => `${env().PUBLIC_BASE_URL}/api/oauth/connectors/${p}/start?link=${encodeURIComponent(token)}`;

/** Same HMAC, separate label: integrity for opaque MRTR requestState. */
export function signState(payload: object): string {
  const k = Buffer.from(hkdfSync('sha256', Buffer.from(env().TOKEN_ENCRYPTION_KEY, 'base64'), Buffer.alloc(0), 'stacklens-request-state', 32));
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${createHmac('sha256', k).update(body).digest('base64url')}`;
}
export function verifyState<T>(s: string | undefined): T | null {
  if (!s) return null;
  const k = Buffer.from(hkdfSync('sha256', Buffer.from(env().TOKEN_ENCRYPTION_KEY, 'base64'), Buffer.alloc(0), 'stacklens-request-state', 32));
  const [body, sig] = s.split('.');
  if (!body || !sig) return null;
  const want = createHmac('sha256', k).update(body).digest();
  const got = Buffer.from(sig, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  return JSON.parse(Buffer.from(body, 'base64url').toString()) as T;
}
