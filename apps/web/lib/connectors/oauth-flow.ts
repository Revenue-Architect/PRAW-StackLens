// /api/oauth/connectors/[provider]/start and /callback: authorization code + PKCE against the provider,
// bound to the signed connect link (member + audit + waiting task). Tokens are encrypted before storage.
import { createHash } from 'node:crypto';
import { decryptSecret, encryptSecret, randomToken } from '../db/crypto';
import { env } from '../env';
import { errorPage, esc, page } from '../auth/html';
import { readCookie, SESSION_COOKIE, sessionUser } from '../auth/session';
import { saveGrant, type TokenSet } from './grants';
import { providerFetch } from './http';
import { verifyConnect, type ConnectClaims } from './link';
import { callbackUrl, isConfigured, providerConfig, SCANNABLE_NOW, tokenRequest, type ProviderId } from './registry';
import { resumeAfterConnect } from '../scanners/scan-service';

const COOKIE = 'sl_conn';
const AAD = 'connector-oauth-state';
const secure = () => env().PUBLIC_BASE_URL.startsWith('https://');

const asProvider = (p: string): ProviderId | null => ((SCANNABLE_NOW as string[]).includes(p) ? (p as ProviderId) : null);

export async function handleConnectStart(req: Request, providerParam: string): Promise<Response> {
  const p = asProvider(providerParam);
  if (!p) return errorPage('Unknown connector.', 404);
  const claims = verifyConnect(new URL(req.url).searchParams.get('link'));
  if (!claims || claims.p !== p) return errorPage('This connect link expired. Ask StackLens in ChatGPT for a new one.', 400);
  if (!isConfigured(p)) return errorPage(`${providerConfig(p).name} is not set up on this StackLens server yet.`, 503);
  // The link only works for the StackLens user it was minted for, so a forwarded link cannot attach someone else's account.
  const user = await sessionUser(readCookie(req, SESSION_COOKIE));
  if (user?.sub !== claims.sub) {
    const here = new URL(req.url);
    return new Response(null, { status: 302, headers: { location: `/signin?return_to=${encodeURIComponent(here.pathname + here.search)}`, 'cache-control': 'no-store' } });
  }
  const cfg = providerConfig(p);
  const state = randomToken(24);
  const verifier = randomToken(48);
  const q = new URLSearchParams({
    response_type: 'code', client_id: cfg.credentials().clientId!, redirect_uri: callbackUrl(p), scope: cfg.scopes.join(' '), state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', ...(cfg.extraAuthParams ?? {}),
  });
  const sealed = encryptSecret(JSON.stringify({ state, verifier, claims }), AAD).toString('base64url');
  const headers = new Headers({ location: `${cfg.authorizeUrl}?${q}`, 'cache-control': 'no-store' });
  headers.append('set-cookie', `${COOKIE}=${sealed}; Path=/api/oauth/connectors; HttpOnly; SameSite=Lax; Max-Age=900${secure() ? '; Secure' : ''}`);
  return new Response(null, { status: 302, headers });
}

export async function handleConnectCallback(req: Request, providerParam: string): Promise<Response> {
  const p = asProvider(providerParam);
  if (!p) return errorPage('Unknown connector.', 404);
  const url = new URL(req.url);
  const raw = readCookie(req, COOKIE);
  let saved: { state: string; verifier: string; claims: ConnectClaims };
  try { saved = JSON.parse(decryptSecret(Buffer.from(raw ?? '', 'base64url'), AAD)); } catch { return errorPage('This sign-in took too long. Open the connect link again.', 400); }
  if (url.searchParams.get('state') !== saved.state || saved.claims.p !== p) return errorPage('This sign-in did not match. Open the connect link again.', 400);
  const clear = `${COOKIE}=; Path=/api/oauth/connectors; Max-Age=0`;
  if (url.searchParams.get('error')) return withCookie(errorPage(`${providerConfig(p).name} was not connected.`, 400), clear);
  const code = url.searchParams.get('code');
  if (!code) return withCookie(errorPage('The provider did not return a code.', 400), clear);

  const cfg = providerConfig(p);
  const res = await providerFetch(cfg.tokenUrl, tokenRequest(cfg, { grant_type: 'authorization_code', code, redirect_uri: callbackUrl(p), code_verifier: saved.verifier }));
  if (!res.ok) return withCookie(errorPage(`${cfg.name} refused the connection. Try again.`, 502), clear);
  const tokens = (await res.json()) as TokenSet;
  if (p === 'quickbooks') tokens.realm_id = url.searchParams.get('realmId') ?? undefined;
  const granted = tokens.scope ? tokens.scope.split(/[ ,]+/).filter(Boolean) : cfg.scopes;
  await saveGrant({ workspaceId: saved.claims.ws, memberId: saved.claims.mem, provider: p, level: saved.claims.lvl, tokens, scopes: granted });
  await resumeAfterConnect(saved.claims.task, saved.claims.mem);

  const note = cfg.readOnlyEnforcedBy === 'app_allowlist'
    ? `<p>${esc(cfg.name)} has no read-only permission, so StackLens only ever reads vendors, purchases and bills.</p>` : '';
  return withCookie(page('Connected', `<h1>${esc(cfg.name)} connected</h1>${note}<p>Go back to ChatGPT; the scan continues there.</p>
<div class="row"><a class="primary" style="flex:1;text-align:center;padding:12px 16px;border-radius:10px;font-weight:600;text-decoration:none" href="https://chatgpt.com/">Back to ChatGPT</a></div>`), clear);
}

function withCookie(r: Response, cookie: string) { r.headers.append('set-cookie', cookie); return r; }
