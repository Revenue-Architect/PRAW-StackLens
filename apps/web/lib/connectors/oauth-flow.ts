// /api/oauth/connectors/[provider]/start and /callback.
// - OAuth providers: authorization code (+ PKCE where the vendor supports it), bound to the signed connect link.
// - Providers that need a site first (Zendesk subdomain) or use API tokens (Make, n8n) show one short form,
//   so tokens are typed on StackLens, never in chat.
// The link only works for the StackLens user it was minted for. Tokens are encrypted before storage.
import { createHash } from 'node:crypto';
import { decryptSecret, encryptSecret, randomToken } from '../db/crypto';
import { env } from '../env';
import { errorPage, esc, page } from '../auth/html';
import { readCookie, SESSION_COOKIE, sessionUser } from '../auth/session';
import { canAdminister, findMembership } from '../audit/members';
import { saveGrant, type TokenSet } from './grants';
import { ProviderError, providerFetch } from './http';
import { verifyConnect, type ConnectClaims } from './link';
import { ConnectSetupError, oauthExtras, verifyApiKey } from './extras';
import { assertPublicHttpsUrl, UnsafeUrlError } from './public-url';
import { callbackUrl, isConfigured, isProvider, providerConfig, scopesFor, tokenRequest, type ProviderConfig, type ProviderId } from './registry';
import { MAKE_ZONES } from '../scanners/automations';
import { resumeAfterConnect } from '../scanners/scan-service';

const COOKIE = 'sl_conn';
const AAD = 'connector-oauth-state';
const secure = () => env().PUBLIC_BASE_URL.startsWith('https://');

type Gate = { claims: ConnectClaims; cfg: ProviderConfig; p: ProviderId } | Response;

async function canConnect(claims: ConnectClaims) {
  const member = await findMembership(claims.sub);
  return member?.memberId === claims.mem && member.workspaceId === claims.ws
    && (claims.lvl !== 'admin' || canAdminister(member.role));
}

async function gate(req: Request, providerParam: string, link: string | null): Promise<Gate> {
  if (!isProvider(providerParam)) return errorPage('Unknown connector.', 404);
  const p = providerParam;
  const claims = verifyConnect(link);
  if (!claims || claims.p !== p) return errorPage('This connect link expired. Ask StackLens in ChatGPT for a new one.', 400);
  if (!isConfigured(p)) return errorPage(`${providerConfig(p).name} is not set up on this StackLens server yet.`, 503);
  const user = await sessionUser(readCookie(req, SESSION_COOKIE));
  if (user?.sub !== claims.sub) {
    const back = `/api/oauth/connectors/${p}/start?link=${encodeURIComponent(link!)}`;
    return new Response(null, { status: 302, headers: { location: `/signin?return_to=${encodeURIComponent(back)}`, 'cache-control': 'no-store' } });
  }
  if (!await canConnect(claims)) return errorPage('You no longer have access to connect this source.', 403);
  return { claims, cfg: providerConfig(p), p };
}

function inputForm(cfg: ProviderConfig, link: string, error?: string, values: Record<string, string> = {}) {
  const f = (name: string, label: string, attrs: string) => `<label for="${name}">${label}</label><input id="${name}" name="${name}" ${attrs} value="${esc(values[name] ?? '')}" required>`;
  const fields = (cfg.inputs ?? []).map((i) => {
    if (i === 'subdomain') return f('subdomain', 'Your Zendesk address', 'placeholder="yourcompany.zendesk.com" autocomplete="off" autofocus');
    if (i === 'base_url') return f('base_url', 'Your n8n address', 'type="url" placeholder="https://n8n.yourcompany.com" autocomplete="off" autofocus');
    if (i === 'api_key') return f('api_key', `${esc(cfg.name)} API ${cfg.id === 'make' ? 'token' : 'key'}`, 'type="password" autocomplete="off"');
    return `<label for="zone">Make region</label><select id="zone" name="zone" style="width:100%;padding:12px;border-radius:10px;background:transparent;color:inherit;font:inherit">${MAKE_ZONES.map((z) => `<option${values.zone === z ? ' selected' : ''}>${z}</option>`).join('')}</select>`;
  }).join('');
  return page(`Connect ${cfg.name}`, `<h1>Connect ${esc(cfg.name)}</h1>${error ? `<p class="err">${esc(error)}</p>` : ''}
<form method="post" action="/api/oauth/connectors/${cfg.id}/start?link=${encodeURIComponent(link)}">${fields}
<div class="row"><button class="primary">${cfg.auth === 'api_key' ? 'Connect read-only' : 'Continue'}</button></div></form>`, error ? 400 : 200);
}

export async function handleConnectStart(req: Request, providerParam: string): Promise<Response> {
  const link = new URL(req.url).searchParams.get('link');
  const g = await gate(req, providerParam, link);
  if (g instanceof Response) return g;
  if (g.cfg.inputs?.length) return inputForm(g.cfg, link!);
  return redirectToProvider(g.cfg, g.claims, {});
}

/** POST from the connect form: Zendesk subdomain -> OAuth; Make/n8n token -> verified and stored. */
export async function handleConnectForm(req: Request, providerParam: string): Promise<Response> {
  const link = new URL(req.url).searchParams.get('link');
  const origin = req.headers.get('origin');
  if (origin && origin !== new URL(env().PUBLIC_BASE_URL).origin) return errorPage('This form must be sent from StackLens.', 403);
  const g = await gate(req, providerParam, link);
  if (g instanceof Response) return g;
  const form = await req.formData();
  const v = Object.fromEntries(['subdomain', 'zone', 'base_url', 'api_key'].map((k) => [k, String(form.get(k) ?? '').trim()]));
  const shown = { ...v, api_key: '' };
  try {
    if (g.p === 'zendesk') {
      const sub = v.subdomain.toLowerCase().replace(/^https?:\/\//, '').replace(/\.zendesk\.com.*$/, '').replace(/\/.*$/, '');
      if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(sub)) return inputForm(g.cfg, link!, 'Enter the part before .zendesk.com.', shown);
      return redirectToProvider(g.cfg, g.claims, { subdomain: sub });
    }
    if (g.cfg.auth !== 'api_key') return errorPage('Unknown connector.', 404);
    if (!v.api_key || v.api_key.length > 4096) return inputForm(g.cfg, link!, 'Paste the key.', shown);
    const extra: Record<string, string> = {};
    if (g.p === 'make') { if (!MAKE_ZONES.includes(v.zone)) return inputForm(g.cfg, link!, 'Pick your Make region.', shown); extra.zone = v.zone; }
    if (g.p === 'n8n') extra.base_url = await assertPublicHttpsUrl(v.base_url);
    try { await verifyApiKey(g.p, v.api_key, extra); } catch (e) {
      if (e instanceof ProviderError || e instanceof TypeError) return inputForm(g.cfg, link!, `${g.cfg.name} did not accept that key.`, shown);
      throw e;
    }
    await saveGrant({ workspaceId: g.claims.ws, memberId: g.claims.mem, provider: g.p, level: 'personal', tokens: { access_token: v.api_key, extra }, scopes: g.cfg.scopes });
    await resumeAfterConnect(g.claims.task, g.claims.mem);
    return connectedPage(g.cfg);
  } catch (e) {
    if (e instanceof UnsafeUrlError) return inputForm(g.cfg, link!, e.message, shown);
    throw e;
  }
}

function redirectToProvider(cfg: ProviderConfig, claims: ConnectClaims, inputs: Record<string, string>) {
  const state = randomToken(24);
  const verifier = randomToken(48);
  const q = new URLSearchParams({ response_type: 'code', client_id: cfg.credentials().clientId!, redirect_uri: callbackUrl(cfg.id), state, ...(cfg.extraAuthParams ?? {}) });
  if (cfg.scopeInUrl) q.set('scope', scopesFor(cfg, claims.lvl).join(' '));
  if (cfg.pkce) { q.set('code_challenge', createHash('sha256').update(verifier).digest('base64url')); q.set('code_challenge_method', 'S256'); }
  const sealed = encryptSecret(JSON.stringify({ state, verifier, claims, inputs }), AAD).toString('base64url');
  const headers = new Headers({ location: `${cfg.authorizeUrl(inputs)}?${q}`, 'cache-control': 'no-store' });
  headers.append('set-cookie', `${COOKIE}=${sealed}; Path=/api/oauth/connectors; HttpOnly; SameSite=Lax; Max-Age=900${secure() ? '; Secure' : ''}`);
  return new Response(null, { status: 302, headers });
}

export async function handleConnectCallback(req: Request, providerParam: string): Promise<Response> {
  if (!isProvider(providerParam)) return errorPage('Unknown connector.', 404);
  const p = providerParam;
  const url = new URL(req.url);
  const raw = readCookie(req, COOKIE);
  let saved: { state: string; verifier: string; claims: ConnectClaims; inputs: Record<string, string> };
  try { saved = JSON.parse(decryptSecret(Buffer.from(raw ?? '', 'base64url'), AAD)); } catch { return errorPage('This sign-in took too long. Open the connect link again.', 400); }
  if (url.searchParams.get('state') !== saved.state || saved.claims.p !== p) return errorPage('This sign-in did not match. Open the connect link again.', 400);
  const clear = `${COOKIE}=; Path=/api/oauth/connectors; Max-Age=0`;
  if (saved.claims.exp <= Date.now()) return withCookie(errorPage('This connect link expired. Open a new link.', 400), clear);
  const user = await sessionUser(readCookie(req, SESSION_COOKIE));
  if (user?.sub !== saved.claims.sub || !await canConnect(saved.claims)) {
    return withCookie(errorPage('Sign in as the workspace member who opened the connect link.', 403), clear);
  }
  const cfg = providerConfig(p);
  if (url.searchParams.get('error')) return withCookie(errorPage(`${cfg.name} was not connected.`, 400), clear);
  const code = url.searchParams.get('code');
  if (!code) return withCookie(errorPage('The provider did not return a code.', 400), clear);

  const res = await providerFetch(cfg.tokenUrl(saved.inputs ?? {}), tokenRequest(cfg, {
    grant_type: 'authorization_code', code, redirect_uri: callbackUrl(p), ...(cfg.pkce ? { code_verifier: saved.verifier } : {}) }));
  if (!res.ok) return withCookie(errorPage(`${cfg.name} refused the connection. Try again.`, 502), clear);
  const body = (await res.json()) as Record<string, any>;
  if (typeof body?.access_token !== 'string' || !body.access_token) {
    return withCookie(errorPage(`${cfg.name} did not return an access token.`, 502), clear);
  }
  let extra: Record<string, string>;
  try { extra = await oauthExtras(p, body, url.searchParams, saved.inputs ?? {}); } catch (e) {
    if (e instanceof ConnectSetupError) return withCookie(errorPage(e.message, 502), clear);
    if (e instanceof ProviderError) return withCookie(errorPage(`${cfg.name} could not confirm the connected account (HTTP ${e.status}).`, 502), clear);
    throw e;
  }
  const tokens: TokenSet = { access_token: body.access_token, refresh_token: body.refresh_token, expires_in: body.expires_in, scope: body.scope, extra };
  const granted = typeof body.scope === 'string' && body.scope ? body.scope.split(/[ ,]+/).filter(Boolean) : scopesFor(cfg, saved.claims.lvl);
  await saveGrant({ workspaceId: saved.claims.ws, memberId: saved.claims.mem, provider: p, level: saved.claims.lvl, tokens, scopes: granted });
  await resumeAfterConnect(saved.claims.task, saved.claims.mem);
  return withCookie(connectedPage(cfg), clear);
}

function connectedPage(cfg: ProviderConfig) {
  const note = cfg.readOnlyEnforcedBy === 'app_allowlist'
    ? `<p>${esc(cfg.name)} has no read-only permission, so StackLens itself only ever makes read calls.</p>` : '';
  return page('Connected', `<h1>${esc(cfg.name)} connected</h1>${note}<p>Go back to ChatGPT; the scan continues there.</p>
<div class="row"><a class="primary" style="flex:1;text-align:center;padding:12px 16px;border-radius:10px;font-weight:600;text-decoration:none" href="https://chatgpt.com/">Back to ChatGPT</a></div>`);
}

function withCookie(r: Response, cookie: string) { r.headers.append('set-cookie', cookie); return r; }
