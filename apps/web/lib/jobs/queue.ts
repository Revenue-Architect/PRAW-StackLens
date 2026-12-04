// Background jobs on pg-boss (same Postgres). Tests swap the runner to execute inline.
import { PgBoss } from 'pg-boss';
import { env } from '../env';

export const SCAN_QUEUE = 'connector-scan';
type Runner = (queue: string, data: Record<string, unknown>) => Promise<void>;
type Handler = (data: Record<string, unknown>) => Promise<void>;

const g = globalThis as unknown as { __slBoss?: Promise<PgBoss>; __slRunner?: Runner; __slHandlers?: Map<string, Handler> };
const handlers = (g.__slHandlers ??= new Map());

export function registerJobHandler(queue: string, h: Handler) { handlers.set(queue, h); }

async function boss(): Promise<PgBoss> {
  if (!g.__slBoss) {
    g.__slBoss = (async () => {
      const b = new PgBoss({ connectionString: env().DATABASE_URL, schema: 'pgboss' });
      b.on('error', (e) => console.error('[jobs]', e.message));
      await b.start();
      await b.createQueue(SCAN_QUEUE);
      return b;
    })();
  }
  return g.__slBoss;
}

/** Test hook: run jobs inline (or capture them) instead of through pg-boss. */
export function setJobRunner(r: Runner | null) { g.__slRunner = r ?? undefined; }
export const runInline: Runner = async (queue, data) => { await handlers.get(queue)?.(data); };

export async function enqueue(queue: string, data: Record<string, unknown>) {
  if (g.__slRunner) return g.__slRunner(queue, data);
  await (await boss()).send(queue, data, { retryLimit: 2, retryDelay: 30, expireInSeconds: 15 * 60 });
}

/** Starts in-process workers (called from instrumentation.ts in the Node runtime). */
export async function startWorkers() {
  if (env().JOBS_IN_PROCESS === 'off') return;
  const b = await boss();
  await b.work<Record<string, unknown>>(SCAN_QUEUE, async (jobs) => {
    for (const j of jobs) await handlers.get(SCAN_QUEUE)?.(j.data);
  });
}
