// Milestone 3 tools: start_connector_scan and get_export_upload_link.
import { fromJsonSchema, inputRequired, type McpServer } from '@modelcontextprotocol/server';
import { toolContract, toolMeta } from '../contracts';
import { UserFacingError } from '../../audit/errors';
import { requireMember } from '../../audit/members';
import { signState, verifyState } from '../../connectors/link';
import { scanAsTask, scanNow, scanText, type ScanArgs } from '../../scanners/scan-service';
import { createUploadLink } from '../../uploads/service';
import { toWireTask } from '../tasks';

export const M3_TOOLS = ['start_connector_scan', 'get_export_upload_link'] as const;
const CAPS_KEY = 'io.modelcontextprotocol/clientCapabilities';

/** Client capabilities from the 2026-07-28 per-request _meta envelope. */
export function clientCaps(extra: any): { tasks: boolean; urlElicitation: boolean } {
  const caps = extra?.mcpReq?.envelope?.[CAPS_KEY] ?? extra?.mcpReq?._meta?.[CAPS_KEY] ?? {};
  return {
    tasks: !!caps?.extensions?.['io.modelcontextprotocol/tasks'],
    urlElicitation: !!caps?.elicitation?.url,
  };
}

const err = (e: unknown) => {
  if (e instanceof UserFacingError) return { isError: true, content: [{ type: 'text', text: e.message }] };
  throw e;
};

export function registerM3Tools(server: McpServer, sub: string | undefined) {
  // SDK 2.4 validates every non-error, non-input_required tools/call result against the output schema, including a
  // CreateTaskResult (tasks extension), whose payload arrives later through tasks/get. Let task results through.
  const s = server as unknown as { validateToolOutput: (t: unknown, r: any, n: string) => Promise<void> };
  const validate = s.validateToolOutput.bind(server);
  s.validateToolOutput = async (t, r, n) => (r?.resultType === 'task' ? undefined : validate(t, r, n));
  const reg = (name: (typeof M3_TOOLS)[number], fn: (args: any, extra: any, sub: string) => Promise<any>) => {
    const c = toolContract(name);
    server.registerTool(name, {
      description: c.description, inputSchema: fromJsonSchema(c.inputSchema as any), outputSchema: fromJsonSchema(c.outputSchema as any),
      annotations: c.annotations, ...(c._meta ? { _meta: toolMeta(c) } : {}),
    }, (async (args: unknown, extra: unknown) => {
      if (!sub) return { isError: true, content: [{ type: 'text', text: 'Sign in to StackLens first.' }] };
      try { return await fn(args ?? {}, extra, sub); } catch (e) { return err(e); }
    }) as any);
  };

  reg('start_connector_scan', async (a: ScanArgs, extra, who) => {
    const ctx = await requireMember(who);
    const caps = clientCaps(extra);
    if (caps.tasks) {
      const t = await scanAsTask(ctx, a);
      const wire = toWireTask(t);
      // `content` keeps the result valid as a CallToolResult for the SDK's wire check; task-aware clients read the task fields.
      return { content: [{ type: 'text', text: wire.statusMessage ?? 'Scan started' }], ...wire, resultType: 'task' };
    }
    const raw = typeof extra?.mcpReq?.requestState === 'function' ? extra.mcpReq.requestState() : extra?.mcpReq?.requestState;
    const prior = verifyState<{ run: string; providers: string[]; sub: string; at: number }>(typeof raw === 'string' ? raw : undefined);
    const r = await scanNow(ctx, a);
    // URL-elicitation clients: ask once for the missing connections, then scan what was connected on the retry.
    if (caps.urlElicitation && r.pending.length && !(prior && prior.sub === who && prior.run === a.audit_run_id && Date.now() - prior.at < 30 * 60_000)) {
      return inputRequired({
        inputRequests: r.inputRequests as any,
        requestState: signState({ run: a.audit_run_id, providers: a.providers, sub: who, at: Date.now() }),
      });
    }
    return { content: [{ type: 'text', text: scanText(r.data) }], structuredContent: r.data };
  });

  reg('get_export_upload_link', async (a: { audit_run_id: string; purpose?: 'chatgpt_export' | 'automation_history_csv' }, _extra, who) => {
    const ctx = await requireMember(who);
    const link = await createUploadLink(ctx, a.audit_run_id, a.purpose ?? 'chatgpt_export');
    const what = (a.purpose ?? 'chatgpt_export') === 'chatgpt_export'
      ? 'your ChatGPT export ZIP (Settings > Data controls > Export data)' : 'the automation run-history CSV';
    return {
      content: [{ type: 'text', text: `Open this link and drop ${what} (single use, expires in 15 minutes):\n${link.upload_url}\n${link.privacy_note}` }],
      structuredContent: link,
    };
  });
}
