import { unauthorized } from '../lib/errors.js';
import { userFromClaims, verifyAccessToken } from '../lib/tokens.js';

export function authenticate(req, _res, next) {
  const header = req.headers.authorization ?? '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) return next(unauthorized());
  try {
    req.user = userFromClaims(verifyAccessToken(token));
    next();
  } catch (err) {
    next(err);
  }
}
