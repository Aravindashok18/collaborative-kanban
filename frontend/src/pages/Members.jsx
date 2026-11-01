import { useCallback, useEffect, useState } from 'react';
import Avatar from '../components/Avatar.jsx';
import Icon from '../components/Icon.jsx';
import { ConfirmDialog } from '../components/Modal.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { ROLE_LABEL } from '../lib/format.js';
import { api } from '../services/api.js';

const CAPABILITIES = [
  ['View boards, cards and activity in their branch', true, true, true],
  ['Create, edit and move cards', true, true, true],
  ['Assign cards to anyone in the branch', true, true, false],
  ['Delete cards', 'any', 'any', 'own'],
  ['Create and manage boards and columns', true, true, false],
  ['Add and remove branch members', true, true, false],
  ['Create, rename and delete branches', true, false, false],
  ['Manage organization admins and settings', true, false, false],
  ['Access every branch of the organization', true, false, false],
];

const cell = (v) => (v === true ? <Icon name="check" className="yes" /> : v === false ? <span className="no">–</span> : <span className="partial">{v === 'own' ? 'own only' : 'all'}</span>);

export default function Members() {
  const { user } = useAuth();
  const { tenant, role, membersEpoch } = useWorkspace();
  const toast = useToast();
  const [members, setMembers] = useState(null);
  const [form, setForm] = useState({ email: '', role: 'member' });
  const [removing, setRemoving] = useState(null);
  const canManage = role === 'tenant_admin' || role === 'org_admin';
  const tenantId = tenant?.id;

  const load = useCallback(async () => {
    if (!tenantId) return;
    try {
      setMembers((await api.tenantMembers(tenantId)).members);
    } catch (err) {
      toast.push(err.message, 'error');
    }
  }, [tenantId, toast]);

  useEffect(() => {
    setMembers(null);
    load();
  }, [load, membersEpoch]);

  if (!tenant) return <div className="empty-state"><h2>Select a branch first</h2></div>;

  const add = async (e) => {
    e.preventDefault();
    try {
      await api.addTenantMember(tenant.id, form);
      setForm({ email: '', role: 'member' });
      toast.push('Member added.', 'ok');
      load();
    } catch (err) {
      toast.push(err.message, 'error');
    }
  };

  const changeRole = async (m, next) => {
    try {
      await api.updateMembership(m.id, next);
      load();
    } catch (err) {
      toast.push(err.message, 'error');
    }
  };

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">{tenant.name}</p>
          <h1>Members</h1>
        </div>
      </header>

      <div className="dash-grid">
        <section>
          {canManage && (
            <form className="panel add-member" onSubmit={add}>
              <h2 className="section-title">Add a member</h2>
              <p className="muted small">They need an account first. Roles are enforced by the server on every request.</p>
              <div className="add-member-row">
                <input type="email" required placeholder="colleague@company.com" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} aria-label="Email" />
                <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} aria-label="Role">
                  <option value="member">Member</option>
                  <option value="tenant_admin">Tenant Admin</option>
                </select>
                <button className="btn btn-primary">Add</button>
              </div>
            </form>
          )}

          <ul className="member-list">
            {members === null && <li className="muted">Loading…</li>}
            {members?.map((m) => (
              <li key={m.id}>
                <Avatar user={m.user} />
                <div className="member-info">
                  <strong>{m.user.name}{m.user.id === user.id ? ' (you)' : ''}</strong>
                  <span>{m.user.email}</span>
                </div>
                <span className="spacer" />
                {m.viaOrganization ? (
                  <span className="badge badge-org_admin" title="Access comes from the organization-level role">{ROLE_LABEL[m.role]} · all branches</span>
                ) : canManage ? (
                  <select value={m.role} onChange={(e) => changeRole(m, e.target.value)} aria-label={`Role of ${m.user.name}`}>
                    <option value="member">Member</option>
                    <option value="tenant_admin">Tenant Admin</option>
                  </select>
                ) : (
                  <span className={`badge badge-${m.role}`}>{ROLE_LABEL[m.role]}</span>
                )}
                {canManage && !m.viaOrganization && (
                  <button className="icon-btn" aria-label={`Remove ${m.user.name}`} title="Remove from branch" onClick={() => setRemoving(m)}>
                    <Icon name="trash" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>

        <aside>
          <h2 className="section-title">What each role can do</h2>
          <div className="panel table-panel">
            <table className="matrix">
              <thead>
                <tr><th /><th>Org Admin</th><th>Tenant Admin</th><th>Member</th></tr>
              </thead>
              <tbody>
                {CAPABILITIES.map(([label, a, b, c]) => (
                  <tr key={label}>
                    <td>{label}</td><td>{cell(a)}</td><td>{cell(b)}</td><td>{cell(c)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </aside>
      </div>

      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.user.name}?`}
          message={`They lose access to ${tenant.name} immediately, including any live connection.`}
          confirmLabel="Remove"
          onConfirm={async () => {
            try {
              await api.removeMembership(removing.id);
              load();
            } catch (err) {
              toast.push(err.message, 'error');
            }
          }}
          onClose={() => setRemoving(null)}
        />
      )}
    </div>
  );
}
