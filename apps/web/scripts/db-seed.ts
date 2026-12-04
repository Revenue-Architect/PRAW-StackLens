import pg from 'pg';
import { seedCatalog } from '../lib/db/migrate';

const url = process.env.DATABASE_URL;
if (!url) { console.error('DATABASE_URL is required'); process.exit(1); }
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const n = await seedCatalog(client);
  const { rows } = await client.query('select count(*)::int as n from integration_catalog');
  console.log(`Seeded ${n} catalog entries (${rows[0].n} in table).`);
} finally { await client.end(); }
