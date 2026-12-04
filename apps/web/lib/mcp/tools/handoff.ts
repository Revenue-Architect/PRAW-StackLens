// get_process_map and generate_automation_handoff.
import { fromJsonSchema, type McpServer } from '@modelcontextprotocol/server';
import { toolContract, toolMeta } from '../contracts';
import { UserFacingError } from '../../audit/errors';
import { requireMember } from '../../audit/members';
import { getProcessMap } from '../../process/view';
import { generateHandoff } from '../../handoff/service';

export const M5_TOOLS = ['get_process_map', 'generate_automation_handoff'] as const;

const handlers: Record<(typeof M5_TOOLS)[number], (a: any, sub: string) => Promise<{ text: string; data: Record<string, unknown> }>> = {
  async get_process_map(a, sub) {
    const r = await getProcessMap(await requireMember(sub), a);
    return { text: r.summary_markdown, data: r };
  },
  async generate_automation_handoff(a, sub) {
    const r = await generateHandoff(await requireMember(sub), a);
    const fence = r.export_format.endsWith('_json') ? 'json' : 'markdown';
    const next = r.build_target === 'native_connector' ? '\n\nNext: offer to run the 10-item test now in this chat with the apps you can reach, changing nothing. After it passes, offer to save the instructions as a scheduled task.' : '';
    return { text: `${r.summary_markdown}\n\n## ${next ? 'Instructions' : `Export (${r.export_format})`}\n\`\`\`${fence}\n${r.export_payload}\n\`\`\`${next}`, data: r };
  },
};

export function registerM5Tools(server: McpServer, sub: string | undefined) {
  for (const name of M5_TOOLS) {
    const c = toolContract(name);
    server.registerTool(name, {
      description: c.description, inputSchema: fromJsonSchema(c.inputSchema as any), outputSchema: fromJsonSchema(c.outputSchema as any),
      annotations: c.annotations, _meta: toolMeta(c),
    }, (async (args: unknown) => {
      if (!sub) return { isError: true, content: [{ type: 'text', text: 'Sign in to StackLens first.' }] };
      try {
        const out = await handlers[name](args ?? {}, sub);
        return { content: [{ type: 'text', text: out.text }], structuredContent: out.data };
      } catch (e) {
        if (e instanceof UserFacingError) return { isError: true, content: [{ type: 'text', text: e.message }] };
        throw e;
      }
    }) as any);
  }
}
