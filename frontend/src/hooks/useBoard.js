import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import { useToast } from '../context/ToastContext.jsx';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { ApiError, api } from '../services/api.js';
import { getSocket } from '../services/socket.js';

const initial = { status: 'loading', board: null, columns: [], tasks: {}, tombstones: {}, flash: {}, error: null };
const STEP = 1000;

const byOrder = (a, b) => a.position - b.position || (a.id < b.id ? -1 : 1);

function dropTask(state, id, version) {
  const existing = state.tasks[id];
  if (existing && existing.version > version) return state; // a newer restore/edit already arrived
  const { [id]: _gone, ...tasks } = state.tasks;
  return { ...state, tasks, tombstones: { ...state.tombstones, [id]: version } };
}

function reducer(state, action) {
  switch (action.type) {
    case 'RESET':
      return initial;
    case 'ERROR':
      return { ...state, status: 'error', error: action.error };
    case 'SNAPSHOT': {
      const tasks = Object.fromEntries(action.tasks.map((t) => [t.id, t]));
      return { ...state, status: 'ready', error: null, board: action.board, columns: action.columns, tasks, tombstones: {} };
    }
    case 'UPSERT_TASK': {
      const t = action.task;
      if (state.board && t.boardId !== state.board.id) return state;
      if (t.deletedAt) return dropTask(state, t.id, t.version);
      const existing = state.tasks[t.id];
      // Versions only move forward: a late, older event can never overwrite newer state.
      if (existing && existing.version > t.version) return state;
      if ((state.tombstones[t.id] ?? 0) >= t.version) return state;
      const { [t.id]: _t, ...tombstones } = state.tombstones;
      const flash = action.remote ? { ...state.flash, [t.id]: (state.flash[t.id] ?? 0) + 1 } : state.flash;
      return { ...state, tasks: { ...state.tasks, [t.id]: t }, tombstones, flash };
    }
    case 'REMOVE_TASK':
      return dropTask(state, action.id, action.version);
    case 'LOCAL_MOVE': {
      const t = state.tasks[action.id];
      if (!t) return state;
      return { ...state, tasks: { ...state.tasks, [action.id]: { ...t, columnId: action.columnId, position: action.position, pending: true } } };
    }
    case 'REINDEX': {
      const tasks = { ...state.tasks };
      for (const { id, position } of action.positions) if (tasks[id] && !tasks[id].pending) tasks[id] = { ...tasks[id], position };
      return { ...state, tasks };
    }
    case 'COLUMNS':
      return { ...state, columns: action.columns };
    case 'BOARD':
      return { ...state, board: { ...state.board, ...action.board } };
    case 'BOARD_GONE':
      return { ...state, status: 'gone' };
    default:
      return state;
  }
}

/**
 * Live state of one board: loads a snapshot, applies server events, and offers
 * optimistic actions that reconcile with the server's version checks.
 */
export function useBoard(boardId, me) {
  const [state, dispatch] = useReducer(reducer, initial);
  const toast = useToast();
  const { joined, syncEpoch } = useWorkspace();
  const stateRef = useRef(state);
  stateRef.current = state;
  const seq = useRef(0);
  const lastLoad = useRef(0);

  const load = useCallback(
    async ({ silent = false } = {}) => {
      const mine = ++seq.current;
      lastLoad.current = Date.now();
      try {
        const snap = await api.snapshot(boardId);
        if (mine === seq.current) dispatch({ type: 'SNAPSHOT', ...snap });
      } catch (err) {
        if (mine !== seq.current) return;
        // a failed silent resync keeps showing the last known board
        if (!silent || stateRef.current.status !== 'ready') dispatch({ type: 'ERROR', error: err });
      }
    },
    [boardId],
  );

  useEffect(() => {
    dispatch({ type: 'RESET' });
    load();
    return () => {
      seq.current++;
    };
  }, [boardId, load]);

  // After (re)joining the tenant room, fetch again: anything that happened before the join, or
  // while the connection was down, was never delivered. The snapshot is the source of truth.
  useEffect(() => {
    if (!joined || stateRef.current.status !== 'ready') return;
    if (Date.now() - lastLoad.current < 600) return;
    load({ silent: true });
  }, [joined, syncEpoch, load]);

  // ---- server events -------------------------------------------------------
  useEffect(() => {
    const socket = getSocket();
    const remote = (actor) => actor?.id !== me;
    const upsert = (p) => dispatch({ type: 'UPSERT_TASK', task: p.task, remote: remote(p.actor) });
    const mine = (id) => id === boardId;
    const handlers = {
      'task:created': upsert,
      'task:updated': upsert,
      'task:moved': upsert,
      'task:restored': upsert,
      'task:deleted': (p) => mine(p.boardId) && dispatch({ type: 'REMOVE_TASK', id: p.taskId, version: p.version }),
      'column:reindexed': (p) => mine(p.boardId) && dispatch({ type: 'REINDEX', positions: p.positions }),
      'column:created': (p) => mine(p.boardId) && dispatch({ type: 'COLUMNS', columns: p.columns }),
      'column:updated': (p) => mine(p.boardId) && dispatch({ type: 'COLUMNS', columns: p.columns }),
      'column:deleted': (p) => mine(p.boardId) && dispatch({ type: 'COLUMNS', columns: p.columns }),
      'board:updated': (p) => mine(p.board.id) && dispatch({ type: 'BOARD', board: p.board }),
      'board:deleted': (p) => mine(p.boardId) && dispatch({ type: 'BOARD_GONE' }),
    };
    for (const [event, fn] of Object.entries(handlers)) socket.on(event, fn);
    return () => {
      for (const [event, fn] of Object.entries(handlers)) socket.off(event, fn);
    };
  }, [boardId, me]);

  // ---- derived -------------------------------------------------------------
  const tasksByColumn = useMemo(() => {
    const map = Object.fromEntries(state.columns.map((c) => [c.id, []]));
    for (const t of Object.values(state.tasks)) map[t.columnId]?.push(t);
    for (const list of Object.values(map)) list.sort(byOrder);
    return map;
  }, [state.columns, state.tasks]);

  // ---- actions -------------------------------------------------------------
  const createTask = useCallback(
    async (columnId, fields) => {
      const task = await api.createTask({ boardId, columnId, ...fields });
      dispatch({ type: 'UPSERT_TASK', task });
      return task;
    },
    [boardId],
  );

  const updateTask = useCallback(async (id, expectedVersion, patch) => {
    const task = await api.updateTask(id, { expectedVersion, ...patch });
    dispatch({ type: 'UPSERT_TASK', task });
    return task;
  }, []);

  const deleteTask = useCallback(async (id) => {
    const task = await api.deleteTask(id);
    dispatch({ type: 'REMOVE_TASK', id, version: task.version });
    return task;
  }, []);

  const restoreTask = useCallback(async (id) => {
    const task = await api.restoreTask(id);
    dispatch({ type: 'UPSERT_TASK', task });
    return task;
  }, []);

  /**
   * Optimistic move. The card jumps immediately; the server then confirms or corrects it:
   *  - 409 and the card is still where I dragged it from  -> someone merely edited it: retry on the new version
   *  - 409 and the card was moved elsewhere / 410 deleted   -> cancel my move and show the authoritative state
   */
  const moveTask = useCallback(
    async (id, { columnId, afterId = null, beforeId = null }) => {
      const before = stateRef.current.tasks[id];
      if (!before) return { ok: false };
      const tasks = stateRef.current.tasks;
      const prev = afterId && tasks[afterId];
      const next = beforeId && tasks[beforeId];
      const inColumn = Object.values(tasks).filter((t) => t.columnId === columnId && t.id !== id);
      const last = inColumn.reduce((m, t) => Math.max(m, t.position), 0);
      const position = prev && next ? (prev.position + next.position) / 2 : prev ? prev.position + STEP : next ? next.position - STEP : last + STEP;
      dispatch({ type: 'LOCAL_MOVE', id, columnId, position });

      let expectedVersion = before.version;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const task = await api.moveTask(id, { columnId, afterId, beforeId, expectedVersion });
          dispatch({ type: 'UPSERT_TASK', task });
          return { ok: true, before, after: task };
        } catch (err) {
          if (err instanceof ApiError && err.status === 409 && err.current) {
            const cur = err.current;
            if (attempt === 0 && cur.columnId === before.columnId && !cur.deletedAt) {
              expectedVersion = cur.version; // only edited meanwhile: my move still makes sense
              continue;
            }
            dispatch({ type: 'UPSERT_TASK', task: cur });
            toast.push('Someone else moved this card first, so your move was cancelled.', 'warn');
            return { ok: false, conflict: true };
          }
          if (err instanceof ApiError && err.status === 410) {
            dispatch({ type: 'REMOVE_TASK', id, version: err.current?.version ?? before.version + 1 });
            toast.push('That card was deleted by someone else.', 'warn');
            return { ok: false, conflict: true };
          }
          dispatch({ type: 'UPSERT_TASK', task: before }); // roll back the optimistic move
          toast.push(err.message ?? 'Could not move the card.', 'error');
          load({ silent: true });
          return { ok: false };
        }
      }
      return { ok: false };
    },
    [toast, load],
  );

  const addColumn = useCallback(async (name) => {
    await api.createColumn({ boardId, name }); // the column:created event updates every client, including this one
  }, [boardId]);
  const renameColumn = useCallback((id, name) => api.updateColumn(id, { name }), []);
  const removeColumn = useCallback((id) => api.deleteColumn(id), []);
  const updateBoard = useCallback(async (patch) => {
    const board = await api.updateBoard(boardId, patch);
    dispatch({ type: 'BOARD', board });
  }, [boardId]);

  const getTask = useCallback((id) => stateRef.current.tasks[id], []);
  const neighbours = useCallback((id) => {
    const t = stateRef.current.tasks[id];
    if (!t) return {};
    const list = Object.values(stateRef.current.tasks).filter((x) => x.columnId === t.columnId).sort(byOrder);
    const i = list.findIndex((x) => x.id === id);
    return { afterId: list[i - 1]?.id ?? null, beforeId: list[i + 1]?.id ?? null };
  }, []);

  return {
    ...state,
    tasksByColumn,
    reload: load,
    getTask,
    neighbours,
    actions: { createTask, updateTask, deleteTask, restoreTask, moveTask, addColumn, renameColumn, removeColumn, updateBoard },
  };
}
