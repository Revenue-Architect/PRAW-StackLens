import { createHash, randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { handleAuthorizeGet, handleAuthorizePost } from '../../lib/auth/authorize';
import { setCimdFetcher } from '../../lib/auth/clients';
import { authorizationServerMetadata, protectedResourceMetadata } from '../../lib/auth/metadata';
import { handleDevSignIn } from '../../lib/auth/signin';
import { handleToken } from '../../lib/auth/token-endpoint';
import { verifyAccessToken } from '../../lib/auth/tokens';
import { POST as register } from '../../app/api/oauth/register/route';
import { BASE } from '../helpers';

const REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';
const RESOURCE = `${BASE}/mcp`;
const pkce = () => { const v = randomBytes(32).toString('base64url'); return { v, c: createHash('sha256').update(v).digest('base64url') }; };

async function signIn(email: string, returnTo: string) {
  const f = new FormData(); f.set('email', email); f.set('return_to', returnTo);
  const res = await handleDevSignIn(new Request(`${BASE}/api/auth/dev-signin`, { method: 'POST', body: f }));
  expect(res.status).toBe(303);
  return /sl_session=([^;]+)/.exec(res.headers.get('set-cookie')!)![1];
}

async function authorize(clientId: string, challenge: string, cookie: string | null, extra: Record<string, string> = {}) {
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge,
    code_challenge_method: 'S256', state: 'st8', resource: RESOURCE, scope: 'stacklens.audit', ...extra });
  return handleAuthorizeGet(new Request(`${BASE}/api/oauth/authorize?${q}`, { headers: cookie ? { cookie: `sl_session=${cookie}` } : {} }));
}

async function approve(page: Response, cookie: string) {
  const html = await page.text();
  const q = /name="q" value="([^"]+)"/.exec(html)![1].replace(/&amp;/g, '&');
  const csrf = /name="csrf" value="([^"]+)"/.exec(html)![1];
  const f = new FormData(); f.set('q', q); f.set('csrf', csrf); f.set('decision', 'allow');
  return handleAuthorizePost(new Request(`${BASE}/api/oauth/authorize`, { method: 'POST', body: f, headers: { cookie: `sl_session=${cookie}` } }));
}

const token = (body: Record<string, string>) => handleToken(new Request(`${BASE}/api/oauth/token`, {
  method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body),
}));

async function fullFlow(clientId: string) {
  const { v, c } = pkce();
  const first = await authorize(clientId, c, null);
  expect(first.status).toBe(302);
  expect(first.headers.get('location')).toMatch(/^\/signin\?return_to=%2Fapi%2Foauth%2Fauthorize/);
  const cookie = await signIn(`owner-${randomBytes(3).toString('hex')}@example.com`, '/api/oauth/authorize?x=1');
  const consent = await authorize(clientId, c, cookie);
  expect(consent.status).toBe(200);
  const redirect = await approve(consent, cookie);
  expect(redirect.status).toBe(302);
  const loc = new URL(redirect.headers.get('location')!);
  expect(loc.origin + loc.pathname).toBe(REDIRECT);
  expect(loc.searchParams.get('iss')).toBe(BASE); // RFC 9207
  expect(loc.searchParams.get('state')).toBe('st8');
  const code = loc.searchParams.get('code')!;
  return { code, v, c };
}

describe('OAuth 2.1 authorization server', () => {
  afterEach(() => setCimdFetcher(null));

  it('publishes RFC 8414 and RFC 9728 metadata with CIMD and iss support', () => {
    const as = authorizationServerMetadata();
    expect(as).toMatchObject({ issuer: BASE, code_challenge_methods_supported: ['S256'], client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true });
    expect(protectedResourceMetadata()).toMatchObject({ resource: RESOURCE, authorization_servers: [BASE] });
  });

  it('DCR fallback: register, authorize with PKCE, exchange, rotate, detect reuse', async () => {
    const reg = await register(new Request(`${BASE}/api/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'ChatGPT', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] }) }));
    expect(reg.status).toBe(201);
    const { client_id } = await reg.json();
    const { code, v } = await fullFlow(client_id);

    const bad = await token({ grant_type: 'authorization_code', client_id, code, redirect_uri: REDIRECT, code_verifier: pkce().v, resource: RESOURCE });
    expect(bad.status).toBe(400);
    const { code: code2, v: v2 } = await fullFlow(client_id);
    const ok = await token({ grant_type: 'authorization_code', client_id, code: code2, redirect_uri: REDIRECT, code_verifier: v2, resource: RESOURCE });
    expect(ok.status).toBe(200);
    const t = await ok.json();
    expect(await verifyAccessToken(t.access_token)).toMatchObject({ client_id, scope: 'stacklens.audit' });
    const replay = await token({ grant_type: 'authorization_code', client_id, code: code2, redirect_uri: REDIRECT, code_verifier: v2 });
    expect((await replay.json()).error).toBe('invalid_grant');
    void v;

    const r1 = await token({ grant_type: 'refresh_token', client_id, refresh_token: t.refresh_token });
    expect(r1.status).toBe(200);
    const t1 = await r1.json();
    expect(t1.refresh_token).not.toBe(t.refresh_token);
    const reuse = await token({ grant_type: 'refresh_token', client_id, refresh_token: t.refresh_token });
    expect((await reuse.json()).error).toBe('invalid_grant');
    const afterReuse = await token({ grant_type: 'refresh_token', client_id, refresh_token: t1.refresh_token });
    expect((await afterReuse.json()).error).toBe('invalid_grant'); // whole family revoked
  });

  it('keeps a grant usable after denied exchanges and consumes a code only once', async () => {
    const client_id = 'https://chatgpt.com/oauth/retry-test.json';
    setCimdFetcher(async (url) => ({
      status: 200, body: JSON.stringify({ client_id: url, redirect_uris: [REDIRECT] }),
    }));
    const { code, v } = await fullFlow(client_id);
    const exchange = { grant_type: 'authorization_code', client_id, code, redirect_uri: REDIRECT, code_verifier: v };
    expect((await (await token({ ...exchange, code_verifier: pkce().v })).json()).error).toBe('invalid_grant');
    expect((await (await token({ ...exchange, resource: 'https://other.example/mcp' })).json()).error).toBe('invalid_target');
    const attempts = await Promise.all([token(exchange), token(exchange)]);
    expect(attempts.map((r) => r.status).sort()).toEqual([200, 400]);
    const { refresh_token } = await attempts.find((r) => r.ok)!.json();
    const refresh = { grant_type: 'refresh_token', client_id, refresh_token };
    expect((await (await token({ ...refresh, resource: 'https://other.example/mcp' })).json()).error).toBe('invalid_target');
    expect((await token(refresh)).status).toBe(200);
  });

  it('accepts the metadata document ChatGPT publishes', async () => {
    const clientId = 'https://chatgpt.com/oauth/client.json';
    setCimdFetcher(async (url) => ({ status: 200, body: JSON.stringify({ client_id: url, client_uri: 'https://chatgpt.com/', redirect_uris: [REDIRECT],
      token_endpoint_auth_method: 'private_key_jwt', token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
      grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:jwt-bearer'], response_types: ['code'], client_name: 'ChatGPT',
      token_endpoint_auth_signing_alg: 'RS256', jwks_uri: 'https://chatgpt.com/oauth/jwks.json' }) }));
    const { code, v } = await fullFlow(clientId);
    expect((await token({ grant_type: 'authorization_code', client_id: clientId, code, redirect_uri: REDIRECT, code_verifier: v, resource: RESOURCE })).status).toBe(200);
  });

  it('CIMD primary: fetches the client metadata document and completes the flow', async () => {
    const clientId = 'https://chatgpt.com/oauth/stacklens-client.json';
    let fetches = 0;
    setCimdFetcher(async (url) => {
      fetches++;
      return { status: 200, body: JSON.stringify({ client_id: url, client_name: 'ChatGPT', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] }) };
    });
    const { code, v } = await fullFlow(clientId);
    const res = await token({ grant_type: 'authorization_code', client_id: clientId, code, redirect_uri: REDIRECT, code_verifier: v, resource: RESOURCE });
    expect(res.status).toBe(200);
    expect(fetches).toBe(1); // cached after first fetch
  });

  it('rejects CIMD documents whose client_id does not match, and unregistered redirect URIs without redirecting', async () => {
    setCimdFetcher(async () => ({ status: 200, body: JSON.stringify({ client_id: 'https://evil.example/x.json', redirect_uris: [REDIRECT] }) }));
    const r = await authorize('https://other.example/client.json', pkce().c, null);
    expect(r.status).toBe(400);
    expect(r.headers.get('location')).toBeNull();
    setCimdFetcher(async (url) => ({ status: 200, body: JSON.stringify({ client_id: url, redirect_uris: [REDIRECT] }) }));
    const r2 = await authorize('https://ok.example/client.json', pkce().c, null, { redirect_uri: 'https://evil.example/cb' });
    expect(r2.status).toBe(400);
    expect(r2.headers.get('location')).toBeNull();
  });

  it('requires PKCE S256 and the MCP resource', async () => {
    setCimdFetcher(async (url) => ({ status: 200, body: JSON.stringify({ client_id: url, redirect_uris: [REDIRECT] }) }));
    const cid = 'https://ok2.example/client.json';
    const plain = await authorize(cid, pkce().c, null, { code_challenge_method: 'plain' });
    expect(new URL(plain.headers.get('location')!).searchParams.get('error')).toBe('invalid_request');
    const wrongResource = await authorize(cid, pkce().c, null, { resource: 'https://other.example/mcp' });
    expect(new URL(wrongResource.headers.get('location')!).searchParams.get('error')).toBe('invalid_target');
  });

  it('returns OAuth errors for malformed registration and CIMD metadata', async () => {
    const res = await register(new Request(`${BASE}/api/oauth/register`, { method: 'POST', body: JSON.stringify({
      redirect_uris: [REDIRECT], grant_types: 'authorization_code',
    }) }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_client_metadata');
    setCimdFetcher(async () => ({ status: 200, body: 'null' }));
    const r = await token({ client_id: 'https://chatgpt.com/oauth/malformed-document.json', grant_type: 'authorization_code' });
    expect(r.status).toBe(401);
    expect((await r.json()).error).toBe('invalid_client');
  });
});
