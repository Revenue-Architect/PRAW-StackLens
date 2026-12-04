// OAuth 2.1 authorization endpoint: PKCE S256 required, exact redirect_uri match, RFC 8707 resource, RFC 9207 iss.
import { db, schema } from '../db/client';
import { randomToken, sha256Hex, safeEqual } from '../db/crypto';
import { mcpResourceUrl } from '../env';
import { resolveClient, type ResolvedClient } from './clients';
import { OAuthHttpError } from './errors';
import { isValidChallenge } from './pkce';
import { issuer, SCOPES } from './metadata';
import { readCookie, SESSION_COOKIE, sessionUser, consentCsrf } from './session';
import { page, errorPage, esc } from './html';

const CODE_TTL_MS = 60 * 1000;

type Params = { clientId: string; redirectUri: string; state: string | null; challenge: string; scope: string; resource: string };

/** Validates client + redirect first: until those pass, errors must not redirect (open-redirect protection). */
async function validate(q: URLSearchParams): Promise<{ client: ResolvedClient; params: Params } | Response> {
  let client: ResolvedClient;
  try { client = await resolveClient(q.get('client_id')); } catch (e) {
    return errorPage(e instanceof OAuthHttpError ? e.message : 'Unknown client');
  }
  const redirectUri = q.get('redirect_uri') ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : '');
  if (!redirectUri || !client.redirectUris.includes(redirectUri)) return errorPage('This app sent a redirect address it did not register.');
  const state = q.get('state');
  const fail = (error: string, description: string) => redirectWith(redirectUri, { error, error_description: description, state });
  if (q.get('response_type') !== 'code') return fail('unsupported_response_type', 'response_type must be code');
  const challenge = q.get('code_challenge');
  if (q.get('code_challenge_method') !== 'S256' || !isValidChallenge(challenge)) return fail('invalid_request', 'PKCE S256 code_challenge is required');
  const resource = q.get('resource') ?? mcpResourceUrl();
  if (resource !== mcpResourceUrl()) return fail('invalid_target', 'unknown resource');
  const requested = (q.get('scope') ?? SCOPES.join(' ')).split(' ').filter(Boolean);
  const scope = requested.filter((s) => (SCOPES as readonly string[]).includes(s));
  if (requested.length && !scope.length) return fail('invalid_scope', 'no supported scope requested');
  return { client, params: { clientId: client.clientId, redirectUri, state, challenge, scope: (scope.length ? scope : [...SCOPES]).join(' '), resource } };
}

function redirectWith(redirectUri: string, values: Record<string, string | null>) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries({ ...values, iss: issuer() })) if (v != null) u.searchParams.set(k, v);
  return new Response(null, { status: 302, headers: { location: u.toString(), 'cache-control': 'no-store' } });
}

export async function handleAuthorizeGet(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const v = await validate(url.searchParams);
  if (v instanceof Response) return v;
  const sessionValue = readCookie(req, SESSION_COOKIE);
  const user = await sessionUser(sessionValue);
  if (!user || !sessionValue) {
    const returnTo = `/api/oauth/authorize?${url.searchParams.toString()}`;
    return new Response(null, { status: 302, headers: { location: `/signin?return_to=${encodeURIComponent(returnTo)}`, 'cache-control': 'no-store' } });
  }
  const q = url.searchParams.toString();
  const app = v.client.clientName ?? new URL(v.params.redirectUri).host;
  return page('Allow access', `
<h1>Connect ${esc(app)} to StackLens</h1>
<p>${esc(app)} will be able to run your StackLens audit as <strong>${esc(user.email ?? user.displayName ?? 'you')}</strong>: read and update your workspace's discovered tools, workflows and interview answers.</p>
<form method="post" action="/api/oauth/authorize">
<input type="hidden" name="q" value="${esc(q)}"><input type="hidden" name="csrf" value="${consentCsrf(sessionValue, q)}">
<div class="row"><button class="secondary" name="decision" value="deny">Cancel</button><button class="primary" name="decision" value="allow" autofocus>Allow</button></div>
</form>`);
}

export async function handleAuthorizePost(req: Request): Promise<Response> {
  const form = await req.formData();
  const q = String(form.get('q') ?? '');
  const sessionValue = readCookie(req, SESSION_COOKIE);
  const user = await sessionUser(sessionValue);
  if (!user || !sessionValue) return errorPage('Your sign-in expired. Start again from the app.', 401);
  if (!safeEqual(String(form.get('csrf') ?? ''), consentCsrf(sessionValue, q))) return errorPage('This form expired. Start again from the app.', 403);
  const v = await validate(new URLSearchParams(q));
  if (v instanceof Response) return v;
  const { params } = v;
  if (form.get('decision') !== 'allow') return redirectWith(params.redirectUri, { error: 'access_denied', state: params.state });
  const code = randomToken();
  await db().insert(schema.oauthAuthorizationCodes).values({
    codeHash: sha256Hex(code), clientId: params.clientId, userSub: user.sub, redirectUri: params.redirectUri,
    codeChallenge: params.challenge, scope: params.scope, resource: params.resource, expiresAt: new Date(Date.now() + CODE_TTL_MS),
  });
  return redirectWith(params.redirectUri, { code, state: params.state });
}
