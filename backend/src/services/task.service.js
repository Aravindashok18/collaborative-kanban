import { conflict, gone, notFound, badRequest, forbidden } from '../lib/errors.js';
import { hashRequest, withIdempotency } from '../lib/idempotency.js';
import { mapTask, TASK_SELECT } from '../lib/mappers.js';
import { assertCan, can } from '../lib/permissions.js';
import { inTenant } from '../lib/unitOfWork.js';
import { record } from './activity.service.js';

const POSITION_STEP = 1000;
// Below this gap two neighbours can no longer be split reliably, so the column is renumbered.
const MIN_GAP = 1e-6;

const first = async (client, sql, params) => (await client.query(sql, params)).rows[0] ?? null;

const loadTask = (client, ctx, id, { lock = false } = {}) =>
  first(client, `${TASK_SELECT} WHERE t.id = $1 AND t.tenant_id = $2 ${lock ? 'FOR UPDATE OF t' : ''}`, [id, ctx.tenantId]);

const versionConflict = (row, expectedVersion) =>
  conflict('This task was changed by someone else. Review the latest version.', 'VERSION_CONFLICT', {
    expectedVersion,
    current: mapTask(row),
  });

/** A task that exists in the caller's tenant, is not deleted, and (optionally) matches the expected version. */
async function lockLiveTask(client, ctx, id, expectedVersion) {
  const row = await loadTask(client, ctx, id, { lock: true });
  if (!row) throw notFound('Task not found');
  if (row.deleted_at) throw gone('This task was deleted', 'TASK_DELETED', { current: mapTask(row) });
  if (expectedVersion !== undefined && row.version !== expectedVersion) throw versionConflict(row, expectedVersion);
  return row;
}

async function assertAssignable(client, ctx, assigneeId) {
  if (assigneeId === null || assigneeId === undefined) return;
  if (!can(ctx.role, 'task:assign') && assigneeId !== ctx.user.id) {
    throw forbidden('Members can only assign tasks to themselves', 'ASSIGN_FORBIDDEN');
  }
  // The assignee must hold access to THIS tenant: a tenant membership, or Org Admin of its organization.
  const ok = await first(
    client,
    `SELECT 1 FROM memberships m
       JOIN tenants t ON t.id = $2 AND t.organization_id = m.organization_id
      WHERE m.user_id = $1 AND (m.tenant_id = $2 OR m.tenant_id IS NULL) LIMIT 1`,
    [assigneeId, ctx.tenantId],
  );
  if (!ok) throw badRequest('Assignee is not a member of this tenant', 'INVALID_REFERENCE');
}

const userName = async (client, id) => (id ? (await first(client, 'SELECT name FROM users WHERE id = $1', [id]))?.name ?? null : null);

// ---- reads ---------------------------------------------------------------

export async function listTasks(ctx, { boardId, columnId, assignedTo }) {
  return inTenant(ctx, async (c) => {
    const params = [ctx.tenantId];
    const where = ['t.tenant_id = $1', 't.deleted_at IS NULL'];
    if (boardId) where.push(`t.board_id = $${params.push(boardId)}`);
    if (columnId) where.push(`t.column_id = $${params.push(columnId)}`);
    if (assignedTo) where.push(`t.assigned_to = $${params.push(assignedTo)}`);
    const { rows } = await c.query(`${TASK_SELECT} WHERE ${where.join(' AND ')} ORDER BY t.position, t.id`, params);
    return rows.map(mapTask);
  });
}

export async function getTask(ctx, id) {
  return inTenant(ctx, async (c) => {
    const row = await loadTask(c, ctx, id);
    if (!row) throw notFound('Task not found');
    return mapTask(row);
  });
}

// ---- create --------------------------------------------------------------

export async function createTask(ctx, input, { idempotencyKey } = {}) {
  assertCan(ctx.role, 'task:create');
  return inTenant(ctx, async (c, emit) => {
    const { replayed, value } = await withIdempotency(
      c,
      { userId: ctx.user.id, tenantId: ctx.tenantId, key: idempotencyKey, hash: hashRequest(['create', input]) },
      async () => {
        const board = await first(c, 'SELECT id FROM boards WHERE id = $1 AND tenant_id = $2', [input.boardId, ctx.tenantId]);
        if (!board) throw badRequest('boardId does not match a board in this tenant', 'INVALID_REFERENCE');
        // Locking the column row serialises concurrent inserts/moves into it, so positions stay consistent.
        const column = await first(
          c,
          'SELECT id, name FROM columns WHERE id = $1 AND board_id = $2 AND tenant_id = $3 FOR UPDATE',
          [input.columnId, input.boardId, ctx.tenantId],
        );
        if (!column) throw badRequest('columnId does not belong to this board', 'INVALID_REFERENCE');
        await assertAssignable(c, ctx, input.assignedTo);

        const last = await first(
          c,
          'SELECT max(position) AS p FROM tasks WHERE column_id = $1 AND tenant_id = $2 AND deleted_at IS NULL',
          [input.columnId, ctx.tenantId],
        );
        const position = (last?.p ?? 0) + POSITION_STEP;
        const { rows } = await c.query(
          `INSERT INTO tasks (board_id, column_id, tenant_id, title, description, assigned_to, priority, due_date, labels, position, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
          [
            input.boardId,
            input.columnId,
            ctx.tenantId,
            input.title.trim(),
            input.description ?? '',
            input.assignedTo ?? null,
            input.priority ?? 'medium',
            input.dueDate ?? null,
            input.labels ?? [],
            position,
            ctx.user.id,
          ],
        );
        const task = mapTask(await loadTask(c, ctx, rows[0].id));
        await record(
          c,
          ctx,
          { entityType: 'task', entityId: task.id, boardId: task.boardId, action: 'created', details: { title: task.title, column: { id: column.id, name: column.name } } },
          emit,
        );
        emit('task:created', { task, actor: ctx.user });
        return task;
      },
    );
    return { task: value, replayed };
  });
}

// ---- update --------------------------------------------------------------

const FIELD_COLUMNS = {
  title: 'title',
  description: 'description',
  assignedTo: 'assigned_to',
  priority: 'priority',
  dueDate: 'due_date',
  labels: 'labels',
};

const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const clip = (s) => (typeof s === 'string' && s.length > 140 ? `${s.slice(0, 140)}…` : s);

export async function updateTask(ctx, id, { expectedVersion, ...patch }) {
  assertCan(ctx.role, 'task:update');
  return inTenant(ctx, async (c, emit) => {
    const row = await lockLiveTask(c, ctx, id, expectedVersion);
    const current = mapTask(row);

    const changes = {};
    for (const field of Object.keys(FIELD_COLUMNS)) {
      if (patch[field] === undefined) continue;
      const next = field === 'title' ? patch.title.trim() : patch[field];
      if (!sameValue(current[field], next)) changes[field] = next;
    }
    // Nothing actually changed: do not bump the version or spam collaborators.
    if (Object.keys(changes).length === 0) return { task: current, changed: [] };

    if ('assignedTo' in changes) await assertAssignable(c, ctx, changes.assignedTo);

    const sets = [];
    const params = [id, ctx.tenantId, row.version];
    for (const [field, value] of Object.entries(changes)) {
      sets.push(`${FIELD_COLUMNS[field]} = $${params.push(value)}`);
    }
    // The version in the WHERE clause is a second guard behind the row lock.
    const updated = await c.query(
      `UPDATE tasks SET ${sets.join(', ')}, version = version + 1, updated_at = now()
        WHERE id = $1 AND tenant_id = $2 AND version = $3 RETURNING id`,
      params,
    );
    if (updated.rowCount === 0) throw versionConflict(await loadTask(c, ctx, id), expectedVersion);

    const task = mapTask(await loadTask(c, ctx, id));
    const details = { title: task.title, changes: {} };
    for (const field of Object.keys(changes)) {
      if (field === 'assignedTo') {
        details.changes.assignedTo = { from: current.assignee?.name ?? null, to: await userName(c, changes.assignedTo) };
      } else {
        details.changes[field] = { from: clip(current[field]), to: clip(changes[field]) };
      }
    }
    const onlyAssignee = Object.keys(changes).length === 1 && 'assignedTo' in changes;
    await record(c, ctx, { entityType: 'task', entityId: id, boardId: task.boardId, action: onlyAssignee ? 'assigned' : 'updated', details }, emit);
    emit('task:updated', { task, changed: Object.keys(changes), actor: ctx.user });
    return { task, changed: Object.keys(changes) };
  });
}

// ---- move ----------------------------------------------------------------

/** Finds the live neighbours the dropped card should sit between, from anchors the client saw. */
async function findNeighbours(c, ctx, { columnId, excludeId, afterId, beforeId }) {
  const base = 'column_id = $1 AND tenant_id = $2 AND deleted_at IS NULL AND id <> $3';
  const args = [columnId, ctx.tenantId, excludeId];

  if (afterId) {
    const prev = await first(c, `SELECT id, position FROM tasks WHERE ${base} AND id = $4`, [...args, afterId]);
    if (prev) {
      const next = await first(
        c,
        `SELECT id, position FROM tasks WHERE ${base} AND (position, id) > ($4::float8, $5::uuid) ORDER BY position, id LIMIT 1`,
        [...args, prev.position, prev.id],
      );
      return { prev, next };
    }
  }
  if (beforeId) {
    const next = await first(c, `SELECT id, position FROM tasks WHERE ${base} AND id = $4`, [...args, beforeId]);
    if (next) {
      const prev = await first(
        c,
        `SELECT id, position FROM tasks WHERE ${base} AND (position, id) < ($4::float8, $5::uuid) ORDER BY position DESC, id DESC LIMIT 1`,
        [...args, next.position, next.id],
      );
      return { prev, next };
    }
  }
  // No usable anchor (none given, or they were moved/deleted meanwhile): append to the end.
  const prev = await first(c, `SELECT id, position FROM tasks WHERE ${base} ORDER BY position DESC, id DESC LIMIT 1`, args);
  return { prev, next: null };
}

const slotPosition = ({ prev, next }) => {
  if (prev && next) return (prev.position + next.position) / 2;
  if (prev) return prev.position + POSITION_STEP;
  if (next) return next.position - POSITION_STEP;
  return POSITION_STEP;
};

const tooTight = ({ prev, next }) => prev && next && next.position - prev.position < MIN_GAP;

/** Renumbers a column 1000, 2000, ... keeping the existing order. Rare: only when gaps are exhausted. */
async function rebalanceColumn(c, ctx, columnId) {
  const { rows } = await c.query(
    `WITH ordered AS (
       SELECT id, row_number() OVER (ORDER BY position, id) * ${POSITION_STEP}.0 AS new_position
         FROM tasks WHERE column_id = $1 AND tenant_id = $2 AND deleted_at IS NULL)
     UPDATE tasks t SET position = o.new_position FROM ordered o WHERE t.id = o.id
     RETURNING t.id, t.position`,
    [columnId, ctx.tenantId],
  );
  return rows;
}

export async function moveTask(ctx, id, { columnId, afterId, beforeId, expectedVersion }, { idempotencyKey } = {}) {
  assertCan(ctx.role, 'task:move');
  return inTenant(ctx, async (c, emit) => {
    const { replayed, value } = await withIdempotency(
      c,
      { userId: ctx.user.id, tenantId: ctx.tenantId, key: idempotencyKey, hash: hashRequest(['move', id, columnId, afterId, beforeId, expectedVersion]) },
      async () => {
        const row = await lockLiveTask(c, ctx, id, expectedVersion);
        // Cards stay on their board; the composite FK would reject anything else anyway.
        const dest = await first(
          c,
          'SELECT id, name FROM columns WHERE id = $1 AND board_id = $2 AND tenant_id = $3 FOR UPDATE',
          [columnId, row.board_id, ctx.tenantId],
        );
        if (!dest) throw badRequest('columnId does not belong to this task\'s board', 'INVALID_REFERENCE');

        const query = { columnId, excludeId: id, afterId, beforeId };
        let slot = await findNeighbours(c, ctx, query);
        if (tooTight(slot)) {
          const positions = await rebalanceColumn(c, ctx, columnId);
          emit('column:reindexed', { boardId: row.board_id, columnId, positions: positions.map((p) => ({ id: p.id, position: p.position })) });
          slot = await findNeighbours(c, ctx, query);
        }
        const position = slotPosition(slot);

        const from = await first(c, 'SELECT id, name FROM columns WHERE id = $1', [row.column_id]);
        await c.query(
          `UPDATE tasks SET column_id = $3, position = $4, version = version + 1, updated_at = now()
            WHERE id = $1 AND tenant_id = $2`,
          [id, ctx.tenantId, columnId, position],
        );
        const task = mapTask(await loadTask(c, ctx, id));
        const sameColumn = from.id === dest.id;
        await record(
          c,
          ctx,
          {
            entityType: 'task',
            entityId: id,
            boardId: task.boardId,
            action: 'moved',
            details: { title: task.title, from: { id: from.id, name: from.name }, to: { id: dest.id, name: dest.name }, reordered: sameColumn },
          },
          emit,
        );
        emit('task:moved', { task, from: { columnId: from.id }, to: { columnId: dest.id }, actor: ctx.user });
        return task;
      },
    );
    return { task: value, replayed };
  });
}

// ---- delete / restore ----------------------------------------------------

export async function deleteTask(ctx, id) {
  return inTenant(ctx, async (c, emit) => {
    const row = await loadTask(c, ctx, id, { lock: true });
    if (!row) throw notFound('Task not found');
    // Deleting an already-deleted task is a no-op, so retries are safe.
    if (row.deleted_at) return mapTask(row);
    if (!can(ctx.role, 'task:delete') && !(can(ctx.role, 'task:delete:own') && row.created_by === ctx.user.id)) {
      throw forbidden('Members can only delete tasks they created');
    }
    await c.query('UPDATE tasks SET deleted_at = now(), version = version + 1, updated_at = now() WHERE id = $1 AND tenant_id = $2', [id, ctx.tenantId]);
    const task = mapTask(await loadTask(c, ctx, id));
    await record(c, ctx, { entityType: 'task', entityId: id, boardId: task.boardId, action: 'deleted', details: { title: task.title } }, emit);
    emit('task:deleted', { taskId: id, boardId: task.boardId, version: task.version, actor: ctx.user });
    return task;
  });
}

export async function restoreTask(ctx, id) {
  assertCan(ctx.role, 'task:update');
  return inTenant(ctx, async (c, emit) => {
    const row = await loadTask(c, ctx, id, { lock: true });
    if (!row) throw notFound('Task not found');
    if (!row.deleted_at) return mapTask(row);
    // the column may have been deleted while the task was in the bin; cascade removed the task too then
    await c.query('UPDATE tasks SET deleted_at = NULL, version = version + 1, updated_at = now() WHERE id = $1 AND tenant_id = $2', [id, ctx.tenantId]);
    const task = mapTask(await loadTask(c, ctx, id));
    await record(c, ctx, { entityType: 'task', entityId: id, boardId: task.boardId, action: 'restored', details: { title: task.title } }, emit);
    emit('task:restored', { task, actor: ctx.user });
    return task;
  });
}
