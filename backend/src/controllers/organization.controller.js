import * as orgs from '../services/organization.service.js';

export const create = async (req, res) => res.status(201).json(await orgs.createOrganization(req.user, req.valid.body));
export const list = async (req, res) => res.json({ organizations: await orgs.listOrganizations(req.user) });
export const get = async (req, res) => res.json(await orgs.getOrganization(req.user, req.valid.params.id));
export const update = async (req, res) =>
  res.json(await orgs.updateOrganization(req.user, req.valid.params.id, req.valid.body));
export const remove = async (req, res) => {
  await orgs.deleteOrganization(req.user, req.valid.params.id);
  res.status(204).end();
};
export const members = async (req, res) => res.json({ members: await orgs.listOrgMembers(req.user, req.valid.params.id) });
export const addAdmin = async (req, res) =>
  res.status(201).json(await orgs.addOrgAdmin(req.user, req.valid.params.id, req.valid.body));
