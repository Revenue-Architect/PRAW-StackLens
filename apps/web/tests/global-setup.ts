// Creates a fresh test database, applies docs/DATABASE-SCHEMA.sql and seeds the catalog once per run.
import { writeFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { exportJWK, generateKeyPair } from 'jose';
import { pushSchema, seedCatalog } from '../lib/db/migrate';

export const TEST_ENV_FILE = path.join(os.tmpdir(), 'stacklens-test-env.json');

export default async function setup() {
  const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgresql://postgres@/postgres?host=/var/tmp/slpg&port=5544';
  const dbName = `stacklens_test_${process.pid}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`drop database if exists ${dbName}`);
  await admin.query(`create database ${dbName}`);
  await admin.end();

  // Swap the database name (works for socket URLs like postgresql://user@/db?host=/path, which URL() rejects).
  const url = adminUrl.replace(/\/([^/?]*)(\?|$)/, `/${dbName}$2`);
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await pushSchema(c);
  await seedCatalog(c);
  await c.end();

  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = { ...(await exportJWK(privateKey)), alg: 'ES256', kid: randomUUID() };
  writeFileSync(TEST_ENV_FILE, JSON.stringify({
    DATABASE_URL: url, PUBLIC_BASE_URL: 'http://localhost:3000', TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    JWT_SIGNING_KEY: JSON.stringify(jwk), AUTH_MODE: 'dev', OPENAI_APPS_CHALLENGE_TOKEN: 'challenge-token-test',
    GOOGLE_CLIENT_ID: 'g-client', GOOGLE_CLIENT_SECRET: 'g-secret', MICROSOFT_CLIENT_ID: 'm-client', MICROSOFT_CLIENT_SECRET: 'm-secret',
    INTUIT_CLIENT_ID: 'i-client', INTUIT_CLIENT_SECRET: 'i-secret', INTUIT_ENVIRONMENT: 'sandbox', JOBS_IN_PROCESS: 'off',
    HUBSPOT_CLIENT_ID: 'h', HUBSPOT_CLIENT_SECRET: 'h', ZENDESK_CLIENT_ID: 'z', ZENDESK_CLIENT_SECRET: 'z', DOCUSIGN_CLIENT_ID: 'd', DOCUSIGN_CLIENT_SECRET: 'd',
    SALESFORCE_CLIENT_ID: 's', SALESFORCE_CLIENT_SECRET: 's', PIPEDRIVE_CLIENT_ID: 'p', PIPEDRIVE_CLIENT_SECRET: 'p', ZAPIER_CLIENT_ID: 'zp', ZAPIER_CLIENT_SECRET: 'zp',
  }));

  return async () => {
    const a = new pg.Client({ connectionString: adminUrl });
    await a.connect();
    await a.query(`drop database if exists ${dbName} with (force)`);
    await a.end();
  };
}
