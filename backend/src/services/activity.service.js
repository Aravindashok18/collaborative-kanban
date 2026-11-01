import { inTenant } from '../lib/unitOfWork.js';
import { mapActivity } from '../lib/mappers.js';

/** Appends an audit record inside the caller's transaction and queues the live event. */
export async function record(client, ctx, { entityType, entityId, boardId = null, action, details = {} }, emit) {
  const { rows } = await client.query(
    `INSERT INTO activity_logs (tenant_id, user_id, board_id, entity_type, entity_id, action, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [ctx.tenantId, ctx.user.id, boardId, entityType, entityId, action, JSON.stringify(details)],
  );
  const entry = mapActivity({ ...rows[0], user_name: ctx.user.name });
  emit?.('activity:new', { entry });
  return entry;
}

export async function listActivity(ctx, { boardId, entityId, before, limit }) {
  return inTenant(ctx, async (client) => {
    const params = [ctx.tenantId];
    const where = ['a.tenant_id = $1'];
    if (boardId) where.push(`a.board_id = $${params.push(boardId)}`);
    if (entityId) where.push(`a.entity_id = $${params.push(entityId)}`);
    if (before) where.push(`a.created_at < $${params.push(before)}`);
    params.push(limit);
    const { rows } = await client.query(
      `SELECT a.*, u.name AS user_name
         FROM activity_logs a LEFT JOIN users u ON u.id = a.user_id
        WHERE ${where.join(' AND ')}
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT $${params.length}`,
      params,
    );
    return rows.map(mapActivity);
  });
}
