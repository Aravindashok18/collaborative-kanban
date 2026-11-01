import { query } from '../config/database.js';
import { forbidden, notFound } from '../lib/errors.js';

const RANK_SQL = `CASE m.role WHEN 'org_admin' THEN 1 WHEN 'tenant_admin' THEN 2 ELSE 3 END`;
const ROLE_BY_RANK = `(ARRAY['org_admin','tenant_admin','member'])`;

/**
 * The user's effective role inside one tenant, or null when they have no access.
 * Grants come from a tenant membership, or from an organization-level org_admin
 * membership of the tenant's own organization. Never from anything the client sends.
 */
export async function getEffectiveAccess(userId, tenantId) {
  const { rows } = await query(
    `SELECT t.id AS tenant_id, t.organization_id, ${ROLE_BY_RANK}[min(${RANK_SQL})] AS role
       FROM tenants t
       JOIN memberships m
         ON m.user_id = $1
        AND m.organization_id = t.organization_id
        AND (m.tenant_id = t.id OR m.tenant_id IS NULL)
      WHERE t.id = $2
      GROUP BY t.id`,
    [userId, tenantId],
  );
  if (!rows[0]) return null;
  return { tenantId: rows[0].tenant_id, organizationId: rows[0].organization_id, role: rows[0].role };
}

/** 'org_admin' | 'member' (belongs to a tenant of the org) | null. */
export async function getOrgRole(userId, organizationId) {
  const { rows } = await query(
    `SELECT bool_or(role = 'org_admin') AS is_admin
       FROM memberships WHERE user_id = $1 AND organization_id = $2
      GROUP BY organization_id`,
    [userId, organizationId],
  );
  if (!rows[0]) return null;
  return rows[0].is_admin ? 'org_admin' : 'member';
}

/** Everything the user may see: organizations -> tenants, each with the effective role. */
export async function listAccessible(userId) {
  const orgs = await query(
    `SELECT o.id, o.name, bool_or(m.role = 'org_admin') AS is_admin
       FROM organizations o JOIN memberships m ON m.organization_id = o.id
      WHERE m.user_id = $1 GROUP BY o.id ORDER BY o.name`,
    [userId],
  );
  const tenants = await query(
    `SELECT t.id, t.organization_id, t.name, ${ROLE_BY_RANK}[min(${RANK_SQL})] AS role
       FROM tenants t
       JOIN memberships m
         ON m.user_id = $1 AND m.organization_id = t.organization_id
        AND (m.tenant_id = t.id OR m.tenant_id IS NULL)
      GROUP BY t.id ORDER BY t.name`,
    [userId],
  );
  return orgs.rows.map((o) => ({
    id: o.id,
    name: o.name,
    role: o.is_admin ? 'org_admin' : 'member',
    tenants: tenants.rows
      .filter((t) => t.organization_id === o.id)
      .map((t) => ({ id: t.id, organizationId: t.organization_id, name: t.name, role: t.role })),
  }));
}

const ENTITY_TABLES = { task: 'tasks', board: 'boards', column: 'columns' };

/**
 * Finds which tenant owns a task/board/column id. This is the ONE intentionally
 * un-scoped lookup; the caller must then verify the user's access to that tenant.
 */
export async function tenantOfEntity(type, id) {
  const table = ENTITY_TABLES[type];
  const { rows } = await query(`SELECT tenant_id FROM ${table} WHERE id = $1`, [id]);
  return rows[0]?.tenant_id ?? null;
}

/** Does this user belong to the tenant (directly or as org admin)? Used to validate assignees. */
export async function isTenantMember(userId, tenantId) {
  return (await getEffectiveAccess(userId, tenantId)) !== null;
}

export async function requireTenantAccess(userId, tenantId) {
  const access = await getEffectiveAccess(userId, tenantId);
  if (!access) throw forbidden('You do not have access to this tenant', 'TENANT_FORBIDDEN');
  return access;
}

export async function requireEntityAccess(userId, type, id) {
  const tenantId = await tenantOfEntity(type, id);
  // Same answer whether the id does not exist or belongs to someone else: no existence leak.
  if (!tenantId) throw notFound(`${type[0].toUpperCase()}${type.slice(1)} not found`);
  const access = await getEffectiveAccess(userId, tenantId);
  if (!access) throw notFound(`${type[0].toUpperCase()}${type.slice(1)} not found`);
  return access;
}
