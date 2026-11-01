import * as tasks from '../services/task.service.js';
import * as activity from '../services/activity.service.js';

const idempotencyKey = (req) => {
  const key = req.get('Idempotency-Key');
  return key ? key.slice(0, 100) : undefined;
};

export const list = async (req, res) => {
  const { boardId, columnId, assignedTo } = req.valid.query;
  res.json({ tasks: await tasks.listTasks(req.ctx, { boardId, columnId, assignedTo }) });
};

export const create = async (req, res) => {
  const { task, replayed } = await tasks.createTask(req.ctx, req.valid.body, { idempotencyKey: idempotencyKey(req) });
  if (replayed) res.set('Idempotent-Replayed', 'true');
  res.status(201).json(task);
};

export const get = async (req, res) => res.json(await tasks.getTask(req.ctx, req.valid.params.id));

export const update = async (req, res) => {
  const { task } = await tasks.updateTask(req.ctx, req.valid.params.id, req.valid.body);
  res.json(task);
};

export const move = async (req, res) => {
  const { task, replayed } = await tasks.moveTask(req.ctx, req.valid.params.id, req.valid.body, {
    idempotencyKey: idempotencyKey(req),
  });
  if (replayed) res.set('Idempotent-Replayed', 'true');
  res.json(task);
};

export const remove = async (req, res) => res.json(await tasks.deleteTask(req.ctx, req.valid.params.id));
export const restore = async (req, res) => res.json(await tasks.restoreTask(req.ctx, req.valid.params.id));

export const taskActivity = async (req, res) =>
  res.json({
    activity: await activity.listActivity(req.ctx, { entityId: req.valid.params.id, limit: req.valid.query.limit, before: req.valid.query.before }),
  });
