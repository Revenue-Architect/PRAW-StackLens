// POST /api/uploads?t=... for purpose automation_history_csv.
import { rm } from 'node:fs/promises';
import { sql } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { automationStatus } from '../scanners/automations';
import { consumeUploadToken, spoolToTemp, UploadError } from './service';
import { CsvFormatError, parseZapierHistory } from './automation-csv';

const json = (status: number, body: unknown) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export async function processAutomationCsvUpload(req: Request, t: string): Promise<Response> {
  const row = await consumeUploadToken(t);
  if (!row) return json(410, { error: 'This upload link was already used.' });
  let file: string | undefined;
  try {
    file = await spoolToTemp(req.body);
    const zaps = await parseZapierHistory(file);
    await db().transaction(async (tx) => {
      for (const z of zaps) {
        // Rows already found over the Zapier API (same id) get run counts; unknown Zaps are added from the file.
        const status = automationStatus(true, z.runs30d, z.failedRuns30d);
        await tx.insert(schema.automationInventory).values({ auditRunId: row.auditRunId, platformSlug: 'zapier', externalId: z.externalId, name: z.name.slice(0, 200),
          status, runs30d: z.runs30d, failedRuns30d: z.failedRuns30d, lastRunAt: z.lastRunAt, ownerMemberId: row.memberId, source: 'history_upload' })
          .onConflictDoUpdate({
            target: [schema.automationInventory.auditRunId, schema.automationInventory.platformSlug, schema.automationInventory.externalId],
            set: { runs30d: z.runs30d, failedRuns30d: z.failedRuns30d, lastRunAt: z.lastRunAt, updatedAt: new Date(),
              status: sql`case when ${schema.automationInventory.status} = 'paused' then 'paused' else ${status} end` },
          });
      }
    });
    const failing = zaps.filter((z) => automationStatus(true, z.runs30d, z.failedRuns30d) === 'erroring').length;
    return json(200, { zaps: zaps.length, runs: zaps.reduce((n, z) => n + z.runs30d, 0), failing,
      summary: `Read ${zaps.length} Zaps from the last 30 days${failing ? `; ${failing} fail more than 5% of the time` : ''}. Go back to ChatGPT.` });
  } catch (e) {
    if (e instanceof CsvFormatError) return json(422, { error: e.message });
    if (e instanceof UploadError) return json(e.status, { error: e.message });
    console.error('[upload csv]', e);
    return json(500, { error: 'Something went wrong reading that file.' });
  } finally {
    if (file) await rm(file, { force: true });
  }
}
