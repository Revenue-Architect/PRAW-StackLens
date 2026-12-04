import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Readable } from 'node:stream';
import { createReadStream } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, schema } from '../../lib/db/client';
import { sha256Hex } from '../../lib/db/crypto';
import { handleUploadPage, handleUploadPost } from '../../lib/uploads/routes';
import { spoolToTemp, UPLOAD_DIR, UploadError } from '../../lib/uploads/service';
import { call, mcpClient, newUser } from '../helpers';
import { writeExportZip } from './export-fixture';

const run = promisify(execFile);
const listTemp = async () => (await readdir(UPLOAD_DIR).catch(() => [] as string[])).filter((f) => f.endsWith('.upload'));
const post = (t: string, body: BodyInit) => handleUploadPost(new Request(`http://localhost:3000/api/uploads?t=${encodeURIComponent(t)}`, { method: 'POST', body, duplex: 'half' } as any));
const fileBody = (f: string) => Readable.toWeb(createReadStream(f)) as unknown as ReadableStream;

async function setup() {
  const u = await newUser('up');
  const c = await mcpClient(u.token);
  const runId = (await call(c, 'start_or_resume_audit', { host_agent: 'chatgpt' })).structuredContent.audit_run_id;
  const link = async () => {
    const r = await call(c, 'get_export_upload_link', { audit_run_id: runId });
    return new URL(r.structuredContent.upload_url).searchParams.get('t')!;
  };
  return { runId, link };
}

describe('ChatGPT export upload', () => {
  it('reads a ZIP once, keeps only aggregates, and deletes the file', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sl-exp-'));
    const zip = path.join(dir, 'export.zip');
    await writeExportZip(zip, 30);
    const { runId, link } = await setup();
    const t = await link();
    const before = await listTemp();
    const page = await handleUploadPage(new Request(`http://localhost:3000/upload?t=${t}`));
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toMatch(/script-src 'nonce-/);

    const res = await post(t, fileBody(zip));
    const body: any = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ conversations: 30, workflows_found: 3 });
    expect(body.summary).toMatch(/Go back to ChatGPT/);
    expect(await listTemp()).toEqual(before);

    const wfs = await db().select().from(schema.discoveredWorkflows).where(eq(schema.discoveredWorkflows.auditRunId, runId));
    expect(wfs.filter((w) => w.sourceHost === 'chatgpt_export')).toHaveLength(3);
    const tools = await db().select().from(schema.discoveredTools).where(eq(schema.discoveredTools.auditRunId, runId));
    expect(tools.map((x) => x.canonicalSlug)).toEqual(expect.arrayContaining(['quickbooks', 'hubspot', 'slack']));
    expect(JSON.stringify(tools.map((x) => x.evidenceSignals))).not.toMatch(/Draft a follow-up|morning huddle/);

    // Single use: the page and the endpoint both refuse a spent link.
    expect((await post(t, 'x')).status).toBe(410);
    expect((await handleUploadPage(new Request(`http://localhost:3000/upload?t=${t}`))).status).toBe(410);
    await rm(dir, { recursive: true, force: true });
  });

  it('refuses expired links and non-export files, leaving no temp files', async () => {
    const { link } = await setup();
    const t = await link();
    await db().update(schema.uploadTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.uploadTokens.tokenHash, sha256Hex(t)));
    expect((await post(t, '[]')).status).toBe(410);

    const before = await listTemp();
    const bad = await post(await link(), 'this is not json');
    expect(bad.status).toBe(422);
    const notExport = await post(await link(), '{"hello": 1}');
    expect(notExport.status).toBe(422);
    expect(await listTemp()).toEqual(before);
  });

  it('stops spooling at the size cap', async () => {
    const before = await listTemp();
    const big = new Blob([new Uint8Array(64 * 1024)]).stream();
    await expect(spoolToTemp(big as any, 1024)).rejects.toBeInstanceOf(UploadError);
    expect(await listTemp()).toEqual(before);
  });

  it('streams a 20 MB export in under 150 MB of memory', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sl-big-'));
    const zip = path.join(dir, 'big.zip');
    await writeExportZip(zip, 9000, { filler: 2000 });
    const raw = 9000 * 2400;
    expect(raw).toBeGreaterThan(20_000_000);
    const tsx = path.resolve(import.meta.dirname, '../../node_modules/.bin/tsx');
    const { stdout } = await run(tsx, [path.join(import.meta.dirname, 'memory-child.ts'), zip], { cwd: path.resolve(import.meta.dirname, '../..'), maxBuffer: 1 << 20 });
    const r = JSON.parse(stdout);
    expect(r.conversations).toBe(9000);
    expect(r.clusters).toBe(3);
    expect(r.maxRssMb).toBeLessThan(150);
    expect((await stat(zip)).size).toBeGreaterThan(0);
    await rm(dir, { recursive: true, force: true });
  }, 120_000);
});
