import { Router } from 'express';
import * as c from '../controllers/board.controller.js';
import { requirePermission } from '../middleware/role.middleware.js';
import { tenantFrom, tenantOfEntity } from '../middleware/tenant.middleware.js';
import { validate } from '../middleware/validate.js';
import { createBoardBody, idParam, tenantQuery, updateBoardBody } from '../lib/schemas.js';

const r = Router();
const byBoard = tenantOfEntity('board');

r.get('/', tenantFrom('query'), validate({ query: tenantQuery }), c.list);
r.post('/', tenantFrom('body'), requirePermission('board:create'), validate({ body: createBoardBody }), c.create);
r.get('/:id', byBoard, validate({ params: idParam }), c.get);
r.put('/:id', byBoard, requirePermission('board:update'), validate({ params: idParam, body: updateBoardBody }), c.update);
r.delete('/:id', byBoard, requirePermission('board:delete'), validate({ params: idParam }), c.remove);
r.get('/:id/snapshot', byBoard, validate({ params: idParam }), c.snapshot);
r.get('/:id/columns', byBoard, validate({ params: idParam }), c.columns);
export default r;
