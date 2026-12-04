import { readdir } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, schema } from '../../lib/db/client';
import { sha256Hex } from '../../lib/db/crypto';
import { handleUploadPage, handleUploadPost } from '../../lib/uploads/routes';
import { spoolToTemp, UPLOAD_DIR, UploadError } from '../../lib/uploads/service';
import { call, mcpClient, newUser } from '../helpers';

const listTemp = async () => (await readdir(UPLOAD_DIR).catch(() => [] as string[])).filter((f) => f.endsWith('.upload'));
const post = (t: string, body: BodyInit) => handleUploadPost(new Request(`http://localhost:3000/api/uploads?t=${encodeURIComponent(t)}`, { method: 'POST', body, duplex: 'half' } as any));

async function setup() {
  const u = await newUser('up');
  const c = await mcpClient(u.token);
  const runId = (await call(c, 'start_or_resume_audit', { host_agent: 'chatgpt' })).structuredContent.audit_run_id;
  const link = async () => {
    const r = await call(c, 'get_export_upload_link', { audit_run_id: runId });
    expect(r.structuredContent.accepted_formats).toEqual(['csv']);
    return new URL(r.structuredContent.upload_url).searchParams.get('t')!;
  };
  return { link };
}

describe('automation history upload', () => {
  it('reads a CSV once and deletes the file', async () => {
    const { link } = await setup();
    const t = await link();
    const before = await listTemp();
    const page = await handleUploadPage(new Request(`http://localhost:3000/upload?t=${t}`));
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toMatch(/script-src 'nonce-/);

    const res = await post(t, `Zap ID,Zap Name,Status,Date\nz1,Invoice reminders,success,${new Date().toISOString()}\n`);
    expect(res.status).toBe(200);
    expect(await listTemp()).toEqual(before);

    // Single use: the page and the endpoint both refuse a spent link.
    expect((await post(t, 'x')).status).toBe(410);
    expect((await handleUploadPage(new Request(`http://localhost:3000/upload?t=${t}`))).status).toBe(410);
  });

  it('refuses expired links and other files, leaving no temp files', async () => {
    const { link } = await setup();
    const t = await link();
    await db().update(schema.uploadTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.uploadTokens.tokenHash, sha256Hex(t)));
    expect((await post(t, 'Zap ID')).status).toBe(410);

    const before = await listTemp();
    expect((await post(await link(), '{"hello": 1}')).status).toBe(422);
    expect(await listTemp()).toEqual(before);
  });

  it('stops spooling at the size cap', async () => {
    const before = await listTemp();
    const big = new Blob([new Uint8Array(64 * 1024)]).stream();
    await expect(spoolToTemp(big as any, 1024)).rejects.toBeInstanceOf(UploadError);
    expect(await listTemp()).toEqual(before);
  });
});
