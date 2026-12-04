import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';

const vars = JSON.parse(readFileSync(path.join(os.tmpdir(), 'stacklens-test-env.json'), 'utf8')) as Record<string, string>;
Object.assign(process.env, vars);

afterAll(async () => {
  const { closeDb } = await import('../lib/db/client');
  await closeDb();
});
