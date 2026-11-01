import 'dotenv/config';

const nodeEnv = process.env.NODE_ENV ?? 'development';
const isProd = nodeEnv === 'production';
const isTest = nodeEnv === 'test';

let jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret) {
  if (isProd) throw new Error('JWT_SECRET must be set in production');
  jwtSecret = 'dev-only-secret-change-me-dev-only-secret-change-me';
  if (!isTest) console.warn('[config] JWT_SECRET not set, using an insecure development secret');
} else if (isProd && jwtSecret.length < 32) {
  throw new Error('JWT_SECRET must be at least 32 characters in production');
}

const list = (value) =>
  (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

export const env = {
  nodeEnv,
  isProd,
  isTest,
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5433/collaborative_kanban',
  databaseSsl: process.env.DATABASE_SSL === 'true',
  poolMax: Number(process.env.DB_POOL_MAX ?? 10),
  jwtSecret,
  accessTokenTtl: process.env.ACCESS_TOKEN_TTL ?? '15m',
  refreshTokenTtlSeconds: Number(process.env.REFRESH_TOKEN_TTL_SECONDS ?? 60 * 60 * 24 * 7),
  bcryptRounds: Number(process.env.BCRYPT_ROUNDS ?? (isTest ? 4 : 10)),
  // Comma separated list of browser origins allowed to call the API (cross-origin deployments only).
  clientOrigins: list(process.env.CLIENT_ORIGIN),
  // Directory with the built React app. When present the API serves it (single-origin deployment).
  staticDir: process.env.STATIC_DIR ?? '',
  // Defence-in-depth row level security (needs permission to create a database role).
  enableRls: process.env.ENABLE_RLS !== 'false',
  // Loads the demo organizations/users on startup when the database is empty.
  seedDemo: process.env.SEED_DEMO === 'true',
  rateLimitEnabled: process.env.RATE_LIMIT !== 'off' && !isTest,
};
