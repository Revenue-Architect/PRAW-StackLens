// GET /upload?t=... : one drop zone. POST /api/uploads?t=... : raw file body, streamed.
import { randomBytes } from 'node:crypto';
import { consumeUploadToken, peekUploadToken, processChatGptExport, spoolToTemp, UploadError } from './service';

const json = (status: number, body: unknown) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export async function handleUploadPage(req: Request): Promise<Response> {
  const t = new URL(req.url).searchParams.get('t') ?? '';
  const row = t ? await peekUploadToken(t) : null;
  const nonce = randomBytes(16).toString('base64');
  const csv = row?.purpose === 'automation_history_csv';
  const body = !row
    ? `<h1>This upload link has expired</h1><p>Ask StackLens in ChatGPT for a new one.</p>`
    : `<h1>${csv ? 'Drop your automation run history' : 'Drop your ChatGPT export'}</h1>
<label id="zone" class="zone" for="f"><span id="msg">${csv ? 'CSV file' : 'The .zip from ChatGPT (or conversations.json)'}</span>
<input id="f" type="file" accept="${csv ? '.csv,text/csv' : '.zip,.json,application/zip,application/json'}" hidden></label>
<div id="bar" class="bar" hidden><div id="fill"></div></div>
<script nonce="${nonce}">
const z=document.getElementById('zone'),f=document.getElementById('f'),m=document.getElementById('msg'),b=document.getElementById('bar'),fi=document.getElementById('fill');
const send=(file)=>{if(!file)return;z.classList.add('busy');b.hidden=false;m.textContent=file.name;
const x=new XMLHttpRequest();x.open('POST','/api/uploads?t=${encodeURIComponent(t)}');x.setRequestHeader('content-type','application/octet-stream');
x.upload.onprogress=(e)=>{if(e.lengthComputable)fi.style.width=(e.loaded/e.total*100)+'%'};
x.onload=()=>{let r={};try{r=JSON.parse(x.responseText)}catch{}z.classList.remove('busy');b.hidden=true;
if(x.status===200){z.classList.add('done');m.textContent=r.summary||'Done';f.disabled=true}else{z.classList.add('err');m.textContent=r.error||'Upload failed'}};
x.onerror=()=>{z.classList.add('err');m.textContent='Upload failed'};x.send(file)};
f.onchange=()=>send(f.files[0]);
z.ondragover=(e)=>{e.preventDefault();z.classList.add('over')};z.ondragleave=()=>z.classList.remove('over');
z.ondrop=(e)=>{e.preventDefault();z.classList.remove('over');send(e.dataTransfer.files[0])};
</script>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Upload · StackLens</title>
<style>:root{--bg:#0f172a;--card:#111c33;--fg:#f8fafc;--muted:#94a3b8;--accent:#38bdf8;--ok:#4ade80;--bad:#f87171}
@media (prefers-color-scheme: light){:root{--bg:#f1f5f9;--card:#fff;--fg:#0f172a;--muted:#475569;--accent:#0369a1;--ok:#15803d;--bad:#b91c1c}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif;padding:16px}
main{width:100%;max-width:480px;background:var(--card);border-radius:16px;padding:28px}h1{font-size:1.25rem;margin:0 0 16px}p{color:var(--muted)}
.zone{display:grid;place-items:center;min-height:200px;border:2px dashed var(--accent);border-radius:14px;cursor:pointer;text-align:center;padding:16px;font-weight:600;color:var(--accent)}
.zone.over{background:#38bdf822}.zone.busy{opacity:.7;cursor:progress}.zone.done{border-style:solid;border-color:var(--ok);color:var(--ok)}.zone.err{border-color:var(--bad);color:var(--bad)}
.bar{height:6px;background:#64748b33;border-radius:3px;margin-top:12px;overflow:hidden}#fill{height:100%;width:0;background:var(--accent);transition:width .2s}</style></head>
<body><main>${body}</main></body></html>`;
  return new Response(html, { status: row ? 200 : 410, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY',
    'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'` } });
}

export async function handleUploadPost(req: Request): Promise<Response> {
  const t = new URL(req.url).searchParams.get('t') ?? '';
  const peek = t ? await peekUploadToken(t) : null;
  if (!peek) return json(410, { error: 'This upload link has expired. Ask StackLens for a new one.' });
  if (peek.purpose === 'automation_history_csv') {
    const { processAutomationCsvUpload } = await import('./automation-csv-route');
    return processAutomationCsvUpload(req, t);
  }
  const row = await consumeUploadToken(t);
  if (!row) return json(410, { error: 'This upload link was already used.' });
  try {
    const file = await spoolToTemp(req.body);
    const r = await processChatGptExport(row, file);
    return json(200, { ...r, summary: `Read ${r.conversations.toLocaleString('en-US')} conversations: ${r.workflows_found} repeated requests and ${r.tools_found} tools. Go back to ChatGPT.` });
  } catch (e) {
    if (e instanceof UploadError) return json(e.status, { error: e.message });
    console.error('[upload]', e);
    return json(500, { error: 'Something went wrong reading that file.' });
  }
}

/**
 * The Conversation Panel posts files from the host's sandboxed frame, so upload responses allow any origin.
 * Safe because the single-use token in the URL is the only credential; no cookies are read.
 */
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600' };
export async function handleUploadPostCors(req: Request): Promise<Response> {
  const res = await handleUploadPost(req);
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) h.set(k, v);
  return new Response(res.body, { status: res.status, headers: h });
}
export const handleUploadOptions = () => new Response(null, { status: 204, headers: CORS });
