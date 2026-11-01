import * as boards from '../services/board.service.js';

export const create = async (req, res) => res.status(201).json(await boards.createColumn(req.ctx, req.valid.body));
export const update = async (req, res) =>
  res.json(await boards.updateColumn(req.ctx, req.valid.params.id, req.valid.body));
export const remove = async (req, res) => {
  await boards.deleteColumn(req.ctx, req.valid.params.id);
  res.status(204).end();
};
