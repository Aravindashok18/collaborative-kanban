import { Router } from 'express';
import * as c from '../controllers/task.controller.js';
import { tenantFrom, tenantOfEntity } from '../middleware/tenant.middleware.js';
import { validate } from '../middleware/validate.js';
import { activityQuery, createTaskBody, idParam, listTasksQuery, moveTaskBody, updateTaskBody } from '../lib/schemas.js';

const r = Router();
const byTask = tenantOfEntity('task');

// Listing is scoped by the board (tenant derived from it) or by an explicitly claimed tenant.
const listScope = (req, res, next) =>
  req.query.boardId ? tenantOfEntity('board', 'boardId', 'query')(req, res, next) : tenantFrom('query')(req, res, next);

r.get('/', listScope, validate({ query: listTasksQuery }), c.list);
r.post('/', tenantOfEntity('board', 'boardId', 'body'), validate({ body: createTaskBody }), c.create);
r.get('/:id', byTask, validate({ params: idParam }), c.get);
r.put('/:id', byTask, validate({ params: idParam, body: updateTaskBody }), c.update);
r.patch('/:id/move', byTask, validate({ params: idParam, body: moveTaskBody }), c.move);
r.delete('/:id', byTask, validate({ params: idParam }), c.remove);
r.post('/:id/restore', byTask, validate({ params: idParam }), c.restore);
r.get('/:id/activity', byTask, validate({ params: idParam, query: activityQuery }), c.taskActivity);
export default r;
