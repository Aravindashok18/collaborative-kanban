import { z } from 'zod';
import { badRequest, forbidden } from '../lib/errors.js';
import { requireEntityAccess, requireTenantAccess } from '../services/access.service.js';

const uuid = z.uuid();

function parseUuid(value, label) {
  const parsed = uuid.safeParse(value);
  if (!parsed.success) throw badRequest(`${label} must be a valid UUID`, 'VALIDATION_ERROR');
  return parsed.data;
}

const toCtx = (req, access) => {
  req.ctx = { user: req.user, ...access };
};

// Clients may echo a tenantId alongside an entity id. It is never trusted, but if it
// contradicts the entity's real tenant the request is refused outright.
function assertClaimMatches(req, access) {
  const claimed = req.body?.tenantId ?? req.query?.tenantId;
  if (claimed && claimed !== access.tenantId) {
    throw forbidden('tenantId does not match the requested resource', 'TENANT_MISMATCH');
  }
}

/**
 * Tenant id supplied directly (path / query / body). The id is only a *claim*:
 * we verify the authenticated user really holds a membership for it, otherwise 403.
 * A tenant that does not exist and one the user cannot access give the same answer.
 */
export const tenantFrom = (where, key = 'tenantId') => async (req, _res, next) => {
  try {
    const raw = (where === 'params' ? req.params : where === 'query' ? req.query : req.body)?.[key];
    const tenantId = parseUuid(raw, key);
    toCtx(req, await requireTenantAccess(req.user.id, tenantId));
    next();
  } catch (err) {
    next(err);
  }
};

/**
 * Task / board / column addressed by id. The owning tenant is looked up from the
 * row itself (never from the request), then membership is verified. Anything the
 * user cannot access is reported as 404 so ids of other tenants cannot be probed.
 */
export const tenantOfEntity = (type, key = 'id', where = 'params') => async (req, _res, next) => {
  try {
    const source = where === 'params' ? req.params : where === 'query' ? req.query : req.body;
    const id = parseUuid(source?.[key], key);
    const access = await requireEntityAccess(req.user.id, type, id);
    assertClaimMatches(req, access);
    toCtx(req, access);
    next();
  } catch (err) {
    next(err);
  }
};
