// Builds dist/stacklens-chatgpt-plugin.zip from plugin-chatgpt/ for the OpenAI Plugin Portal.
// Zero dependencies (Node >= 22.18 runs this .mts file directly). Run from the repository root:
//   node scripts/build-chatgpt-zip.mts [--release] [--mcp-url=https://api.example.com/mcp] [--src=dir] [--out=file] [--skip-validate]
// --release turns every placeholder (yourdomain.com) into an error. --mcp-url writes the real server URL into the packaged mcp.json.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

type Entry = { name: string; data: Buffer };
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.length ? v.join('=') : true]; })) as Record<string, string | true>;
const root = process.cwd();
const src = path.resolve(root, typeof args.src === 'string' ? args.src : 'plugin-chatgpt');
const out = path.resolve(root, typeof args.out === 'string' ? args.out : 'dist/stacklens-chatgpt-plugin.zip');
const release = args.release === true;
const errors: string[] = [];
const warnings: string[] = [];

// 1. The starter-pack validator (manifest, interface limits, 5+3 test cases, ./ paths, square logo, contract alignment).
if (!args['skip-validate'] && path.resolve(root, 'plugin-chatgpt') === src) {
  const v = spawnSync(process.execPath, ['scripts/validate-starter-pack.mjs'], { cwd: root, encoding: 'utf8' });
  process.stdout.write(v.stdout);
  if (v.status !== 0) { process.stderr.write(v.stderr); fail(['Starter pack validation failed.']); }
}

// 2. Collect files. Dotfiles and OS junk never ship.
const files: Entry[] = [];
const walk = (dir: string) => {
  for (const d of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, d.name);
    const rel = path.relative(src, full).split(path.sep).join('/');
    if (d.isSymbolicLink()) { errors.push(`Symbolic link not allowed: ${rel}`); continue; }
    if (d.isDirectory()) {
      if (d.name === 'hooks') errors.push(`hooks/ directory is rejected by public directory review: ${rel}`);
      if (d.name.startsWith('.') || d.name === 'node_modules') continue;
      walk(full);
    } else if (d.isFile()) {
      if (d.name === 'hooks.json') errors.push(`hooks.json is rejected by public directory review: ${rel}`);
      if (d.name.endsWith('.app.json')) errors.push(`App definition files are not allowed: ${rel}`);
      if (d.name.startsWith('.') || d.name === 'Thumbs.db') continue;
      files.push({ name: rel, data: fs.readFileSync(full) });
    }
  }
};
if (!fs.existsSync(src)) fail([`Missing plugin folder: ${src}`]);
walk(src);

// 3. Manifest rules for the archive itself.
const get = (n: string) => files.find((f) => f.name === n);
const pluginFile = get('plugin.json');
const mcpFile = get('mcp.json');
if (!pluginFile) errors.push('plugin.json must sit at the plugin root.');
if (!mcpFile) errors.push('mcp.json must sit at the plugin root.');
const plugin = pluginFile ? parse(pluginFile) : null;
const mcp = mcpFile ? parse(mcpFile) : null;
if (plugin) {
  const oa = plugin.extensions?.['com.openai'] ?? {};
  if (oa.apps || oa.hooks) errors.push('plugin.json must not reference apps or hooks.');
  const text = JSON.stringify(plugin);
  if (/\.app\.json|"apps"\s*:/.test(text)) errors.push('plugin.json must not reference apps or .app.json.');
  const logo = oa.interface?.logo;
  if (typeof logo === 'string' && !get(logo.replace(/^\.\//, ''))) errors.push(`interface.logo ${logo} is not in the archive.`);
  for (const match of text.matchAll(/https?:\/\/[^"\s]+/g)) {
    if (isPlaceholderUrl(match[0])) (release ? errors : warnings).push(`Placeholder URL in plugin.json: ${match[0]}`);
  }
}
if (mcp) {
  const servers = Object.entries<any>(mcp.mcpServers ?? {});
  if (servers.length !== 1) errors.push(`mcp.json must declare exactly one server (found ${servers.length}).`);
  for (const [name, s] of servers) {
    if (s.type !== 'streamable-http') errors.push(`Server ${name} must be "streamable-http".`);
    if (typeof args['mcp-url'] === 'string') s.url = args['mcp-url'];
    if (!/^https:\/\/[^\s]+$/.test(s.url ?? '')) errors.push(`Server ${name} url must be HTTPS.`);
    else if (isPlaceholderUrl(s.url)) (release ? errors : warnings).push(`Server ${name} url is still a placeholder (${s.url}). Pass --mcp-url=.`);
    if (s.headers !== undefined) errors.push(`Server ${name} must not declare headers.`);
    if (s.extensions?.['com.openai']?.auth?.client?.clientSecret) errors.push(`Server ${name} must not contain a client secret.`);
  }
  if (typeof args['mcp-url'] === 'string') mcpFile!.data = Buffer.from(JSON.stringify(mcp, null, 2) + '\n');
}

// 4. No secrets anywhere in text files.
const SECRET = [/sk-[A-Za-z0-9_-]{20,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /"?client_?secret"?\s*[:=]/i, /\bxox[abpr]-[A-Za-z0-9-]{10,}/, /\bghp_[A-Za-z0-9]{30,}/, /\bAKIA[0-9A-Z]{16}\b/];
for (const f of files) {
  if (!/\.(json|md|txt|ya?ml|js|ts)$/i.test(f.name)) continue;
  const t = f.data.toString('utf8');
  for (const re of SECRET) if (re.test(t)) errors.push(`Possible secret in ${f.name} (${re.source}).`);
}

if (errors.length) fail(errors);

// 5. Write a deterministic ZIP (fixed timestamps, sorted entries) with plugin.json first.
files.sort((a, b) => (a.name === 'plugin.json' ? -1 : b.name === 'plugin.json' ? 1 : a.name.localeCompare(b.name)));
const zip = writeZip(files);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, zip);

// 6. Read it back: every entry inflates, CRCs match, plugin.json is at the root.
const back = readZip(fs.readFileSync(out));
const missing = files.filter((f) => !back.some((b) => b.name === f.name && b.data.equals(f.data)));
if (missing.length || back.length !== files.length) fail([`Archive check failed: ${missing.map((m) => m.name).join(', ') || 'entry count differs'}`]);
if (!back.some((b) => b.name === 'plugin.json')) fail(['Archive check failed: plugin.json is not at the archive root.']);
for (const w of warnings) console.warn('WARN', w);
console.log(`Built ${path.relative(root, out)}: ${back.length} files, ${(zip.length / 1024).toFixed(1)} KB.`);

function parse(f: Entry) {
  try { return JSON.parse(f.data.toString('utf8')); } catch (e) { errors.push(`${f.name} is not valid JSON: ${(e as Error).message}`); return null; }
}
function isPlaceholderUrl(raw: string): boolean {
  try {
    const hostname = new URL(raw).hostname.replace(/\.$/, '');
    return /(^|\.)(yourdomain\.com|example\.(com|net|org)|localhost)$/.test(hostname) || /\.(example|invalid|test)$/.test(hostname);
  } catch {
    return false;
  }
}
function fail(list: string[]): never {
  console.error(`ChatGPT plugin build FAILED (${list.length}):`);
  for (const e of list) console.error(' -', e);
  process.exit(1);
}

// ---- Minimal ZIP (PKZIP 2.0, deflate) ----
function writeZip(entries: Entry[]) {
  const DOS_TIME = 0; // 00:00:00
  const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // 2026-01-01, fixed so builds are reproducible
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const deflated = zlib.deflateRawSync(e.data, { level: 9 });
    const stored = deflated.length >= e.data.length;
    const body = stored ? e.data : deflated;
    const crc = zlib.crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt16LE(DOS_TIME, 10); local.writeUInt16LE(DOS_DATE, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(e.data.length, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(0x031e, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(stored ? 0 : 8, 10); central.writeUInt16LE(DOS_TIME, 12); central.writeUInt16LE(DOS_DATE, 14); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20); central.writeUInt32LE(e.data.length, 24); central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38); central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
function readZip(buf: Buffer): Entry[] {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('No end of central directory');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out: Entry[] = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Bad central directory');
    const method = buf.readUInt16LE(p + 10); const crc = buf.readUInt32LE(p + 16); const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28); const xlen = buf.readUInt16LE(p + 30); const clen = buf.readUInt16LE(p + 32); const lo = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    const start = lo + 30 + buf.readUInt16LE(lo + 26) + buf.readUInt16LE(lo + 28);
    const raw = buf.subarray(start, start + csize);
    const data = method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw);
    if (zlib.crc32(data) !== crc) throw new Error(`CRC mismatch for ${name}`);
    if (name.startsWith('/') || name.includes('..')) throw new Error(`Unsafe path ${name}`);
    out.push({ name, data });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}
