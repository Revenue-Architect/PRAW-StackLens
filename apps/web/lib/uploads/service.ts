// Single-use upload links and the streaming upload endpoint. Raw archives live only in a temp file,
// deleted in `finally` whether analysis succeeds or not.
import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { randomToken, sha256Hex } from '../db/crypto';
import { env } from '../env';
import type { MemberContext } from '../audit/members';
import { requireRun } from '../audit/runs';
import { loadCatalog, upsertTool, upsertWorkflow, workflowKey } from '../audit/stack';
import { refreshScores } from '../interview/service';
import { analyzeExport, ExportFormatError } from '../scanners/chatgpt-export';

const NOT_EXPORT = 'That file is not a ChatGPT export. Upload the ZIP from ChatGPT Settings > Data controls > Export data.';
export const UPLOAD_TTL_MS = 15 * 60 * 1000;
export const UPLOAD_DIR = path.join(os.tmpdir(), 'stacklens-uploads');
export type Purpose = 'chatgpt_export' | 'automation_history_csv';

export async function createUploadLink(ctx: MemberContext, auditRunId: string, purpose: Purpose) {
  await requireRun(ctx, auditRunId);
  const token = randomToken();
  const expiresAt = new Date(Date.now() + UPLOAD_TTL_MS);
  await db().insert(schema.uploadTokens).values({ tokenHash: sha256Hex(token), workspaceId: ctx.workspaceId, memberId: ctx.memberId, auditRunId, purpose, expiresAt });
  return {
    upload_url: `${env().PUBLIC_BASE_URL}/upload?t=${encodeURIComponent(token)}`,
    expires_at: expiresAt.toISOString(),
    accepted_formats: purpose === 'chatgpt_export' ? ['zip', 'json'] : ['csv'],
    privacy_note: purpose === 'chatgpt_export'
      ? 'The file is read once as a stream and deleted right away. Only counts of repeated requests and tools mentioned are kept, never message text.'
      : 'The file is read once and deleted right away. Only automation names, run and failure counts are kept.',
  };
}

/** Looks a token up without spending it (for rendering the upload page). */
export async function peekUploadToken(token: string) {
  const [row] = await db().select().from(schema.uploadTokens).where(eq(schema.uploadTokens.tokenHash, sha256Hex(token)));
  if (!row || row.usedAt || row.expiresAt.getTime() < Date.now()) return null;
  return row;
}

/** Spends a token atomically; a second use, or use after 15 minutes, gets null. */
export async function consumeUploadToken(token: string) {
  const [row] = await db().update(schema.uploadTokens).set({ usedAt: new Date() })
    .where(and(eq(schema.uploadTokens.tokenHash, sha256Hex(token)), isNull(schema.uploadTokens.usedAt), gt(schema.uploadTokens.expiresAt, new Date())))
    .returning();
  return row ?? null;
}

export class UploadError extends Error { constructor(public status: number, message: string) { super(message); } }

/** Streams the request body to a temp file with a size cap; never buffers the whole upload in memory. */
export async function spoolToTemp(body: ReadableStream<Uint8Array> | null, maxBytes = env().UPLOAD_MAX_MB * 1024 * 1024): Promise<string> {
  if (!body) throw new UploadError(400, 'No file was sent.');
  await mkdir(UPLOAD_DIR, { recursive: true, mode: 0o700 });
  const file = path.join(UPLOAD_DIR, `${randomToken(12)}.upload`);
  let size = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _e, cb) { size += chunk.length; if (size > maxBytes) cb(new UploadError(413, `The file is larger than ${env().UPLOAD_MAX_MB} MB.`)); else cb(null, chunk); },
  });
  try {
    await pipeline(Readable.fromWeb(body as any), limit, createWriteStream(file, { mode: 0o600 }));
  } catch (e) {
    await rm(file, { force: true });
    throw e;
  }
  return file;
}

export async function processChatGptExport(row: { workspaceId: string; memberId: string; auditRunId: string }, file: string) {
  try {
    const catalog = await loadCatalog();
    let a: Awaited<ReturnType<typeof analyzeExport>>;
    try {
      a = await analyzeExport(file, catalog.map((c) => ({ slug: c.slug, name: c.name, category: c.category, vendorDomains: c.vendorDomains })));
    } catch (e) {
      // Disk and system errors are ours; anything else while parsing means the file is not an export.
      if (/^E[A-Z]+$/.test(String((e as NodeJS.ErrnoException)?.code ?? ''))) throw e;
      throw new UploadError(422, e instanceof ExportFormatError ? e.message : NOT_EXPORT);
    }
    const base = { auditRunId: row.auditRunId, memberId: row.memberId };
    await db().transaction(async (tx) => {
      for (const t of a.tools) {
        const c = catalog.find((x) => x.slug === t.slug)!;
        await upsertTool(tx, { ...base, slug: t.slug, displayName: c.name, category: c.category, sourceHost: 'chatgpt_export', confidence: 0.75,
          evidence: { [`chatgpt_export:${row.memberId}`]: { mentions: t.mentions, conversations: t.conversations, last_mentioned: t.lastSeen, possibly_abandoned: t.abandonedCandidate } } });
      }
      for (const c of a.clusters) {
        const freq = c.perWeek >= 4 ? 'daily' : c.perWeek >= 0.9 ? 'weekly' : c.perWeek >= 0.45 ? 'biweekly' : 'monthly';
        await upsertWorkflow(tx, { ...base, key: workflowKey(c.signature), title: c.title, trigger: 'Repeated request to ChatGPT', tools: c.tools,
          sourceHost: 'chatgpt_export', confidence: Math.min(0.85, 0.5 + c.distinctWeeks * 0.05),
          evidence: `ChatGPT history: asked ${c.count} times over ${c.distinctWeeks} weeks (${c.firstSeen} to ${c.lastSeen})`, frequency: freq });
      }
    });
    const [run] = await db().select().from(schema.auditRuns).where(eq(schema.auditRuns.id, row.auditRunId));
    const scores = await refreshScores(db(), run);
    return { conversations: a.conversations, months: a.months, tools_found: a.tools.length, workflows_found: a.clusters.length, confidence_scores: scores,
      possibly_abandoned: a.tools.filter((t) => t.abandonedCandidate).map((t) => t.slug) };
  } finally {
    await rm(file, { force: true });
  }
}
