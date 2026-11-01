import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import ActivityLog from '../components/ActivityLog.jsx';
import Icon from '../components/Icon.jsx';
import KanbanBoard from '../components/KanbanBoard.jsx';
import Modal, { ConfirmDialog } from '../components/Modal.jsx';
import TaskDetails from '../components/TaskDetails.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { useBoard } from '../hooks/useBoard.js';
import { useHistory } from '../hooks/useHistory.js';
import { api } from '../services/api.js';
import { emitWithAck, getSocket } from '../services/socket.js';

const isTyping = (el) => el && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable);

export default function BoardPage() {
  const { boardId } = useParams();
  const { user } = useAuth();
  const ws = useWorkspace();
  const toast = useToast();
  const navigate = useNavigate();
  const board = useBoard(boardId, user.id);
  const history = useHistory();
  const act = board.actions;

  const [selectedId, setSelectedId] = useState(null);
  const [panel, setPanel] = useState(null); // 'activity' | null
  const [members, setMembers] = useState([]);
  const [feed, setFeed] = useState({ loading: true, entries: [] });
  const [addingColumn, setAddingColumn] = useState(false);
  const [columnName, setColumnName] = useState('');
  const [deleting, setDeleting] = useState(null);

  const tenantId = board.board?.tenantId;
  const role = ws.role;
  const canManage = role === 'tenant_admin' || role === 'org_admin';

  // A deep link can point at a board of another branch: follow it.
  useEffect(() => {
    if (tenantId && ws.tenant?.id !== tenantId) ws.selectTenant(tenantId);
  }, [tenantId, ws]);

  // tell the branch which board this tab is looking at (shown in presence)
  useEffect(() => {
    if (!ws.joined || board.status !== 'ready') return undefined;
    emitWithAck('board:view', { boardId });
    return () => {
      if (getSocket().connected) emitWithAck('board:view', { boardId: null });
    };
  }, [ws.joined, board.status, boardId]);

  // people who can be assigned cards
  useEffect(() => {
    if (!tenantId) return;
    api.tenantMembers(tenantId).then((r) => {
      const seen = new Map();
      for (const m of r.members) seen.set(m.user.id, m.user);
      setMembers([...seen.values()]);
    }).catch(() => {});
  }, [tenantId, ws.membersEpoch]);

  // activity feed for this board, kept live
  useEffect(() => {
    if (!tenantId) return undefined;
    let live = true;
    api.tenantActivity(tenantId, { boardId, limit: 40 })
      .then((r) => live && setFeed({ loading: false, entries: r.activity }))
      .catch(() => live && setFeed({ loading: false, entries: [] }));
    const onEntry = ({ entry }) => {
      if (entry.boardId !== boardId) return;
      setFeed((f) => ({ ...f, entries: [entry, ...f.entries.filter((e) => e.id !== entry.id)].slice(0, 60) }));
    };
    const socket = getSocket();
    socket.on('activity:new', onEntry);
    return () => {
      live = false;
      socket.off('activity:new', onEntry);
    };
  }, [tenantId, boardId, ws.syncEpoch]);

  // new board => fresh history and nothing selected
  useEffect(() => {
    setSelectedId(null);
    history.clear();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardId]);

  const selected = selectedId ? board.tasks[selectedId] : null;
  // the selected card was deleted by someone else
  useEffect(() => {
    if (selectedId && board.status === 'ready' && !board.tasks[selectedId]) {
      setSelectedId(null);
      toast.push('That card was deleted.', 'info');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board.tasks, board.status]);

  // ---- actions wired to undo/redo -------------------------------------------
  /** Wraps an undo/redo step: surfaces errors and reports success so failed steps aren't re-queued. */
  const guard = useCallback(
    (fn, failure) => async () => {
      try {
        const result = await fn();
        return result !== false;
      } catch (err) {
        toast.push(err.status === 409 ? failure ?? 'That card changed in the meantime, so it could not be undone.' : err.message ?? 'Could not apply that.', 'warn');
        return false;
      }
    },
    [toast],
  );

  const createCard = useCallback(
    async (columnId, title) => {
      try {
        const task = await act.createTask(columnId, { title });
        history.push({
          label: `Add “${task.title}”`,
          undo: guard(() => act.deleteTask(task.id)),
          redo: guard(() => act.restoreTask(task.id)),
        });
      } catch (err) {
        toast.push(err.message, 'error');
        throw err;
      }
    },
    [act, history, guard, toast],
  );

  const moveCard = useCallback(
    async (id, target) => {
      const before = board.getTask(id);
      if (!before) return;
      const origin = { columnId: before.columnId, ...board.neighbours(id) };
      const result = await act.moveTask(id, target);
      if (!result.ok) return;
      history.push({
        label: `Move “${before.title}”`,
        undo: guard(async () => (await act.moveTask(id, origin)).ok),
        redo: guard(async () => (await act.moveTask(id, target)).ok),
      });
    },
    [board, act, history, guard],
  );

  const saveCard = useCallback(
    async (id, expectedVersion, patch) => {
      const before = board.getTask(id);
      const saved = await act.updateTask(id, expectedVersion, patch);
      const previous = Object.fromEntries(Object.keys(patch).map((k) => [k, before?.[k] ?? null]));
      const apply = (values) => async () => {
        const current = board.getTask(id);
        if (!current) throw new Error('That card no longer exists.');
        await act.updateTask(id, current.version, values);
      };
      history.push({ label: `Edit “${saved.title}”`, undo: guard(apply(previous)), redo: guard(apply(patch)) });
      return saved;
    },
    [board, act, history, guard],
  );

  const deleteCard = useCallback(
    async (id) => {
      const task = board.getTask(id);
      try {
        await act.deleteTask(id);
      } catch (err) {
        return toast.push(err.message, 'error');
      }
      setSelectedId(null);
      const entry = { label: `Delete “${task.title}”`, undo: guard(() => act.restoreTask(id)), redo: guard(() => act.deleteTask(id)) };
      history.push(entry);
      toast.push(`Deleted “${task.title}”`, 'info', 7000, { label: 'Undo', onClick: () => history.undo() });
    },
    [board, act, history, guard, toast],
  );

  const renameColumn = useCallback((id, name) => act.renameColumn(id, name).catch((e) => toast.push(e.message, 'error')), [act, toast]);

  const confirmDeleteColumn = async () => {
    try {
      await act.removeColumn(deleting.id);
    } catch (err) {
      toast.push(err.code === 'COLUMN_NOT_EMPTY' ? 'Move or delete the cards in that column first.' : err.message, 'error');
    }
  };

  const addColumn = async (e) => {
    e.preventDefault();
    try {
      await act.addColumn(columnName.trim());
      setColumnName('');
      setAddingColumn(false);
    } catch (err) {
      toast.push(err.message, 'error');
    }
  };

  // Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z (or Ctrl+Y)
  useEffect(() => {
    const onKey = (e) => {
      if (isTyping(e.target) || !(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        history.undo();
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault();
        history.redo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [history]);

  const canDeleteSelected = selected && (canManage || selected.createdBy === user.id);
  const summary = useMemo(() => {
    const all = Object.values(board.tasks);
    return { total: all.length };
  }, [board.tasks]);

  if (board.status === 'error' || board.status === 'gone') {
    return (
      <div className="empty-state">
        <Icon name="alert" size={32} />
        <h2>{board.status === 'gone' ? 'This board was deleted' : 'Board not available'}</h2>
        <p className="muted">{board.status === 'gone' ? 'Another administrator removed it.' : 'It may not exist, or you may not have access to it.'}</p>
        <Link className="btn btn-primary" to="/">Back to boards</Link>
      </div>
    );
  }
  if (board.status === 'loading' || !board.board) {
    return (
      <div className="page board-page">
        <div className="skeleton-columns">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton skeleton-col" />)}</div>
      </div>
    );
  }

  return (
    <div className="board-page">
      <header className="board-head">
        <Link to="/" className="back-link" aria-label="Back to boards"><Icon name="back" /></Link>
        <div className="board-title">
          <h1>{board.board.name}</h1>
          {board.board.description && <p>{board.board.description}</p>}
        </div>
        <span className="spacer" />
        <span className="muted small hide-sm">{summary.total} cards</span>
        <div className="btn-group">
          <button className="btn btn-icon" onClick={history.undo} disabled={!history.canUndo} title={history.undoLabel ? `Undo: ${history.undoLabel} (Ctrl/Cmd+Z)` : 'Nothing to undo'} aria-label="Undo">
            <Icon name="undo" /> <span className="hide-sm">Undo</span>
          </button>
          <button className="btn btn-icon" onClick={history.redo} disabled={!history.canRedo} title={history.redoLabel ? `Redo: ${history.redoLabel} (Ctrl/Cmd+Shift+Z)` : 'Nothing to redo'} aria-label="Redo">
            <Icon name="redo" /> <span className="hide-sm">Redo</span>
          </button>
        </div>
        {canManage && (
          <button className="btn" onClick={() => setAddingColumn(true)}>
            <Icon name="plus" /> <span className="hide-sm">Column</span>
          </button>
        )}
        <button className={`btn ${panel === 'activity' ? 'btn-active' : ''}`} onClick={() => setPanel(panel ? null : 'activity')} aria-pressed={panel === 'activity'}>
          <Icon name="activity" /> <span className="hide-sm">Activity</span>
        </button>
      </header>

      <KanbanBoard
        columns={board.columns}
        tasksByColumn={board.tasksByColumn}
        canManage={canManage}
        selectedId={selectedId}
        flash={board.flash}
        onMove={moveCard}
        onOpen={(id) => {
          setSelectedId(id);
          setPanel(null);
        }}
        onCreate={createCard}
        onRenameColumn={renameColumn}
        onDeleteColumn={setDeleting}
      />

      {selected && (
        <TaskDetails
          key={selected.id}
          task={selected}
          columns={board.columns}
          members={members}
          me={user.id}
          canAssignAnyone={canManage}
          canDelete={canDeleteSelected}
          onClose={() => setSelectedId(null)}
          onSave={saveCard}
          onMove={(id, target) => moveCard(id, target)}
          onDelete={deleteCard}
        />
      )}

      {panel === 'activity' && !selected && (
        <aside className="drawer drawer-activity" aria-label="Board activity">
          <header className="drawer-head">
            <h2>Activity</h2>
            <span className="spacer" />
            <button className="icon-btn" aria-label="Close activity" onClick={() => setPanel(null)}><Icon name="x" /></button>
          </header>
          <div className="drawer-body">
            <ActivityLog entries={feed.entries} loading={feed.loading} empty="No activity on this board yet." />
          </div>
        </aside>
      )}

      {addingColumn && (
        <Modal title="Add column" onClose={() => setAddingColumn(false)}>
          <form className="form" onSubmit={addColumn}>
            <label className="field"><span>Column name</span><input required value={columnName} onChange={(e) => setColumnName(e.target.value)} maxLength={80} placeholder="Blocked" /></label>
            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setAddingColumn(false)}>Cancel</button>
              <button className="btn btn-primary" disabled={!columnName.trim()}>Add column</button>
            </div>
          </form>
        </Modal>
      )}
      {deleting && (
        <ConfirmDialog
          title={`Delete “${deleting.name}”?`}
          message="Only empty columns can be deleted. Move or delete its cards first if this fails."
          onConfirm={confirmDeleteColumn}
          onClose={() => setDeleting(null)}
        />
      )}
    </div>
  );
}
