// Single-use upload links and the streaming upload endpoint. Raw files live only in a temp file,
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

export const UPLOAD_TTL_MS = 15 * 60 * 1000;
export const UPLOAD_DIR = path.join(os.tmpdir(), 'stacklens-uploads');

export async function createUploadLink(ctx: MemberContext, auditRunId: string) {
  await requireRun(ctx, auditRunId);
  const token = randomToken();
  const expiresAt = new Date(Date.now() + UPLOAD_TTL_MS);
  await db().insert(schema.uploadTokens).values({ tokenHash: sha256Hex(token), workspaceId: ctx.workspaceId, memberId: ctx.memberId, auditRunId, purpose: 'automation_history_csv', expiresAt });
  return {
    upload_url: `${env().PUBLIC_BASE_URL}/upload?t=${encodeURIComponent(token)}`,
    expires_at: expiresAt.toISOString(),
    accepted_formats: ['csv'],
    privacy_note: 'The file is read once and deleted right away. Only automation names, run and failure counts are kept.',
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
