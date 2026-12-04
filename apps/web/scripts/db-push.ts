import pg from 'pg';
import { pushSchema } from '../lib/db/migrate';

const url = process.env.DATABASE_URL;
if (!url) { console.error('DATABASE_URL is required'); process.exit(1); }
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const r = await pushSchema(client);
  console.log(r === 'applied' ? 'Schema applied.' : 'Schema already up to date.');
} finally { await client.end(); }
