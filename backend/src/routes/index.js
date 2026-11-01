import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { env } from '../config/env.js';
import { authenticate } from '../middleware/auth.middleware.js';
import { permissionMatrix } from '../lib/permissions.js';
import authRoutes from './auth.routes.js';
import organizationRoutes from './organization.routes.js';
import tenantRoutes from './tenant.routes.js';
import membershipRoutes from './membership.routes.js';
import boardRoutes from './board.routes.js';
import columnRoutes from './column.routes.js';
import taskRoutes from './task.routes.js';

const api = Router();

api.get('/health', (_req, res) => res.json({ status: 'ok', time: new Date().toISOString() }));
api.get('/config', (_req, res) => res.json({ demoMode: env.seedDemo }));

// Brute-force protection for credential endpoints.
const authLimiter = env.rateLimitEnabled
  ? rateLimit({ windowMs: 15 * 60 * 1000, limit: 40, standardHeaders: 'draft-7', legacyHeaders: false })
  : (_req, _res, next) => next();
api.use('/auth/login', authLimiter);
api.use('/auth/register', authLimiter);
api.use('/auth', authRoutes);

// Everything below requires a valid access token.
api.use(authenticate);
api.get('/permissions', (_req, res) => res.json(permissionMatrix()));
api.use('/organizations', organizationRoutes);
api.use('/tenants', tenantRoutes);
api.use('/memberships', membershipRoutes);
api.use('/boards', boardRoutes);
api.use('/columns', columnRoutes);
api.use('/tasks', taskRoutes);

export default api;
