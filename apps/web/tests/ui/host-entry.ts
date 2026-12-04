// A minimal MCP Apps host for the browser test: AppBridge + iframe, tool calls forwarded to the real server via Node.
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';

declare global { interface Window { nodeCallTool: (p: string) => Promise<string>; opened: string[]; downloads: unknown[]; host: { bridge: AppBridge }; startHost: (html: string, first?: unknown) => Promise<void> } }

window.opened = [];
window.downloads = [];
window.startHost = async (html, first) => {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
  iframe.style.cssText = 'width:960px;height:1600px;border:0';
  document.body.appendChild(iframe);
  const bridge = new AppBridge(null, { name: 'test-host', version: '1.0.0' }, { openLinks: {}, downloadFile: {}, serverTools: {} });
  bridge.oncalltool = async (params) => JSON.parse(await window.nodeCallTool(JSON.stringify(params)));
  bridge.onopenlink = async ({ url }) => { window.opened.push(url); return {}; };
  bridge.ondownloadfile = async (p) => { window.downloads.push(p); return {}; };
  bridge.oninitialized = () => { if (first) void bridge.sendToolResult(first as any); };
  window.host = { bridge };
  await bridge.connect(new PostMessageTransport(iframe.contentWindow!, iframe.contentWindow!));
  iframe.srcdoc = html;
};
