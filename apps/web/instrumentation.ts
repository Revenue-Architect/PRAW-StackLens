// Starts background job workers once per Node server process.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  await import('./lib/scanners/scan-service');
  const { startWorkers } = await import('./lib/jobs/queue');
  await startWorkers().catch((e) => console.error('[jobs] worker start failed', e));
}
