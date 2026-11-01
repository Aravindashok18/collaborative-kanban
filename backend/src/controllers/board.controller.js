import * as boards from '../services/board.service.js';

export const list = async (req, res) => res.json({ boards: await boards.listBoards(req.ctx) });
export const create = async (req, res) => res.status(201).json(await boards.createBoard(req.ctx, req.valid.body));
export const get = async (req, res) => res.json(await boards.getBoard(req.ctx, req.valid.params.id));
export const update = async (req, res) =>
  res.json(await boards.updateBoard(req.ctx, req.valid.params.id, req.valid.body));
export const remove = async (req, res) => {
  await boards.deleteBoard(req.ctx, req.valid.params.id);
  res.status(204).end();
};
export const snapshot = async (req, res) => res.json(await boards.boardSnapshot(req.ctx, req.valid.params.id));
export const columns = async (req, res) => res.json({ columns: await boards.listColumns(req.ctx, req.valid.params.id) });
