import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import ActivityLog from '../components/ActivityLog.jsx';
import Icon from '../components/Icon.jsx';
import Modal from '../components/Modal.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { ROLE_LABEL } from '../lib/format.js';
import { api } from '../services/api.js';
import { getSocket } from '../services/socket.js';

function CreateOrganization() {
  const { reload } = useAuth();
  const toast = useToast();
  const [form, setForm] = useState({ name: '', firstTenantName: '' });
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.createOrganization({ name: form.name, firstTenantName: form.firstTenantName || undefined });
      await reload();
    } catch (err) {
      toast.push(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="empty-state">
      <Icon name="building" size={32} />
      <h2>You're not part of an organization yet</h2>
      <p className="muted">Ask an administrator to add you, or create your own organization. You'll be its Org Admin and can add branches and people.</p>
      <form onSubmit={submit} className="form form-inline-card">
        <label className="field"><span>Organization name</span><input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="ABC Technologies" maxLength={120} /></label>
        <label className="field"><span>First branch (optional)</span><input value={form.firstTenantName} onChange={(e) => setForm({ ...form, firstTenantName: e.target.value })} placeholder="Hyderabad" maxLength={120} /></label>
        <button className="btn btn-primary" disabled={busy}>Create organization</button>
      </form>
    </div>
  );
}

function NewBoardModal({ tenantId, onClose, onCreated }) {
  const toast = useToast();
  const [form, setForm] = useState({ name: '', description: '' });
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const board = await api.createBoard({ tenantId, name: form.name, description: form.description });
      onCreated(board);
    } catch (err) {
      toast.push(err.message, 'error');
      setBusy(false);
    }
  };
  return (
    <Modal title="New board" onClose={onClose}>
      <form onSubmit={submit} className="form">
        <label className="field"><span>Name</span><input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={120} placeholder="Website Development" /></label>
        <label className="field"><span>Description</span><textarea rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} maxLength={2000} /></label>
        <p className="muted small">Starts with To Do, In Progress, Testing and Done columns. You can change them later.</p>
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || !form.name.trim()}>Create board</button>
        </div>
      </form>
    </Modal>
  );
}

function NewBranch({ org }) {
  const { reload } = useAuth();
  const toast = useToast();
  const [name, setName] = useState('');
  return (
    <div className="empty-state">
      <Icon name="branch" size={32} />
      <h2>{org.name} has no branches yet</h2>
      <p className="muted">Create the first branch (tenant). Each branch gets its own boards, people and activity.</p>
      <form
        className="form form-inline-card"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api.createTenant({ organizationId: org.id, name });
            await reload();
          } catch (err) {
            toast.push(err.message, 'error');
          }
        }}
      >
        <label className="field"><span>Branch name</span><input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Hyderabad" maxLength={120} /></label>
        <button className="btn btn-primary">Create branch</button>
      </form>
    </div>
  );
}

export default function Dashboard() {
  const { organizations } = useAuth();
  const { org, tenant, role, isOrgAdmin, presence, joined } = useWorkspace();
  const [boards, setBoards] = useState(null);
  const [activity, setActivity] = useState({ loading: true, entries: [] });
  const [creating, setCreating] = useState(false);
  const canManage = role === 'tenant_admin' || role === 'org_admin';
  const tenantId = tenant?.id;

  const loadBoards = useCallback(async () => {
    if (!tenantId) return;
    try {
      setBoards((await api.boards(tenantId)).boards);
    } catch {
      setBoards([]);
    }
  }, [tenantId]);

  useEffect(() => {
    setBoards(null);
    setActivity({ loading: true, entries: [] });
    if (!tenantId) return undefined;
    loadBoards();
    let live = true;
    api.tenantActivity(tenantId, { limit: 12 }).then((r) => live && setActivity({ loading: false, entries: r.activity })).catch(() => live && setActivity({ loading: false, entries: [] }));
    return () => {
      live = false;
    };
  }, [tenantId, loadBoards]);

  // keep the board list and feed live
  useEffect(() => {
    const socket = getSocket();
    let timer;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(loadBoards, 250);
    };
    const onActivity = ({ entry }) => setActivity((a) => ({ ...a, entries: [entry, ...a.entries.filter((e) => e.id !== entry.id)].slice(0, 12) }));
    const events = ['board:created', 'board:updated', 'board:deleted', 'task:created', 'task:deleted', 'task:restored'];
    events.forEach((e) => socket.on(e, refresh));
    socket.on('activity:new', onActivity);
    return () => {
      clearTimeout(timer);
      events.forEach((e) => socket.off(e, refresh));
      socket.off('activity:new', onActivity);
    };
  }, [loadBoards]);

  if (organizations.length === 0) return <CreateOrganization />;
  if (!tenant) return isOrgAdmin ? <NewBranch org={org} /> : <div className="empty-state"><h2>No branch access yet</h2><p className="muted">An administrator needs to add you to a branch of {org.name}.</p></div>;

  const totalTasks = boards?.reduce((n, b) => n + b.taskCount, 0) ?? 0;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">{org.name}</p>
          <h1>{tenant.name}</h1>
        </div>
        <span className={`badge badge-${role}`}>{ROLE_LABEL[role]}</span>
        <span className="spacer" />
        {canManage && (
          <button className="btn btn-primary" onClick={() => setCreating(true)}>
            <Icon name="plus" /> New board
          </button>
        )}
      </header>

      <div className="stats">
        <div className="stat"><span>Boards</span><strong>{boards ? boards.length : '–'}</strong></div>
        <div className="stat"><span>Open cards</span><strong>{boards ? totalTasks : '–'}</strong></div>
        <div className="stat"><span>Online now</span><strong>{joined ? presence.length : '–'}</strong></div>
      </div>

      <div className="dash-grid">
        <section>
          <h2 className="section-title">Boards</h2>
          {boards === null ? (
            <div className="skeleton-grid">{[0, 1, 2].map((i) => <div key={i} className="skeleton" />)}</div>
          ) : boards.length === 0 ? (
            <div className="empty-inline">
              <p>No boards in {tenant.name} yet.</p>
              {canManage ? <button className="btn btn-primary" onClick={() => setCreating(true)}>Create the first board</button> : <p className="muted small">An admin of this branch can create one.</p>}
            </div>
          ) : (
            <div className="board-grid">
              {boards.map((b) => (
                <Link key={b.id} to={`/boards/${b.id}`} className="board-tile">
                  <h3>{b.name}</h3>
                  <p>{b.description || 'No description'}</p>
                  <span className="tile-foot"><Icon name="grid" size={14} /> {b.taskCount} {b.taskCount === 1 ? 'card' : 'cards'}</span>
                </Link>
              ))}
            </div>
          )}
        </section>

        <aside>
          <h2 className="section-title">Recent activity in {tenant.name}</h2>
          <div className="panel">
            <ActivityLog entries={activity.entries} loading={activity.loading} empty="Nothing has happened yet." />
          </div>
        </aside>
      </div>

      {creating && (
        <NewBoardModal
          tenantId={tenant.id}
          onClose={() => setCreating(false)}
          onCreated={(board) => {
            setCreating(false);
            setBoards((list) => (list ? [...list.filter((b) => b.id !== board.id), board] : [board]));
          }}
        />
      )}
    </div>
  );
}
