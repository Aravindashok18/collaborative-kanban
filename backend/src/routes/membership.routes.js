import { Router } from 'express';
import * as c from '../controllers/tenant.controller.js';
import { validate } from '../middleware/validate.js';
import { idParam, updateMembershipBody } from '../lib/schemas.js';

const r = Router();
r.put('/:id', validate({ params: idParam, body: updateMembershipBody }), c.updateMembership);
r.delete('/:id', validate({ params: idParam }), c.removeMembership);
export default r;
