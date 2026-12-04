// OAuth client resolution: Client ID Metadata Documents (primary) and Dynamic Client Registration (fallback).
import { eq } from 'drizzle-orm';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { db, schema } from '../db/client';
import { randomToken } from '../db/crypto';
import { invalidClient, invalidClientMetadata, invalidRedirectUri } from './errors';

export type ResolvedClient = { clientId: string; registrationType: 'dcr' | 'cimd'; clientName: string | null; redirectUris: string[] };

const CIMD_TTL_MS = 60 * 60 * 1000;
const CIMD_MAX_BYTES = 5 * 1024;
const CIMD_TIMEOUT_MS = 5000;

export function isValidRedirectUri(uri: string): boolean {
  let u: URL;
  try { u = new URL(uri); } catch { return false; }
  if (u.hash || u.username || u.password) return false;
  if (u.protocol === 'https:') return true;
  // Loopback redirects for native/dev clients (RFC 8252).
  return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
}

export function isCimdClientId(clientId: string): boolean {
  try {
    const u = new URL(clientId);
    return u.protocol === 'https:' && u.pathname !== '/' && !u.hash && !u.username && !u.password;
  } catch { return false; }
}

function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const l = ip.toLowerCase();
  return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80') || l.startsWith('::ffff:');
}

export type CimdFetcher = (url: string) => Promise<{ status: number; body: string }>;

/** Default fetcher: https only, public addresses only, no redirects, size and time bounded. */
const defaultFetcher: CimdFetcher = async (url) => {
  const host = new URL(url).hostname;
  const addrs = await lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw invalidClient('client_id host resolves to a non-public address');
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(CIMD_TIMEOUT_MS), headers: { accept: 'application/json' } });
  const reader = res.body?.getReader();
  let size = 0; const chunks: Uint8Array[] = [];
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > CIMD_MAX_BYTES) { await reader.cancel(); throw invalidClient('client metadata document too large'); }
      chunks.push(value);
    }
  }
  return { status: res.status, body: Buffer.concat(chunks).toString('utf8') };
};

let fetcher: CimdFetcher = defaultFetcher;
/** Test hook. */
export function setCimdFetcher(f: CimdFetcher | null) { fetcher = f ?? defaultFetcher; }

function validateMetadata(meta: Record<string, unknown>): { redirectUris: string[]; clientName: string | null } {
  const redirectUris = meta.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0 || !redirectUris.every((u) => typeof u === 'string')) {
    throw invalidRedirectUri('redirect_uris must be a non-empty array of strings');
  }
  for (const u of redirectUris) if (!isValidRedirectUri(u)) throw invalidRedirectUri(`redirect_uri not allowed: ${u}`);
  // ChatGPT prefers private_key_jwt but lists every method it can use, and picks one our metadata offers: "none" with PKCE.
  const methods = Array.isArray(meta.token_endpoint_auth_methods_supported) ? meta.token_endpoint_auth_methods_supported : [meta.token_endpoint_auth_method ?? 'none'];
  if (!methods.includes('none')) throw invalidClientMetadata('only public clients (token_endpoint_auth_method "none") are supported');
  const grants = meta.grant_types === undefined ? ['authorization_code'] : meta.grant_types;
  // Other grants a client lists are ignored: the token endpoint only serves these two.
  if (!Array.isArray(grants) || !grants.includes('authorization_code')) {
    throw invalidClientMetadata('unsupported grant_types');
  }
  const name = typeof meta.client_name === 'string' ? meta.client_name.slice(0, 200) : null;
  return { redirectUris: redirectUris as string[], clientName: name };
}

async function resolveCimd(clientId: string): Promise<ResolvedClient> {
  const [row] = await db().select().from(schema.oauthClients).where(eq(schema.oauthClients.clientId, clientId));
  if (row && row.registrationType === 'cimd' && row.metadataFetchedAt && Date.now() - row.metadataFetchedAt.getTime() < CIMD_TTL_MS) {
    return { clientId, registrationType: 'cimd', clientName: row.clientName, redirectUris: row.redirectUris };
  }
  const { status, body } = await fetcher(clientId);
  if (status !== 200) throw invalidClient(`client metadata document returned HTTP ${status}`);
  let meta: Record<string, unknown>;
  try { meta = JSON.parse(body); } catch { throw invalidClient('client metadata document is not JSON'); }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw invalidClient('client metadata document must be a JSON object');
  if (meta.client_id !== clientId) throw invalidClient('client metadata client_id does not match its URL');
  if ('client_secret' in meta) throw invalidClient('client metadata must not contain a secret');
  const { redirectUris, clientName } = validateMetadata(meta);
  await db().insert(schema.oauthClients).values({
    clientId, registrationType: 'cimd', clientName, redirectUris, metadataJson: meta, metadataFetchedAt: new Date(),
  }).onConflictDoUpdate({
    target: schema.oauthClients.clientId,
    set: { clientName, redirectUris, metadataJson: meta, metadataFetchedAt: new Date() },
  });
  return { clientId, registrationType: 'cimd', clientName, redirectUris };
}

export async function resolveClient(clientId: string | null | undefined): Promise<ResolvedClient> {
  if (!clientId) throw invalidClient('client_id is required');
  if (isCimdClientId(clientId)) return resolveCimd(clientId);
  const [row] = await db().select().from(schema.oauthClients).where(eq(schema.oauthClients.clientId, clientId));
  if (!row || row.registrationType !== 'dcr') throw invalidClient('unknown client_id');
  return { clientId, registrationType: 'dcr', clientName: row.clientName, redirectUris: row.redirectUris };
}

/** RFC 7591 registration. Public clients only. */
export async function registerDcrClient(meta: Record<string, unknown>) {
  const { redirectUris, clientName } = validateMetadata(meta);
  const clientId = `dcr_${randomToken(18)}`;
  const issuedAt = Math.floor(Date.now() / 1000);
  const stored = {
    client_name: clientName ?? undefined, redirect_uris: redirectUris, token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
  };
  await db().insert(schema.oauthClients).values({ clientId, registrationType: 'dcr', clientName, redirectUris, metadataJson: stored });
  return { client_id: clientId, client_id_issued_at: issuedAt, ...stored };
}
