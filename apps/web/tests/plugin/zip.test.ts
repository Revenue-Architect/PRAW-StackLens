// M7: the ChatGPT plugin ZIP builder accepts the real plugin and rejects what public directory review rejects.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';

const repo = path.resolve(import.meta.dirname, '../../../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-zip-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

function build(args: string[]) {
  const r = spawnSync(process.execPath, ['--no-warnings', 'scripts/build-chatgpt-zip.mts', ...args], { cwd: repo, encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}
function copyPlugin(name: string, mutate: (dir: string) => void) {
  const dir = path.join(tmp, name);
  fs.cpSync(path.join(repo, 'plugin-chatgpt'), dir, { recursive: true });
  mutate(dir);
  return dir;
}
function entries(file: string) {
  const buf = fs.readFileSync(file);
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let p = buf.readUInt32LE(eocd + 16);
  const out: Record<string, Buffer> = {};
  for (let i = 0; i < buf.readUInt16LE(eocd + 10); i++) {
    const nlen = buf.readUInt16LE(p + 28); const lo = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    const start = lo + 30 + buf.readUInt16LE(lo + 26) + buf.readUInt16LE(lo + 28);
    const raw = buf.subarray(start, start + buf.readUInt32LE(p + 20));
    out[name] = buf.readUInt16LE(p + 10) === 8 ? zlib.inflateRawSync(raw) : raw;
    p += 46 + nlen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return out;
}
const edit = (dir: string, file: string, fn: (j: any) => void) => {
  const f = path.join(dir, file); const j = JSON.parse(fs.readFileSync(f, 'utf8')); fn(j); fs.writeFileSync(f, JSON.stringify(j));
};

describe('ChatGPT plugin ZIP builder', () => {
  it('builds the real plugin with plugin.json at the root, reproducibly, and writes --mcp-url into mcp.json', () => {
    const a = path.join(tmp, 'a.zip'); const b = path.join(tmp, 'b.zip');
    const r = build([`--out=${a}`, '--mcp-url=https://stacklens.example.com/mcp']);
    expect(r.code, r.out).toBe(0);
    expect(build([`--out=${b}`, '--mcp-url=https://stacklens.example.com/mcp']).code).toBe(0);
    expect(fs.readFileSync(a).equals(fs.readFileSync(b))).toBe(true);
    const z = entries(a);
    expect(Object.keys(z)[0]).toBe('plugin.json');
    expect(Object.keys(z)).toEqual(expect.arrayContaining(['mcp.json', 'assets/logo.png', 'skills/workspace-audit/SKILL.md']));
    expect(JSON.parse(z['mcp.json'].toString()).mcpServers.stacklens.url).toBe('https://stacklens.example.com/mcp');
    expect(Object.keys(z).some((n) => n.split('/').some((s) => s.startsWith('.')))).toBe(false);
  });

  it('--release accepts the real plugin and refuses placeholder URLs', () => {
    const ok = build(['--release', `--out=${path.join(tmp, 'ok.zip')}`]);
    expect(ok.code, ok.out).toBe(0);
    const dir = copyPlugin('placeholder', (d) => edit(d, 'plugin.json', (j) => { j.extensions['com.openai'].review.demo_recording_url = 'https://yourdomain.com/demo.mp4'; }));
    const r = build(['--release', `--src=${dir}`, `--out=${path.join(tmp, 'r.zip')}`]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/Placeholder URL in plugin\.json/);
  });

  it('reports the example MCP URL from the release command even when supplied as an override', () => {
    const r = build(['--release', '--mcp-url=https://api.example.com/mcp', `--out=${path.join(tmp, 'example.zip')}`]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('Server stacklens url is still a placeholder (https://api.example.com/mcp)');
  });

  const bad: [string, (d: string) => void, RegExp][] = [
    ['hooks directory', (d) => { fs.mkdirSync(path.join(d, 'hooks')); fs.writeFileSync(path.join(d, 'hooks', 'x.sh'), 'echo'); }, /hooks\/ directory/],
    ['hooks.json', (d) => fs.writeFileSync(path.join(d, 'hooks.json'), '{}'), /hooks\.json/],
    ['app definition', (d) => fs.writeFileSync(path.join(d, 'panel.app.json'), '{}'), /App definition/],
    ['headers', (d) => edit(d, 'mcp.json', (j) => { j.mcpServers.stacklens.headers = { 'X-Key': 'k' }; }), /must not declare headers/],
    ['two servers', (d) => edit(d, 'mcp.json', (j) => { j.mcpServers.other = { ...j.mcpServers.stacklens }; }), /exactly one server/],
    ['http url', (d) => edit(d, 'mcp.json', (j) => { j.mcpServers.stacklens.url = 'http://api.example.com/mcp'; }), /must be HTTPS/],
    ['sse transport', (d) => edit(d, 'mcp.json', (j) => { j.mcpServers.stacklens.type = 'sse'; }), /streamable-http/],
    ['secret in a skill', (d) => fs.appendFileSync(path.join(d, 'skills/workspace-audit/SKILL.md'), '\nkey sk-abcdefghijklmnopqrstuvwx\n'), /Possible secret/],
    ['apps in plugin.json', (d) => edit(d, 'plugin.json', (j) => { j.apps = './panel.app.json'; }), /apps/],
    ['missing logo', (d) => fs.rmSync(path.join(d, 'assets/logo.png')), /not in the archive/],
  ];
  it.each(bad)('rejects %s', (name, mutate, msg) => {
    const dir = copyPlugin(name.replace(/\W+/g, '-'), mutate);
    const out = path.join(tmp, `${name.replace(/\W+/g, '-')}.zip`);
    const r = build([`--src=${dir}`, `--out=${out}`]);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(msg);
    expect(fs.existsSync(out)).toBe(false);
  });
});
