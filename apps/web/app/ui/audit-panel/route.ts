// The Conversation Panel as a plain page, for previews (MCP Inspector, browsers). Hosts load it as ui://stacklens/audit-panel-v*.html.
import { AUDIT_PANEL_HTML } from '@/lib/ui/audit-panel-html';
export const dynamic = 'force-static';
export const GET = () => new Response(AUDIT_PANEL_HTML, { headers: { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'SAMEORIGIN' } });
