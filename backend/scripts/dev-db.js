// Starts a real PostgreSQL server for local development, no installation needed
// (uses the embedded-postgres npm package). Data persists in backend/.pgdata.
// Skip this and set DATABASE_URL yourself if you already run PostgreSQL.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, '.pgdata');
const port = Number(process.env.PGPORT ?? 5433);
const database = 'collaborative_kanban';

const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port, persistent: true });

const fresh = !fs.existsSync(path.join(dataDir, 'PG_VERSION'));
if (fresh) await pg.initialise();
await pg.start();
if (fresh) await pg.createDatabase(database);

console.log(`\nPostgreSQL is running on port ${port}`);
console.log(`DATABASE_URL=postgres://postgres:postgres@localhost:${port}/${database}\n`);

const stop = async () => {
  await pg.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
