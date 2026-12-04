import { BRAND_CSS } from '../ui/brand';

// Minimal server-rendered pages for sign-in and consent. One clear primary action per screen.
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
export { esc };

export function page(title: string, body: string, status = 200) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · StackLens</title>
<style>${BRAND_CSS}</style></head><body><span class="brand">StackLens</span><main>${body}</main></body></html>`;
  return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; form-action 'self' https: http://localhost:* http://127.0.0.1:*; frame-ancestors 'none'" } });
}

export const errorPage = (message: string, status = 400) => page('Cannot continue', `<h1>Cannot continue</h1><p class="err">${esc(message)}</p>`, status);
