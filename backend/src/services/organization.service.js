import { query, tx } from '../config/database.js';
import { conflict, notFound } from '../lib/errors.js';
import { assertCan } from '../lib/permissions.js';
import { getOrgRole, listAccessible } from './access.service.js';
import { revalidateUser } from '../sockets/publisher.js';

const mapOrg = (o) => ({ id: o.id, name: o.name, createdAt: o.created_at, updatedAt: o.updated_at });

/** Anyone signed in can start an organization; they become its Org Admin. */
export async function createOrganization(user, { name, firstTenantName }) {
  const orgId = await tx(async (c) => {
    const { rows } = await c.query('INSERT INTO organizations (name) VALUES ($1) RETURNING id', [name.trim()]);
    const id = rows[0].id;
    await c.query(`INSERT INTO memberships (user_id, organization_id, tenant_id, role) VALUES ($1, $2, NULL, 'org_admin')`, [
      user.id,
      id,
    ]);
    if (firstTenantName) await c.query('INSERT INTO tenants (organization_id, name) VALUES ($1, $2)', [id, firstTenantName.trim()]);
    return id;
  });
  return getOrganization(user, orgId);
}

export async function listOrganizations(user) {
  return listAccessible(user.id);
}

async function requireOrgRole(user, organizationId) {
  const role = await getOrgRole(user.id, organizationId);
  // not a member of the org at all -> indistinguishable from "does not exist"
  if (!role) throw notFound('Organization not found');
  return role;
}

export async function getOrganization(user, organizationId) {
  const role = await requireOrgRole(user, organizationId);
  const { rows } = await query('SELECT * FROM organizations WHERE id = $1', [organizationId]);
  const accessible = (await listAccessible(user.id)).find((o) => o.id === organizationId);
  return { ...mapOrg(rows[0]), role, tenants: accessible?.tenants ?? [] };
}

export async function updateOrganization(user, organizationId, { name }) {
  const role = await requireOrgRole(user, organizationId);
  assertCan(role, 'org:update');
  await query('UPDATE organizations SET name = $2, updated_at = now() WHERE id = $1', [organizationId, name.trim()]);
  return getOrganization(user, organizationId);
}

export async function deleteOrganization(user, organizationId) {
  const role = await requireOrgRole(user, organizationId);
  assertCan(role, 'org:delete');
  const { rows } = await query('SELECT user_id FROM memberships WHERE organization_id = $1', [organizationId]);
  await query('DELETE FROM organizations WHERE id = $1', [organizationId]);
  await Promise.all([...new Set(rows.map((r) => r.user_id))].map(revalidateUser));
}

export async function listOrgMembers(user, organizationId) {
  const role = await requireOrgRole(user, organizationId);
  assertCan(role, 'org:members:manage');
  const { rows } = await query(
    `SELECT m.id, m.role, m.tenant_id, t.name AS tenant_name, u.id AS user_id, u.name, u.email, m.created_at
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       LEFT JOIN tenants t ON t.id = m.tenant_id
      WHERE m.organization_id = $1
      ORDER BY (m.role = 'org_admin') DESC, t.name NULLS FIRST, u.name`,
    [organizationId],
  );
  return rows.map((r) => ({
    id: r.id,
    role: r.role,
    tenantId: r.tenant_id,
    tenantName: r.tenant_name,
    user: { id: r.user_id, name: r.name, email: r.email },
    createdAt: r.created_at,
  }));
}

/** Org-level admins only. Tenant memberships are managed through the tenant endpoints. */
export async function addOrgAdmin(user, organizationId, { email }) {
  const role = await requireOrgRole(user, organizationId);
  assertCan(role, 'org:members:manage');
  const { rows } = await query('SELECT id FROM users WHERE lower(email) = lower($1)', [email.trim()]);
  if (!rows[0]) throw notFound('No registered user has that email. Ask them to sign up first.', 'USER_NOT_FOUND');
  try {
    const inserted = await query(
      `INSERT INTO memberships (user_id, organization_id, tenant_id, role) VALUES ($1, $2, NULL, 'org_admin') RETURNING id`,
      [rows[0].id, organizationId],
    );
    await revalidateUser(rows[0].id);
    return { id: inserted.rows[0].id };
  } catch (err) {
    if (err.code === '23505') throw conflict('That user is already an Org Admin', 'ALREADY_MEMBER');
    throw err;
  }
}
