import bcrypt from 'bcryptjs';
import { query } from '../config/database.js';
import { env } from '../config/env.js';
import { conflict, unauthorized } from '../lib/errors.js';
import { mapUser } from '../lib/mappers.js';
import { listAccessible } from './access.service.js';

// Compared against when the email is unknown so response time does not reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', env.bcryptRounds);

export async function register({ name, email, password }) {
  const passwordHash = await bcrypt.hash(password, env.bcryptRounds);
  try {
    const { rows } = await query(
      `INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3)
       RETURNING id, name, email, token_version`,
      [name.trim(), email.trim(), passwordHash],
    );
    return rows[0];
  } catch (err) {
    if (err.code === '23505') throw conflict('An account with that email already exists', 'EMAIL_TAKEN');
    throw err;
  }
}

export async function login({ email, password }) {
  const { rows } = await query(
    'SELECT id, name, email, password_hash, token_version FROM users WHERE lower(email) = lower($1)',
    [email.trim()],
  );
  const user = rows[0];
  const ok = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) throw unauthorized('Incorrect email or password', 'INVALID_CREDENTIALS');
  return user;
}

export async function getUserForRefresh(userId) {
  const { rows } = await query('SELECT id, name, email, token_version FROM users WHERE id = $1', [userId]);
  return rows[0] ?? null;
}

export async function profile(userId) {
  const { rows } = await query('SELECT id, name, email FROM users WHERE id = $1', [userId]);
  if (!rows[0]) throw unauthorized('Account no longer exists', 'INVALID_TOKEN');
  return { user: mapUser(rows[0]), organizations: await listAccessible(userId) };
}

/** Invalidates every refresh token the user holds ("log out everywhere"). */
export async function revokeAllSessions(userId) {
  await query('UPDATE users SET token_version = token_version + 1 WHERE id = $1', [userId]);
}
