import { conflict, notFound } from '../lib/errors.js';
import { mapBoard, mapColumn, mapTask, TASK_SELECT } from '../lib/mappers.js';
import { assertCan } from '../lib/permissions.js';
import { inTenant } from '../lib/unitOfWork.js';
import { record } from './activity.service.js';

export const DEFAULT_COLUMNS = ['To Do', 'In Progress', 'Testing', 'Done'];

const BOARD_WITH_COUNT = `
  SELECT b.*, (SELECT count(*)::int FROM tasks t WHERE t.board_id = b.id AND t.deleted_at IS NULL) AS task_count
    FROM boards b`;

export async function listBoards(ctx) {
  return inTenant(ctx, async (c) => {
    const { rows } = await c.query(`${BOARD_WITH_COUNT} WHERE b.tenant_id = $1 ORDER BY b.created_at, b.id`, [ctx.tenantId]);
    return rows.map(mapBoard);
  });
}

export async function createBoard(ctx, { name, description = '', columns }) {
  assertCan(ctx.role, 'board:create');
  const names = columns?.length ? columns : DEFAULT_COLUMNS;
  return inTenant(ctx, async (c, emit) => {
    const { rows } = await c.query(
      `INSERT INTO boards (organization_id, tenant_id, name, description, created_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [ctx.organizationId, ctx.tenantId, name.trim(), description, ctx.user.id],
    );
    const board = rows[0];
    const cols = [];
    for (const [i, colName] of names.entries()) {
      const r = await c.query(
        'INSERT INTO columns (board_id, tenant_id, name, position) VALUES ($1, $2, $3, $4) RETURNING *',
        [board.id, ctx.tenantId, colName.trim(), i + 1],
      );
      cols.push(mapColumn(r.rows[0]));
    }
    const payload = { ...mapBoard({ ...board, task_count: 0 }), columns: cols };
    await record(c, ctx, { entityType: 'board', entityId: board.id, boardId: board.id, action: 'created', details: { name: board.name } }, emit);
    emit('board:created', { board: payload, actor: ctx.user });
    return payload;
  });
}

export async function getBoard(ctx, boardId) {
  return inTenant(ctx, async (c) => {
    const { rows } = await c.query(`${BOARD_WITH_COUNT} WHERE b.id = $1 AND b.tenant_id = $2`, [boardId, ctx.tenantId]);
    if (!rows[0]) throw notFound('Board not found');
    return mapBoard(rows[0]);
  });
}

export async function updateBoard(ctx, boardId, { name, description }) {
  assertCan(ctx.role, 'board:update');
  return inTenant(ctx, async (c, emit) => {
    const { rows } = await c.query(
      `UPDATE boards SET name = COALESCE($3, name), description = COALESCE($4, description), updated_at = now()
        WHERE id = $1 AND tenant_id = $2 RETURNING *`,
      [boardId, ctx.tenantId, name?.trim() ?? null, description ?? null],
    );
    if (!rows[0]) throw notFound('Board not found');
    const board = mapBoard(rows[0]);
    await record(c, ctx, { entityType: 'board', entityId: boardId, boardId, action: 'updated', details: { name: board.name } }, emit);
    emit('board:updated', { board, actor: ctx.user });
    return board;
  });
}

export async function deleteBoard(ctx, boardId) {
  assertCan(ctx.role, 'board:delete');
  return inTenant(ctx, async (c, emit) => {
    const { rows } = await c.query('DELETE FROM boards WHERE id = $1 AND tenant_id = $2 RETURNING name', [boardId, ctx.tenantId]);
    if (!rows[0]) throw notFound('Board not found');
    await record(c, ctx, { entityType: 'board', entityId: boardId, boardId, action: 'deleted', details: { name: rows[0].name } }, emit);
    emit('board:deleted', { boardId, actor: ctx.user });
  });
}

/** Everything the Kanban view needs in one round trip; also used to resync after a reconnect. */
export async function boardSnapshot(ctx, boardId) {
  return inTenant(ctx, async (c) => {
    const boardRes = await c.query(`${BOARD_WITH_COUNT} WHERE b.id = $1 AND b.tenant_id = $2`, [boardId, ctx.tenantId]);
    if (!boardRes.rows[0]) throw notFound('Board not found');
    const cols = await c.query('SELECT * FROM columns WHERE board_id = $1 AND tenant_id = $2 ORDER BY position, id', [boardId, ctx.tenantId]);
    const tasks = await c.query(
      `${TASK_SELECT} WHERE t.board_id = $1 AND t.tenant_id = $2 AND t.deleted_at IS NULL ORDER BY t.position, t.id`,
      [boardId, ctx.tenantId],
    );
    return {
      board: mapBoard(boardRes.rows[0]),
      columns: cols.rows.map(mapColumn),
      tasks: tasks.rows.map(mapTask),
      serverTime: new Date().toISOString(),
    };
  });
}

// ---- columns -------------------------------------------------------------

export async function listColumns(ctx, boardId) {
  return inTenant(ctx, async (c) => {
    const board = await c.query('SELECT 1 FROM boards WHERE id = $1 AND tenant_id = $2', [boardId, ctx.tenantId]);
    if (!board.rows[0]) throw notFound('Board not found');
    const { rows } = await c.query('SELECT * FROM columns WHERE board_id = $1 AND tenant_id = $2 ORDER BY position, id', [boardId, ctx.tenantId]);
    return rows.map(mapColumn);
  });
}

async function renumberColumns(c, ctx, boardId, orderedIds) {
  for (const [i, id] of orderedIds.entries()) {
    await c.query('UPDATE columns SET position = $3 WHERE id = $1 AND tenant_id = $2', [id, ctx.tenantId, i + 1]);
  }
  const { rows } = await c.query('SELECT * FROM columns WHERE board_id = $1 AND tenant_id = $2 ORDER BY position, id', [boardId, ctx.tenantId]);
  return rows.map(mapColumn);
}

export async function createColumn(ctx, { boardId, name, position }) {
  assertCan(ctx.role, 'column:manage');
  return inTenant(ctx, async (c, emit) => {
    // serialise column edits on this board
    const board = await c.query('SELECT id FROM boards WHERE id = $1 AND tenant_id = $2 FOR UPDATE', [boardId, ctx.tenantId]);
    if (!board.rows[0]) throw notFound('Board not found');
    const existing = await c.query('SELECT id FROM columns WHERE board_id = $1 AND tenant_id = $2 ORDER BY position, id', [boardId, ctx.tenantId]);
    const ids = existing.rows.map((r) => r.id);
    const ins = await c.query(
      'INSERT INTO columns (board_id, tenant_id, name, position) VALUES ($1, $2, $3, $4) RETURNING *',
      [boardId, ctx.tenantId, name.trim(), ids.length + 1],
    );
    const newId = ins.rows[0].id;
    const at = position === undefined ? ids.length : Math.min(Math.max(position - 1, 0), ids.length);
    ids.splice(at, 0, newId);
    const columns = await renumberColumns(c, ctx, boardId, ids);
    await record(c, ctx, { entityType: 'column', entityId: newId, boardId, action: 'created', details: { name: name.trim() } }, emit);
    emit('column:created', { boardId, columns, columnId: newId, actor: ctx.user });
    return columns.find((col) => col.id === newId);
  });
}

export async function updateColumn(ctx, columnId, { name, position }) {
  assertCan(ctx.role, 'column:manage');
  return inTenant(ctx, async (c, emit) => {
    const found = await c.query('SELECT * FROM columns WHERE id = $1 AND tenant_id = $2 FOR UPDATE', [columnId, ctx.tenantId]);
    const col = found.rows[0];
    if (!col) throw notFound('Column not found');
    if (name !== undefined) await c.query('UPDATE columns SET name = $2 WHERE id = $1', [columnId, name.trim()]);
    if (position !== undefined) {
      const siblings = await c.query('SELECT id FROM columns WHERE board_id = $1 AND tenant_id = $2 ORDER BY position, id', [col.board_id, ctx.tenantId]);
      const ids = siblings.rows.map((r) => r.id).filter((id) => id !== columnId);
      ids.splice(Math.min(Math.max(position - 1, 0), ids.length), 0, columnId);
      await renumberColumns(c, ctx, col.board_id, ids);
    }
    const { rows } = await c.query('SELECT * FROM columns WHERE board_id = $1 AND tenant_id = $2 ORDER BY position, id', [col.board_id, ctx.tenantId]);
    const columns = rows.map(mapColumn);
    await record(
      c,
      ctx,
      { entityType: 'column', entityId: columnId, boardId: col.board_id, action: 'updated', details: { name: name?.trim() ?? col.name, from: col.name } },
      emit,
    );
    emit('column:updated', { boardId: col.board_id, columns, columnId, actor: ctx.user });
    return columns.find((x) => x.id === columnId);
  });
}

export async function deleteColumn(ctx, columnId) {
  assertCan(ctx.role, 'column:manage');
  return inTenant(ctx, async (c, emit) => {
    const found = await c.query('SELECT * FROM columns WHERE id = $1 AND tenant_id = $2 FOR UPDATE', [columnId, ctx.tenantId]);
    const col = found.rows[0];
    if (!col) throw notFound('Column not found');
    const live = await c.query('SELECT count(*)::int AS n FROM tasks WHERE column_id = $1 AND deleted_at IS NULL', [columnId]);
    if (live.rows[0].n > 0) throw conflict('Move or delete the tasks in this column first', 'COLUMN_NOT_EMPTY');
    await c.query('DELETE FROM columns WHERE id = $1', [columnId]);
    const rest = await c.query('SELECT id FROM columns WHERE board_id = $1 AND tenant_id = $2 ORDER BY position, id', [col.board_id, ctx.tenantId]);
    const columns = await renumberColumns(c, ctx, col.board_id, rest.rows.map((r) => r.id));
    await record(c, ctx, { entityType: 'column', entityId: columnId, boardId: col.board_id, action: 'deleted', details: { name: col.name } }, emit);
    emit('column:deleted', { boardId: col.board_id, columnId, columns, actor: ctx.user });
  });
}
