import pg from 'pg';
import { env } from './env.js';

// DATE columns are plain calendar dates; do not let the driver shift them by timezone.
pg.types.setTypeParser(1082, (value) => value);

let pool = null;
let rlsActive = false;

export async function initDatabase() {
  if (pool) return;
  pool = new pg.Pool({
    connectionString: env.databaseUrl,
    max: env.poolMax,
    ssl: env.databaseSsl ? { rejectUnauthorized: false } : undefined,
  });
  pool.on('error', (err) => console.error('[db] idle client error', err.message));
  await pool.query('SELECT 1');
  rlsActive = env.enableRls ? await probeRls() : false;
  console.log(`[db] connected (row level security ${rlsActive ? 'ACTIVE' : 'inactive'})`);
}

// The tenant role only exists when migration 002 could create it.
async function probeRls() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE kanban_app');
    await client.query('ROLLBACK');
    return true;
  } catch {
    await client.query('ROLLBACK').catch(() => {});
    return false;
  } finally {
    client.release();
  }
}

export async function closeDatabase() {
  if (pool) await pool.end();
  pool = null;
}

export const isRlsActive = () => rlsActive;
export const getPool = () => pool;

/** Un-scoped query on the owner connection. Only for identity, membership and organization data. */
export const query = (text, params) => pool.query(text, params);

async function runTx(setup, fn) {
  for (let attempt = 1; ; attempt++) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await setup(client);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      // 40P01 = deadlock detected, 40001 = serialization failure: both are safe to retry.
      if ((err.code === '40P01' || err.code === '40001') && attempt < 3) continue;
      throw err;
    } finally {
      client.release();
    }
  }
}

/** Transaction on the owner connection (organization, tenant and membership management). */
export const tx = (fn) => runTx(async () => {}, fn);

/**
 * Transaction bound to ONE tenant. Inside it the connection runs as the restricted
 * kanban_app role and `app.tenant_id` is set, so PostgreSQL row level security hides
 * every other tenant's rows even if a query forgets its tenant filter.
 */
export const tenantTx = (tenantId, fn) =>
  runTx(async (client) => {
    if (rlsActive) await client.query('SET LOCAL ROLE kanban_app');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
  }, fn);
