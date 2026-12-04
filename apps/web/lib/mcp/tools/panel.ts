// open_audit_panel and the ui://stacklens/audit-panel-v2.html MCP Apps resource.
import { fromJsonSchema, type McpServer } from '@modelcontextprotocol/server';
import { RESOURCE_MIME_TYPE, registerAppResource } from '@modelcontextprotocol/ext-apps/server';
import { toolContract, toolMeta } from '../contracts';
import { UserFacingError } from '../../audit/errors';
import { panelState, panelText } from '../../audit/panel';
import { AUDIT_PANEL_HTML } from '../../ui/audit-panel-html';
import { env } from '../../env';

// ChatGPT caches the panel by this address. Raise the number here and in docs/MCP-TOOL-CONTRACTS.json when the panel changes.
export const PANEL_URI = 'ui://stacklens/audit-panel-v2.html';
export const M6_TOOLS = ['open_audit_panel'] as const;

export function registerPanel(server: McpServer, sub: string | undefined) {
  const origin = new URL(env().PUBLIC_BASE_URL).origin;
  // The panel uploads exports straight to StackLens, so the sandbox must allow fetch to our own origin.
  const csp = { connectDomains: [origin], resourceDomains: [] as string[] };
  registerAppResource(server, 'StackLens Workspace Audit Panel', PANEL_URI, {
    description: 'Interactive audit cockpit: sources, discovered stack, processes, interview and roadmap.',
    _meta: { ui: { csp, prefersBorder: true } },
  }, async () => ({
    contents: [{
      uri: PANEL_URI, mimeType: RESOURCE_MIME_TYPE, text: AUDIT_PANEL_HTML,
      _meta: { ui: { csp, prefersBorder: true }, 'openai/widgetCSP': { connect_domains: [origin], resource_domains: [] }, 'openai/widgetPrefersBorder': true },
    }],
  }));

  const c = toolContract('open_audit_panel');
  server.registerTool('open_audit_panel', {
    description: c.description, inputSchema: fromJsonSchema(c.inputSchema as any), outputSchema: fromJsonSchema(c.outputSchema as any),
    annotations: c.annotations, _meta: toolMeta(c),
  }, (async (args: { audit_run_id?: string; initial_tab?: any } = {}) => {
    try {
      const p = await panelState(sub, args ?? {});
      return { content: [{ type: 'text', text: panelText(p) }], structuredContent: p };
    } catch (e) {
      if (e instanceof UserFacingError) return { isError: true, content: [{ type: 'text', text: e.message }] };
      throw e;
    }
  }) as any);
}
