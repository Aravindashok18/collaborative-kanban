import { Router } from 'express';
import * as c from '../controllers/tenant.controller.js';
import { tenantFrom } from '../middleware/tenant.middleware.js';
import { validate } from '../middleware/validate.js';
import {
  activityQuery,
  addTenantMemberBody,
  createTenantBody,
  listTenantsQuery,
  tenantIdParam,
  updateTenantBody,
} from '../lib/schemas.js';

const r = Router();
const inTenant = tenantFrom('params', 'tenantId');

r.post('/', validate({ body: createTenantBody }), c.create);
r.get('/', validate({ query: listTenantsQuery }), c.list);
r.get('/:tenantId', inTenant, validate({ params: tenantIdParam }), c.get);
r.put('/:tenantId', inTenant, validate({ params: tenantIdParam, body: updateTenantBody }), c.update);
r.delete('/:tenantId', inTenant, validate({ params: tenantIdParam }), c.remove);
r.get('/:tenantId/members', inTenant, validate({ params: tenantIdParam }), c.listMembers);
r.post('/:tenantId/members', inTenant, validate({ params: tenantIdParam, body: addTenantMemberBody }), c.addMember);
r.get('/:tenantId/activity', inTenant, validate({ params: tenantIdParam, query: activityQuery }), c.tenantActivity);
export default r;
