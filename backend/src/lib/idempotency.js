import crypto from 'node:crypto';
import { AppError } from './errors.js';

export const hashRequest = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

/**
 * Makes a write safely retryable. The first request with a given key runs `run()` and
 * stores its result in the same transaction; any retry (even a concurrent one, which
 * blocks on the unique key until the first commits) gets the stored result back and
 * performs no second write.
 *
 * Returns { replayed, value }.
 */
export async function withIdempotency(client, { userId, tenantId, key, hash }, run) {
  if (!key) return { replayed: false, value: await run() };

  const inserted = await client.query(
    `INSERT INTO idempotency_keys (user_id, key, tenant_id, request_hash)
     VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, key) DO NOTHING RETURNING key`,
    [userId, key, tenantId, hash],
  );
  if (inserted.rowCount === 0) {
    const { rows } = await client.query(
      'SELECT request_hash, response FROM idempotency_keys WHERE user_id = $1 AND key = $2',
      [userId, key],
    );
    // no visible row: the key was first used for a different tenant
    if (!rows[0] || rows[0].request_hash !== hash || !rows[0].response) {
      throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different request');
    }
    return { replayed: true, value: rows[0].response };
  }

  const value = await run();
  await client.query('UPDATE idempotency_keys SET status = 200, response = $3 WHERE user_id = $1 AND key = $2', [
    userId,
    key,
    JSON.stringify(value),
  ]);
  return { replayed: false, value };
}
