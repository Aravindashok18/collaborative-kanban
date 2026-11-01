import { tenantTx } from '../config/database.js';
import { publish } from '../sockets/publisher.js';

/**
 * Runs `fn(client, emit)` inside a tenant-scoped transaction. Events queued with
 * emit() are broadcast ONLY after the transaction has committed, so clients never
 * see a change that was later rolled back, and the database is always the source of truth.
 */
export async function inTenant(ctx, fn) {
  const events = [];
  const emit = (event, payload) => events.push([event, payload]);
  const result = await tenantTx(ctx.tenantId, (client) => fn(client, emit));
  for (const [event, payload] of events) publish(ctx.tenantId, event, payload);
  return result;
}
