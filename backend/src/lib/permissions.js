// Single source of truth for what each role may do. Routes and services call
// `can()` / `assertCan()`; nothing in the frontend is trusted for this.
import { forbidden } from './errors.js';

export const ROLES = ['org_admin', 'tenant_admin', 'member'];
export const ROLE_RANK = { org_admin: 3, tenant_admin: 2, member: 1 };

const MEMBER = ['tenant:read', 'board:read', 'task:create', 'task:update', 'task:move', 'task:delete:own'];
const TENANT_ADMIN = [
  ...MEMBER,
  'board:create',
  'board:update',
  'board:delete',
  'column:manage',
  'task:assign',
  'task:delete',
  'tenant:members:manage',
];
const ORG_ADMIN = [...TENANT_ADMIN, 'tenant:create', 'tenant:update', 'tenant:delete', 'org:update', 'org:delete', 'org:members:manage'];

const MATRIX = {
  org_admin: new Set(ORG_ADMIN),
  tenant_admin: new Set(TENANT_ADMIN),
  member: new Set(MEMBER),
};

export function can(role, action) {
  return MATRIX[role]?.has(action) ?? false;
}

export function assertCan(role, action, message) {
  if (!can(role, action)) throw forbidden(message ?? `Your role (${role ?? 'none'}) cannot perform ${action}`);
}

export const permissionMatrix = () =>
  Object.fromEntries(Object.entries(MATRIX).map(([role, set]) => [role, [...set].sort()]));
