import * as tenants from '../services/tenant.service.js';
import * as members from '../services/membership.service.js';
import * as activity from '../services/activity.service.js';

export const create = async (req, res) => res.status(201).json(await tenants.createTenant(req.user, req.valid.body));
export const list = async (req, res) =>
  res.json({ tenants: await tenants.listTenants(req.user, req.valid.query.organizationId) });
export const get = async (req, res) => res.json(await tenants.getTenant(req.ctx));
export const update = async (req, res) => res.json(await tenants.updateTenant(req.ctx, req.valid.body));
export const remove = async (req, res) => {
  await tenants.deleteTenant(req.ctx);
  res.status(204).end();
};
export const listMembers = async (req, res) => res.json({ members: await members.listTenantMembers(req.ctx) });
export const addMember = async (req, res) => res.status(201).json(await members.addTenantMember(req.ctx, req.valid.body));
export const updateMembership = async (req, res) =>
  res.json(await members.updateMembershipRole(req.user, req.valid.params.id, req.valid.body));
export const removeMembership = async (req, res) => {
  await members.removeMembership(req.user, req.valid.params.id);
  res.status(204).end();
};
export const tenantActivity = async (req, res) =>
  res.json({ activity: await activity.listActivity(req.ctx, req.valid.query) });
