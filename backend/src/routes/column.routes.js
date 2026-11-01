import { Router } from 'express';
import * as c from '../controllers/column.controller.js';
import { requirePermission } from '../middleware/role.middleware.js';
import { tenantOfEntity } from '../middleware/tenant.middleware.js';
import { validate } from '../middleware/validate.js';
import { createColumnBody, idParam, updateColumnBody } from '../lib/schemas.js';

const r = Router();
const manage = requirePermission('column:manage');

// A new column's tenant is derived from the board it is added to, never from the request.
r.post('/', tenantOfEntity('board', 'boardId', 'body'), manage, validate({ body: createColumnBody }), c.create);
r.put('/:id', tenantOfEntity('column'), manage, validate({ params: idParam, body: updateColumnBody }), c.update);
r.delete('/:id', tenantOfEntity('column'), manage, validate({ params: idParam }), c.remove);
export default r;
