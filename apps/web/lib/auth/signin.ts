// Who is the person approving access? Dev mode: a local email form. OIDC mode: an upstream OpenID provider.
import * as oauth from 'oauth4webapi';
import { env } from '../env';

import { createSession, sessionCookieHeader, upsertUser, readCookie } from './session';
import { page, errorPage, esc } from './html';

const OIDC_COOKIE = 'sl_oidc';

/** Only same-origin authorize and invite URLs may be returned to after sign-in. */
export function safeReturnTo(v: string | null): string {
  return v && (v.startsWith('/api/oauth/authorize?') || v.startsWith('/join?') || /^\/api\/oauth\/connectors\/[a-z0-9_]+\/start\?/.test(v)) && !v.includes('//') ? v : '/';
}

const secure = () => env().PUBLIC_BASE_URL.startsWith('https://');

async function finishSignIn(userSub: string, returnTo: string, extraCookies: string[] = []) {
  const s = await createSession(userSub);
  const headers = new Headers({ location: returnTo, 'cache-control': 'no-store' });
  headers.append('set-cookie', sessionCookieHeader(s.value, s.maxAge, secure()));
  for (const c of extraCookies) headers.append('set-cookie', c);
  return new Response(null, { status: 303, headers });
}

export async function handleSignInPage(req: Request): Promise<Response> {
  const returnTo = safeReturnTo(new URL(req.url).searchParams.get('return_to'));
  if (env().AUTH_MODE === 'oidc') {
    return new Response(null, { status: 302, headers: { location: `/api/auth/oidc/start?return_to=${encodeURIComponent(returnTo)}` } });
  }
  return page('Sign in', `
<h1>Sign in to StackLens</h1>
<p>Use your work email. Teammates who join your business workspace sign in the same way.</p>
<form method="post" action="/api/auth/dev-signin">
<input type="hidden" name="return_to" value="${esc(returnTo)}">
<label for="email">Work email</label><input id="email" name="email" type="email" autocomplete="email" required autofocus>
<label for="name">Your name</label><input id="name" name="name" autocomplete="name">
<div class="row"><button class="primary">Continue</button></div>
</form>`);
}

export async function handleDevSignIn(req: Request): Promise<Response> {
  if (env().AUTH_MODE !== 'dev') return errorPage('Not available', 404);
  const f = await req.formData();
  const email = String(f.get('email') ?? '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return errorPage('Enter a valid email address.');
  const user = await upsertUser('dev', email, email, String(f.get('name') ?? '').trim() || null);
  return finishSignIn(user.sub, safeReturnTo(String(f.get('return_to') ?? '')));
}

// ---- OIDC (authorization code + PKCE against the upstream IdP) ----------------------------
type OidcDeps = { customFetch?: typeof fetch };
let deps: OidcDeps = {};
/** Test hook. */
export function setOidcDeps(d: OidcDeps) { deps = d; }

async function oidcConfig() {
  const e = env();
  const issuerUrl = new URL(e.OIDC_ISSUER!);
  const opts = deps.customFetch ? { [oauth.customFetch]: deps.customFetch } : {};
  const as = await oauth.processDiscoveryResponse(issuerUrl, await oauth.discoveryRequest(issuerUrl, { algorithm: 'oidc', ...opts }));
  const client: oauth.Client = { client_id: e.OIDC_CLIENT_ID! };
  const auth = e.OIDC_CLIENT_SECRET ? oauth.ClientSecretPost(e.OIDC_CLIENT_SECRET) : oauth.None();
  return { as, client, auth, opts, redirectUri: `${e.PUBLIC_BASE_URL}/api/auth/oidc/callback` };
}

export async function handleOidcStart(req: Request): Promise<Response> {
  const { as, client, redirectUri } = await oidcConfig();
  const verifier = oauth.generateRandomCodeVerifier();
  const state = oauth.generateRandomState();
  const nonce = oauth.generateRandomNonce();
  const u = new URL(as.authorization_endpoint!);
  u.searchParams.set('client_id', client.client_id);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', 'openid email profile');
  u.searchParams.set('code_challenge', await oauth.calculatePKCECodeChallenge(verifier));
  u.searchParams.set('code_challenge_method', 'S256');
  u.searchParams.set('state', state);
  u.searchParams.set('nonce', nonce);
  const returnTo = safeReturnTo(new URL(req.url).searchParams.get('return_to'));
  const cookie = Buffer.from(JSON.stringify({ verifier, state, nonce, returnTo })).toString('base64url');
  return new Response(null, { status: 302, headers: {
    location: u.toString(),
    'set-cookie': `${OIDC_COOKIE}=${cookie}; Path=/api/auth/oidc; HttpOnly; SameSite=Lax; Max-Age=600${secure() ? '; Secure' : ''}`,
  } });
}

export async function handleOidcCallback(req: Request): Promise<Response> {
  const raw = readCookie(req, OIDC_COOKIE);
  if (!raw) return errorPage('Sign-in expired. Start again from the app.');
  const saved = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as { verifier: string; state: string; nonce: string; returnTo: string };
  const { as, client, auth, opts, redirectUri } = await oidcConfig();
  let params: URLSearchParams;
  try { params = oauth.validateAuthResponse(as, client, new URL(req.url), saved.state); } catch { return errorPage('Sign-in was not completed.'); }
  const res = await oauth.authorizationCodeGrantRequest(as, client, auth, params, redirectUri, saved.verifier, opts);
  const result = await oauth.processAuthorizationCodeResponse(as, client, res, { expectedNonce: saved.nonce, requireIdToken: true });
  const claims = oauth.getValidatedIdTokenClaims(result)!;
  const user = await upsertUser(String(claims.iss), String(claims.sub), (claims.email as string) ?? null, (claims.name as string) ?? null);
  return finishSignIn(user.sub, safeReturnTo(saved.returnTo), [`${OIDC_COOKIE}=; Path=/api/auth/oidc; Max-Age=0`]);
}

