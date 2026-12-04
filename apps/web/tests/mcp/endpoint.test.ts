import { describe, expect, it } from 'vitest';
import contracts from '../../../../docs/MCP-TOOL-CONTRACTS.json';
import { GET as mcpGet, DELETE as mcpDelete } from '../../app/mcp/route';
import { GET as challenge } from '../../app/.well-known/openai-apps-challenge/route';
import { M2_TOOLS } from '../../lib/mcp/tools';
import { M3_TOOLS } from '../../lib/mcp/tools/scan';
import { M5_TOOLS } from '../../lib/mcp/tools/handoff';
import { SERVER_INSTRUCTIONS } from '../../lib/mcp/server';
import { createTask } from '../../lib/mcp/tasks';
import { resolveMember } from '../../lib/audit/members';
import { startOrResumeRun } from '../../lib/audit/runs';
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

  it('lists the Milestone 2 tools exactly as the contract defines them', async () => {
    const u = await newUser();
    const client = await mcpClient(u.token);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...M2_TOOLS, ...M3_TOOLS, ...M5_TOOLS].sort());
    for (const t of tools) {
      const c = (contracts.tools as any[]).find((x) => x.name === t.name);
      expect(t.annotations).toMatchObject(c.annotations);
      expect(t.description).toBe(c.description);
      expect(t.inputSchema).toMatchObject({ type: 'object', required: c.inputSchema.required });
      if (c._meta) expect(t._meta).toMatchObject(c._meta);
    }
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
