import { query, tx } from '../config/database.js';
import { conflict, notFound } from '../lib/errors.js';
import { assertCan } from '../lib/permissions.js';
import { closeTenant, publish, revalidateUser } from '../sockets/publisher.js';
import { getOrgRole, listAccessible } from './access.service.js';
import { record } from './activity.service.js';

const mapTenant = (t, role) => ({
  id: t.id,
  organizationId: t.organization_id,
  name: t.name,
  createdAt: t.created_at,
  updatedAt: t.updated_at,
  ...(role ? { role } : {}),
});

/** Creates a branch. Only an Org Admin of the parent organization may do this. */
export async function createTenant(user, { organizationId, name }) {
  const orgRole = await getOrgRole(user.id, organizationId);
  if (!orgRole) throw notFound('Organization not found');
  assertCan(orgRole, 'tenant:create', 'Only an Org Admin can create tenants');
  try {
    const { rows } = await query('INSERT INTO tenants (organization_id, name) VALUES ($1, $2) RETURNING *', [
      organizationId,
      name.trim(),
    ]);
    return mapTenant(rows[0], 'org_admin');
  } catch (err) {
    if (err.code === '23505') throw conflict('This organization already has a tenant with that name', 'TENANT_EXISTS');
    throw err;
  }
}

export async function listTenants(user, organizationId) {
  const orgs = await listAccessible(user.id);
  return orgs
    .filter((o) => !organizationId || o.id === organizationId)
    .flatMap((o) => o.tenants);
}

export async function getTenant(ctx) {
  const { rows } = await query('SELECT * FROM tenants WHERE id = $1', [ctx.tenantId]);
  return mapTenant(rows[0], ctx.role);
}

export async function updateTenant(ctx, { name }) {
  assertCan(ctx.role, 'tenant:update', 'Only an Org Admin can rename a tenant');
  try {
    const events = [];
    const updated = await tx(async (c) => {
      const { rows } = await c.query('UPDATE tenants SET name = $2, updated_at = now() WHERE id = $1 RETURNING *', [
        ctx.tenantId,
        name.trim(),
      ]);
      await record(c, ctx, { entityType: 'tenant', entityId: ctx.tenantId, action: 'updated', details: { name: name.trim() } }, (e, p) =>
        events.push([e, p]),
      );
      return rows[0];
    });
    publish(ctx.tenantId, 'tenant:updated', { tenant: mapTenant(updated) });
    events.forEach(([e, p]) => publish(ctx.tenantId, e, p));
    return mapTenant(updated, ctx.role);
  } catch (err) {
    if (err.code === '23505') throw conflict('This organization already has a tenant with that name', 'TENANT_EXISTS');
    throw err;
  }
}

export async function deleteTenant(ctx) {
  assertCan(ctx.role, 'tenant:delete', 'Only an Org Admin can delete a tenant');
  const { rows } = await query('SELECT DISTINCT user_id FROM memberships WHERE tenant_id = $1', [ctx.tenantId]);
  await query('DELETE FROM tenants WHERE id = $1', [ctx.tenantId]);
  closeTenant(ctx.tenantId);
  await Promise.all(rows.map((r) => revalidateUser(r.user_id)));
}
