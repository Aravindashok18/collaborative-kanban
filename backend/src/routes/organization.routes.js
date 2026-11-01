import { Router } from 'express';
import * as c from '../controllers/organization.controller.js';
import { validate } from '../middleware/validate.js';
import { createOrgBody, emailBody, idParam, updateOrgBody } from '../lib/schemas.js';

// Organization-level actions are authorised inside the service from the user's
// org membership; there is no tenant context here.
const r = Router();
r.post('/', validate({ body: createOrgBody }), c.create);
r.get('/', c.list);
r.get('/:id', validate({ params: idParam }), c.get);
r.put('/:id', validate({ params: idParam, body: updateOrgBody }), c.update);
r.delete('/:id', validate({ params: idParam }), c.remove);
r.get('/:id/members', validate({ params: idParam }), c.members);
r.post('/:id/members', validate({ params: idParam, body: emailBody }), c.addAdmin);
export default r;
