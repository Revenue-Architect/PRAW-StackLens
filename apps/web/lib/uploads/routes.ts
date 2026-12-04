// GET /upload?t=... : one drop zone. POST /api/uploads?t=... : raw file body, streamed.
import { randomBytes } from 'node:crypto';
import { BRAND_CSS } from '../ui/brand';
import { processAutomationCsvUpload } from './automation-csv-route';
import { peekUploadToken } from './service';

const json = (status: number, body: unknown) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export async function handleUploadPage(req: Request): Promise<Response> {
  const t = new URL(req.url).searchParams.get('t') ?? '';
  const row = t ? await peekUploadToken(t) : null;
  const nonce = randomBytes(16).toString('base64');
  const body = !row
    ? `<h1>This upload link has expired</h1><p>Ask StackLens in ChatGPT for a new one.</p>`
    : `<h1>Drop your automation run history</h1>
<label id="zone" class="zone" for="f"><span id="msg">CSV file</span>
<input id="f" type="file" accept=".csv,text/csv" hidden></label>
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
<style>${BRAND_CSS}
.zone{display:grid;place-items:center;min-height:200px;border:1.5px dashed var(--field);border-radius:14px;cursor:pointer;text-align:center;padding:16px;font-weight:600;color:var(--muted);transition:background-color 150ms ease,border-color 150ms ease}
.zone.over{border-color:var(--ink);background:var(--sunk);color:var(--ink)}.zone.busy{cursor:progress}
.zone.done{border-style:solid;border-color:transparent;background:var(--ok-wash);color:var(--ok-ink)}.zone.err{border-color:var(--danger-ink);background:var(--danger-wash);color:var(--danger-ink)}
.bar{height:4px;background:var(--sunk);border-radius:2px;margin-top:12px;overflow:hidden}#fill{height:100%;width:0;background:var(--cta);transition:width .2s}</style></head>
<body><span class="brand">StackLens</span><main>${body}</main></body></html>`;
  return new Response(html, { status: row ? 200 : 410, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY',
    'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'` } });
}

export async function handleUploadPost(req: Request): Promise<Response> {
  const t = new URL(req.url).searchParams.get('t') ?? '';
  const peek = t ? await peekUploadToken(t) : null;
  if (!peek) return json(410, { error: 'This upload link has expired. Ask StackLens for a new one.' });
  return processAutomationCsvUpload(req, t);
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
