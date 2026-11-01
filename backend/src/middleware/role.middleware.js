import { assertCan } from '../lib/permissions.js';

/** Requires the effective role resolved by the tenant middleware to allow `action`. */
export const requirePermission = (action) => (req, _res, next) => {
  try {
    assertCan(req.ctx.role, action);
    next();
  } catch (err) {
    next(err);
  }
};
