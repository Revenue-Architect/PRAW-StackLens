import { describe, expect, it } from 'vitest';
import contracts from '../../../../docs/MCP-TOOL-CONTRACTS.json';
import { GET as mcpGet, DELETE as mcpDelete } from '../../app/mcp/route';
import { GET as challenge } from '../../app/.well-known/openai-apps-challenge/route';
import { M2_TOOLS } from '../../lib/mcp/tools';
import { M3_TOOLS } from '../../lib/mcp/tools/scan';
import { M5_TOOLS } from '../../lib/mcp/tools/handoff';
import { M6_TOOLS, PANEL_URI } from '../../lib/mcp/tools/panel';
import { SERVER_INSTRUCTIONS } from '../../lib/mcp/server';
import { createTask } from '../../lib/mcp/tasks';
import { resolveMember } from '../../lib/audit/members';
import { startOrResumeRun } from '../../lib/audit/runs';
import { resetEnvCache } from '../../lib/env';
import { BASE, edgeFetch, mcpClient, newUser, rawRpc } from '../helpers';

describe('POST /mcp (stateless 2026-07-28)', () => {
  it('server/discover returns capabilities and instructions to a client pinned to 2026-07-28', async () => {
    const u = await newUser();
    const client = await mcpClient(u.token);
    expect(client.getServerCapabilities()).toMatchObject({ tools: {}, extensions: { 'io.modelcontextprotocol/tasks': {} } });
    expect(client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
    expect(SERVER_INSTRUCTIONS.length).toBeLessThanOrEqual(512);
    expect(client.getNegotiatedProtocolVersion()).toBe('2026-07-28');
  });

  it('lists every contract tool exactly as the contract defines it', async () => {
    const u = await newUser();
    const client = await mcpClient(u.token);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...M2_TOOLS, ...M3_TOOLS, ...M5_TOOLS, ...M6_TOOLS].sort());
    expect(tools.map((t) => t.name).sort()).toEqual((contracts.tools as any[]).map((t) => t.name).sort());
    for (const t of tools) {
      const c = (contracts.tools as any[]).find((x) => x.name === t.name);
      expect(t.annotations).toMatchObject(c.annotations);
      expect(t.description).toBe(c.description);
      expect(t._meta?.securitySchemes).toEqual([{ type: 'oauth2', scopes: ['stacklens.audit'] }]);
      expect(t.inputSchema).toMatchObject({ type: 'object', ...(c.inputSchema.required ? { required: c.inputSchema.required } : {}) });
      if (c._meta) expect(t._meta).toMatchObject(c._meta);
      if (c._meta?.ui) expect((t._meta as any)['ui/resourceUri']).toBe(PANEL_URI);
    }
  });

  it('offers no scan or upload of its own on a server with no connectors set up', async () => {
    const saved = Object.fromEntries(Object.entries(process.env).filter(([k]) => /_CLIENT_(ID|SECRET)$/.test(k)));
    for (const k of Object.keys(saved)) delete process.env[k]; process.env.API_KEY_CONNECTORS = 'off';
    resetEnvCache();
    try {
      const client = await mcpClient((await newUser()).token);
      expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual([...M2_TOOLS, ...M5_TOOLS, ...M6_TOOLS].sort());
      await client.callTool({ name: 'start_or_resume_audit', arguments: { host_agent: 'chatgpt' } });
      const p: any = (await client.callTool({ name: 'open_audit_panel', arguments: {} })).structuredContent;
      expect(p.initial_tab).toBe('stack');
    } finally { delete process.env.API_KEY_CONNECTORS; Object.assign(process.env, saved); resetEnvCache(); }
  });

  it('serves the Conversation Panel as an MCP Apps resource, and open_audit_panel works with {}', async () => {
    const u = await newUser();
    const client = await mcpClient(u.token);
    const { resources } = await client.listResources();
    expect(resources).toEqual([expect.objectContaining({ uri: PANEL_URI, mimeType: 'text/html;profile=mcp-app' })]);
    const read = await client.readResource({ uri: PANEL_URI });
    const html = (read.contents[0] as any).text as string;
    expect(read.contents[0]).toMatchObject({ mimeType: 'text/html;profile=mcp-app', _meta: { ui: { csp: { connectDomains: [new URL(BASE).origin] } } } });
    expect(html).toMatch(/^<!doctype html>/);
    expect(html).not.toMatch(/<script[^>]+src=|<link[^>]+href=/); // self-contained

    const none = await client.callTool({ name: 'open_audit_panel', arguments: {} });
    expect(none.structuredContent).toMatchObject({ audit_run_id: null, status: 'no_audit', questions_asked: 0, questions_remaining: 10 });
    expect((none.content as any)[0].text).toContain('start_or_resume_audit');

    await client.callTool({ name: 'start_or_resume_audit', arguments: { host_agent: 'chatgpt' } });
    const p: any = (await client.callTool({ name: 'open_audit_panel', arguments: {} })).structuredContent;
    expect(p.status).toBe('initialized');
    expect(p.me).toEqual({ role: 'owner', can_admin: true });
    expect(p.sources.some((s: any) => s.provider === 'google_workspace' && s.level === 'admin')).toBe(true);
    expect(p.tools).toEqual([]);
  });

  it('returns 401 with a resource_metadata challenge without a valid token', async () => {
    const none = await rawRpc(null, { id: 1, method: 'server/discover', params: {} });
    expect(none.status).toBe(401);
    expect(none.headers.get('www-authenticate')).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
    const bad = await rawRpc('not-a-jwt', { id: 1, method: 'server/discover', params: {} });
    expect(bad.status).toBe(401);
    expect(bad.headers.get('www-authenticate')).toContain('error="invalid_token"');
  });

  it('returns 403 for untrusted browser origins', async () => {
    const u = await newUser();
    const r = await rawRpc(u.token, { id: 1, method: 'server/discover', params: {} }, { origin: 'https://evil.example' });
    expect(r.status).toBe(403);
    const ok = await rawRpc(u.token, { id: 1, method: 'server/discover', params: {} }, { origin: 'https://chatgpt.com' });
    expect(ok.status).not.toBe(403);
  });

  it('returns 405 for GET and DELETE', () => {
    expect(mcpGet().status).toBe(405);
    expect(mcpDelete().status).toBe(405);
  });

  it('acknowledges notifications with 202 and an empty body', async () => {
    const u = await newUser();
    const r = await edgeFetch(u.token)(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-method': 'notifications/cancelled' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } } }) });
    expect(r.status).toBe(202);
    expect(await r.text()).toBe('');
  });

  it('rejects a modern request whose Mcp-Method header disagrees with the body', async () => {
    const u = await newUser();
    const r = await rawRpc(u.token, { id: 7, method: 'tools/list', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } } }, { 'mcp-method': 'tools/call' });
    expect(r.status).toBe(400);
  });

  it('serves tasks/get, tasks/cancel bound to the calling member', async () => {
    const u = await newUser();
    const { ctx } = await resolveMember(u.sub);
    const { run } = await startOrResumeRun(ctx, {});
    const task = await createTask(ctx, run.id, 'probe');
    const client = await mcpClient(u.token);
    const got: any = await (client as any).request({ method: 'tasks/get', params: { taskId: task.taskId } }, (await import('zod')).z.any());
    expect(got).toMatchObject({ taskId: task.taskId, status: 'working' });
    const other = await newUser();
    await resolveMember(other.sub);
    const otherClient = await mcpClient(other.token);
    await expect((otherClient as any).request({ method: 'tasks/get', params: { taskId: task.taskId } }, (await import('zod')).z.any())).rejects.toThrow(/Task not found/);
    await (client as any).request({ method: 'tasks/cancel', params: { taskId: task.taskId } }, (await import('zod')).z.any());
    const after: any = await (client as any).request({ method: 'tasks/get', params: { taskId: task.taskId } }, (await import('zod')).z.any());
    expect(after.status).toBe('cancelled');
  });

  it('serves the OpenAI apps challenge token as plain text', async () => {
    const r = challenge();
    expect(r.headers.get('content-type')).toContain('text/plain');
    expect(await r.text()).toBe('challenge-token-test');
  });
});
