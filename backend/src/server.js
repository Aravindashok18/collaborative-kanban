import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { closeDatabase, initDatabase, query } from './config/database.js';
import { env } from './config/env.js';
import { runMigrations } from './db/migrate.js';
import { seedDemo } from './db/seed.js';
import { attachRealtime } from './sockets/index.js';

export async function startServer({ port = env.port } = {}) {
  await runMigrations();
  await initDatabase();
  if (env.seedDemo) await seedDemo({ onlyIfEmpty: true });
  // housekeeping: idempotency keys only need to outlive client retries
  await query(`DELETE FROM idempotency_keys WHERE created_at < now() - interval '1 day'`).catch(() => {});

  const app = createApp();
  const server = http.createServer(app);
  const io = attachRealtime(server);
  await new Promise((resolve) => server.listen(port, resolve));
  console.log(`[server] listening on :${server.address().port} (${env.nodeEnv})`);

  const stop = async () => {
    io.close();
    await new Promise((resolve) => server.close(resolve));
    await closeDatabase();
  };
  return { server, io, stop, port: server.address().port };
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  startServer().then(({ stop }) => {
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.on(signal, () => stop().finally(() => process.exit(0)));
    }
  }).catch((err) => {
    console.error('[server] failed to start:', err);
    process.exit(1);
  });
}
