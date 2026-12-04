// Minimal server-rendered pages for sign-in and consent. One clear primary action per screen.
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
export { esc };

export function page(title: string, body: string, status = 200) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · StackLens</title>
<style>
:root{--bg:#0f172a;--card:#111c33;--fg:#f8fafc;--muted:#94a3b8;--accent:#38bdf8;--danger:#f87171}
@media (prefers-color-scheme: light){:root{--bg:#f1f5f9;--card:#fff;--fg:#0f172a;--muted:#475569;--accent:#0369a1;--danger:#b91c1c}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif;padding:16px}
main{width:100%;max-width:420px;background:var(--card);border-radius:16px;padding:28px;box-shadow:0 10px 30px #0003}
h1{font-size:1.25rem;margin:0 0 16px}p{margin:0 0 16px;color:var(--muted)}strong{color:var(--fg)}
label{display:block;font-weight:600;margin:12px 0 6px}input{width:100%;padding:12px;border-radius:10px;border:1px solid #64748b55;background:transparent;color:var(--fg);font:inherit}
.row{display:flex;gap:12px;margin-top:20px}button{flex:1;padding:12px 16px;border-radius:10px;border:0;font:inherit;font-weight:600;cursor:pointer}
.primary{background:var(--accent);color:#04111f}.secondary{background:transparent;color:var(--muted);border:1px solid #64748b55}
.err{color:var(--danger)}
</style></head><body><main>${body}</main></body></html>`;
  return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https: http://localhost:* http://127.0.0.1:*; frame-ancestors 'none'" } });
}

export const errorPage = (message: string, status = 400) => page('Cannot continue', `<h1>Cannot continue</h1><p class="err">${esc(message)}</p>`, status);
