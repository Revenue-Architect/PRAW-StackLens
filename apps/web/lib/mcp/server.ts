// One McpServer per request (stateless 2026-07-28). Identity comes only from the verified bearer token.
import { McpServer, ProtocolError, type McpRequestContext } from '@modelcontextprotocol/server';
import { z } from 'zod';
import contracts from '../../../../docs/MCP-TOOL-CONTRACTS.json';
import { requireMember } from '../audit/members';
import { hasConnectors } from '../connectors/registry';
import { cancelTask, getTask, TaskError, updateTask } from './tasks';
import { registerM2Tools } from './tools';
import { registerM3Tools } from './tools/scan';
import { registerM5Tools } from './tools/handoff';
import { registerPanel } from './tools/panel';

export const TASKS_EXTENSION = 'io.modelcontextprotocol/tasks';
export const SERVER_INSTRUCTIONS: string = contracts.initialization_instructions;
if (SERVER_INSTRUCTIONS.length > 512) throw new Error('Server instructions exceed 512 characters');

const taskIdParams = z.object({ taskId: z.string().min(1).max(128) }).passthrough();
const updateParams = z.object({ taskId: z.string().min(1).max(128), inputResponses: z.record(z.string(), z.unknown()) }).passthrough();

export function createStackLensServer(ctx: McpRequestContext) {
  const sub = (ctx.authInfo?.extra as { sub?: string } | undefined)?.sub;
  const server = new McpServer({ name: contracts.server_name, version: contracts.server_version }, {
    instructions: SERVER_INSTRUCTIONS,
    capabilities: { tools: {}, resources: {}, extensions: { [TASKS_EXTENSION]: {} } } as any,
  });
  registerM2Tools(server, sub);
  if (hasConnectors()) registerM3Tools(server, sub);
  registerM5Tools(server, sub);
  registerPanel(server, sub);

  const withMember = <P>(fn: (m: Awaited<ReturnType<typeof requireMember>>, p: P) => Promise<Record<string, unknown>>) => async (p: P) => {
    if (!sub) throw new TaskError(-32602, 'Task not found');
    let member;
    try { member = await requireMember(sub); } catch { throw new TaskError(-32602, 'Task not found'); }
    return { ...(await fn(member, p)), resultType: 'complete' };
  };
  const rpc = (h: (p: any) => Promise<Record<string, unknown>>) => async (p: any) => {
    try { return (await h(p)) as any; } catch (e) {
      if (e instanceof TaskError) throw new ProtocolError(e.code, e.message);
      throw e;
    }
  };
  const low = server.server as any;
  low.setRequestHandler('tasks/get', { params: taskIdParams }, rpc(withMember((m, p: any) => getTask(m, p.taskId))));
  low.setRequestHandler('tasks/update', { params: updateParams }, rpc(withMember((m, p: any) => updateTask(m, p.taskId, p.inputResponses))));
  low.setRequestHandler('tasks/cancel', { params: taskIdParams }, rpc(withMember((m, p: any) => cancelTask(m, p.taskId))));
  return server;
}
