import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { unauthorized } from './errors.js';

const ISSUER = 'collaborative-kanban';

export function signAccessToken(user) {
  return jwt.sign({ name: user.name, email: user.email, typ: 'access' }, env.jwtSecret, {
    subject: user.id,
    issuer: ISSUER,
    expiresIn: env.accessTokenTtl,
    algorithm: 'HS256',
  });
}

export function signRefreshToken(user) {
  return jwt.sign({ ver: user.token_version ?? 0, typ: 'refresh' }, env.jwtSecret, {
    subject: user.id,
    issuer: ISSUER,
    expiresIn: env.refreshTokenTtlSeconds,
    algorithm: 'HS256',
  });
}

function verify(token, typ) {
  try {
    const payload = jwt.verify(token, env.jwtSecret, { issuer: ISSUER, algorithms: ['HS256'] });
    if (payload.typ !== typ) throw new Error('wrong token type');
    return payload;
  } catch (err) {
    const expired = err?.name === 'TokenExpiredError';
    throw unauthorized(expired ? 'Token expired' : 'Invalid token', expired ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN');
  }
}

export const verifyAccessToken = (token) => verify(token, 'access');
export const verifyRefreshToken = (token) => verify(token, 'refresh');

export function userFromClaims(claims) {
  return { id: claims.sub, name: claims.name, email: claims.email };
}
