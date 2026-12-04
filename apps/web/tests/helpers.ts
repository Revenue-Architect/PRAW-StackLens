import { randomUUID } from 'node:crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { upsertUser } from '../lib/auth/session';
import { issueAccessToken } from '../lib/auth/tokens';
import { mcpResourceUrl } from '../lib/env';
import { handleMcpPost } from '../lib/mcp/http';

export const BASE = 'http://localhost:3000';

export async function newUser(label = 'user') {
  const email = `${label}-${randomUUID().slice(0, 8)}@example.com`;
  const u = await upsertUser('dev', email, email, label);
  const { token } = await issueAccessToken({ sub: u.sub, client_id: 'test-client', scope: 'stacklens.audit', resource: mcpResourceUrl() });
  return { sub: u.sub, email, token };
}

/** Sends requests straight into the real /mcp edge (origin check, bearer verification, SDK handler). */
export function edgeFetch(token: string | null, extraHeaders: Record<string, string> = {}) {
  return async (url: string | URL | Request, init?: RequestInit) => {
    const req = new Request(url, init);
    const headers = new Headers(req.headers);
    if (token) headers.set('authorization', `Bearer ${token}`);
    for (const [k, v] of Object.entries(extraHeaders)) headers.set(k, v);
    return handleMcpPost(new Request(req, { headers }));
  };
}

export async function mcpClient(token: string) {
  const client = new Client({ name: 'stacklens-tests', version: '1.0.0' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } } as any);
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { fetch: edgeFetch(token) as any }));
  return client;
}

export async function call(client: Client, name: string, args: Record<string, unknown>) {
  const r: any = await client.callTool({ name, arguments: args });
  if (r.isError) throw new Error(`${name} failed: ${r.content?.[0]?.text}`);
  return r as { content: { type: string; text: string }[]; structuredContent: any };
}

/** Raw JSON-RPC POST with the 2026-07-28 headers. */
export async function rawRpc(token: string | null, body: Record<string, unknown>, headers: Record<string, string> = {}) {
  const method = String(body.method ?? '');
  const h: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-method': method, ...headers };
  if (body.params && typeof (body.params as any).name === 'string' && method === 'tools/call') h['mcp-name'] = (body.params as any).name;
  return edgeFetch(token)(`${BASE}/mcp`, { method: 'POST', headers: h, body: JSON.stringify({ jsonrpc: '2.0', ...body }) });
}
