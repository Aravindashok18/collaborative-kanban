import { query, tx } from '../config/database.js';
import { conflict, forbidden, notFound } from '../lib/errors.js';
import { assertCan } from '../lib/permissions.js';
import { publish, revalidateUser } from '../sockets/publisher.js';
import { getEffectiveAccess, getOrgRole } from './access.service.js';
import { record } from './activity.service.js';

const mapMember = (r) => ({
  id: r.id,
  role: r.role,
  // true when access comes from an organization-level Org Admin membership
  viaOrganization: r.tenant_id === null,
  user: { id: r.user_id, name: r.name, email: r.email },
  createdAt: r.created_at,
});

/** Everyone who can work in this tenant: its own members plus the organization's admins. */
export async function listTenantMembers(ctx) {
  const { rows } = await query(
    `SELECT m.id, m.role, m.tenant_id, m.created_at, u.id AS user_id, u.name, u.email
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       JOIN tenants t ON t.id = $1 AND t.organization_id = m.organization_id
      WHERE m.tenant_id = $1 OR m.tenant_id IS NULL
      ORDER BY (m.tenant_id IS NULL) DESC, (m.role = 'tenant_admin') DESC, u.name`,
    [ctx.tenantId],
  );
  return rows.map(mapMember);
}

export async function addTenantMember(ctx, { email, role }) {
  assertCan(ctx.role, 'tenant:members:manage');
  const found = await query('SELECT id, name, email FROM users WHERE lower(email) = lower($1)', [email.trim()]);
  const target = found.rows[0];
  if (!target) throw notFound('No registered user has that email. Ask them to sign up first.', 'USER_NOT_FOUND');
  if (await getEffectiveAccess(target.id, ctx.tenantId)) {
    throw conflict('That user already has access to this tenant', 'ALREADY_MEMBER');
  }
  const events = [];
  const row = await tx(async (c) => {
    const { rows } = await c.query(
      `INSERT INTO memberships (user_id, organization_id, tenant_id, role) VALUES ($1, $2, $3, $4) RETURNING *`,
      [target.id, ctx.organizationId, ctx.tenantId, role],
    );
    await record(
      c,
      ctx,
      { entityType: 'membership', entityId: rows[0].id, action: 'member_added', details: { name: target.name, role } },
      (e, p) => events.push([e, p]),
    );
    return rows[0];
  });
  events.forEach(([e, p]) => publish(ctx.tenantId, e, p));
  publish(ctx.tenantId, 'members:changed', {});
  await revalidateUser(target.id);
  return mapMember({ ...row, name: target.name, email: target.email });
}

async function loadMembership(id) {
  const { rows } = await query(
    `SELECT m.*, u.name, u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

/** Resolves the membership and checks the caller may manage it; unknown/foreign ids give 404. */
async function authorizeMembershipChange(user, id) {
  const m = await loadMembership(id);
  if (!m) throw notFound('Membership not found');
  if (m.tenant_id === null) {
    const orgRole = await getOrgRole(user.id, m.organization_id);
    if (!orgRole) throw notFound('Membership not found');
    assertCan(orgRole, 'org:members:manage', 'Only an Org Admin can manage organization-level members');
    return { membership: m, ctx: null };
  }
  const access = await getEffectiveAccess(user.id, m.tenant_id);
  if (!access) throw notFound('Membership not found');
  assertCan(access.role, 'tenant:members:manage');
  return { membership: m, ctx: { user, ...access } };
}

export async function updateMembershipRole(user, id, { role }) {
  const { membership, ctx } = await authorizeMembershipChange(user, id);
  if (membership.tenant_id === null) throw forbidden('Organization-level admins cannot change role; remove them instead');
  const events = [];
  await tx(async (c) => {
    await c.query('UPDATE memberships SET role = $2 WHERE id = $1', [id, role]);
    await record(
      c,
      ctx,
      { entityType: 'membership', entityId: id, action: 'role_changed', details: { name: membership.name, from: membership.role, to: role } },
      (e, p) => events.push([e, p]),
    );
  });
  events.forEach(([e, p]) => publish(ctx.tenantId, e, p));
  publish(ctx.tenantId, 'members:changed', {});
  await revalidateUser(membership.user_id);
  return { id, role };
}

export async function removeMembership(user, id) {
  const { membership, ctx } = await authorizeMembershipChange(user, id);
  if (membership.tenant_id === null) {
    const { rows } = await query(
      `SELECT count(*)::int AS n FROM memberships WHERE organization_id = $1 AND tenant_id IS NULL`,
      [membership.organization_id],
    );
    if (rows[0].n <= 1) throw conflict('An organization must keep at least one Org Admin', 'LAST_ORG_ADMIN');
  }
  const events = [];
  await tx(async (c) => {
    await c.query('DELETE FROM memberships WHERE id = $1', [id]);
    if (ctx) {
      await record(
        c,
        ctx,
        { entityType: 'membership', entityId: id, action: 'member_removed', details: { name: membership.name, role: membership.role } },
        (e, p) => events.push([e, p]),
      );
    }
  });
  if (ctx) {
    events.forEach(([e, p]) => publish(ctx.tenantId, e, p));
    publish(ctx.tenantId, 'members:changed', {});
  }
  await revalidateUser(membership.user_id);
}
