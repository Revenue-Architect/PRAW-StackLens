// HTTP edge for POST /mcp: Origin allowlist, bearer verification, then the stateless SDK handler.
import { createMcpHandler, type AuthInfo } from '@modelcontextprotocol/server';
import { env } from '../env';
import { protectedResourceMetadataUrl, SCOPES } from '../auth/metadata';
import { verifyAccessToken } from '../auth/tokens';
import { createStackLensServer } from './server';

const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/** Browsers always send Origin on cross-site POSTs; server-to-server callers (ChatGPT's backend, the Inspector proxy) may omit it. */
export function isOriginAllowed(origin: string | null): boolean {
  if (!origin) return true;
  const allowed = new Set(env().MCP_ALLOWED_ORIGINS.split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean));
  allowed.add(new URL(env().PUBLIC_BASE_URL).origin);
  if (allowed.has(origin)) return true;
  return process.env.NODE_ENV !== 'production' && LOCAL_ORIGIN.test(origin);
}

const g = globalThis as unknown as { __stacklensMcp?: ReturnType<typeof createMcpHandler> };
function handler() {
  if (!g.__stacklensMcp) g.__stacklensMcp = createMcpHandler(createStackLensServer, { onerror: (e) => console.error('[mcp]', e.message) });
  return g.__stacklensMcp;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

function challenge(error?: 'invalid_token' | 'insufficient_scope', description?: string) {
  const parts = [`resource_metadata="${protectedResourceMetadataUrl()}"`, `scope="${SCOPES.join(' ')}"`];
  if (error) parts.push(`error="${error}"`);
  if (description) parts.push(`error_description="${description}"`);
  return `Bearer ${parts.join(', ')}`;
}

export async function handleMcpPost(req: Request): Promise<Response> {
  if (!isOriginAllowed(req.headers.get('origin'))) return json(403, { error: 'forbidden_origin' });

  const auth = req.headers.get('authorization') ?? '';
  const m = /^Bearer\s+(.+)$/i.exec(auth);
  if (!m) return json(401, { error: 'unauthorized' }, { 'www-authenticate': challenge() });
  const claims = await verifyAccessToken(m[1].trim());
  if (!claims) return json(401, { error: 'invalid_token' }, { 'www-authenticate': challenge('invalid_token', 'The access token is invalid or expired') });
  const scopes = claims.scope.split(' ').filter(Boolean);
  if (!SCOPES.every((s) => scopes.includes(s))) return json(403, { error: 'insufficient_scope' }, { 'www-authenticate': challenge('insufficient_scope') });

  const authInfo: AuthInfo = { token: m[1].trim(), clientId: claims.client_id, scopes, expiresAt: claims.exp, extra: { sub: claims.sub } };
  return handler().fetch(req, { authInfo });
}

export const methodNotAllowed = () => new Response(null, { status: 405, headers: { allow: 'POST' } });
