import { env } from '../config/env.js';
import { unauthorized } from '../lib/errors.js';
import { signAccessToken, signRefreshToken, verifyRefreshToken } from '../lib/tokens.js';
import * as auth from '../services/auth.service.js';

const REFRESH_COOKIE = 'kanban_rt';
const cookieOptions = {
  httpOnly: true,
  sameSite: 'lax',
  secure: env.isProd,
  path: '/api/auth',
  maxAge: env.refreshTokenTtlSeconds * 1000,
};

function issueSession(res, user) {
  res.cookie(REFRESH_COOKIE, signRefreshToken(user), cookieOptions);
  return { accessToken: signAccessToken(user), user: { id: user.id, name: user.name, email: user.email } };
}

export async function register(req, res) {
  const user = await auth.register(req.valid.body);
  res.status(201).json(issueSession(res, user));
}

export async function login(req, res) {
  const user = await auth.login(req.valid.body);
  res.json(issueSession(res, user));
}

/** Trades the httpOnly refresh cookie for a fresh short-lived access token. */
export async function refresh(req, res) {
  const token = req.cookies?.[REFRESH_COOKIE];
  if (!token) throw unauthorized('No session', 'NO_SESSION');
  const claims = verifyRefreshToken(token);
  const user = await auth.getUserForRefresh(claims.sub);
  if (!user || user.token_version !== claims.ver) throw unauthorized('Session was revoked', 'SESSION_REVOKED');
  res.json(issueSession(res, user));
}

export async function logout(_req, res) {
  res.clearCookie(REFRESH_COOKIE, { ...cookieOptions, maxAge: undefined });
  res.status(204).end();
}

export async function logoutEverywhere(req, res) {
  await auth.revokeAllSessions(req.user.id);
  res.clearCookie(REFRESH_COOKIE, { ...cookieOptions, maxAge: undefined });
  res.status(204).end();
}

export async function me(req, res) {
  res.json(await auth.profile(req.user.id));
}
