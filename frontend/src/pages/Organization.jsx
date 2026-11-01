import { useCallback, useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import Avatar from '../components/Avatar.jsx';
import Icon from '../components/Icon.jsx';
import { ConfirmDialog } from '../components/Modal.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { api } from '../services/api.js';

function TenantRow({ tenant, onRename, onDelete }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(tenant.name);
  const commit = async () => {
    setEditing(false);
    if (name.trim() && name.trim() !== tenant.name) await onRename(tenant, name.trim());
    else setName(tenant.name);
  };
  return (
    <li>
      <Icon name="branch" />
      {editing ? (
        <input autoFocus value={name} maxLength={120} onChange={(e) => setName(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' ? commit() : e.key === 'Escape' && (setName(tenant.name), setEditing(false))} />
      ) : (
        <strong>{tenant.name}</strong>
      )}
      <span className="spacer" />
      <button className="icon-btn" aria-label={`Rename ${tenant.name}`} title="Rename" onClick={() => setEditing(true)}><Icon name="edit" /></button>
      <button className="icon-btn" aria-label={`Delete ${tenant.name}`} title="Delete branch" onClick={() => onDelete(tenant)}><Icon name="trash" /></button>
    </li>
  );
}

export default function Organization() {
  const { user, reload } = useAuth();
  const { org, isOrgAdmin } = useWorkspace();
  const toast = useToast();
  const [admins, setAdmins] = useState([]);
  const [tenantName, setTenantName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [orgName, setOrgName] = useState(org?.name ?? '');
  const [deleting, setDeleting] = useState(null);

  const loadAdmins = useCallback(async () => {
    if (!org || !isOrgAdmin) return;
    try {
      const r = await api.orgMembers(org.id);
      setAdmins(r.members.filter((m) => m.role === 'org_admin'));
    } catch (err) {
      toast.push(err.message, 'error');
    }
  }, [org, isOrgAdmin, toast]);

  useEffect(() => {
    setOrgName(org?.name ?? '');
    loadAdmins();
  }, [org, loadAdmins]);

  if (!org || !isOrgAdmin) return <Navigate to="/" replace />;

  const run = async (fn, ok) => {
    try {
      await fn();
      if (ok) toast.push(ok, 'ok');
      await reload();
    } catch (err) {
      toast.push(err.message, 'error');
    }
  };

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">Organization</p>
          <h1>{org.name}</h1>
        </div>
      </header>

      <div className="dash-grid">
        <section className="stack">
          <form className="panel" onSubmit={(e) => { e.preventDefault(); run(() => api.updateOrganization(org.id, { name: orgName }), 'Organization renamed.'); }}>
            <h2 className="section-title">Name</h2>
            <div className="add-member-row">
              <input value={orgName} onChange={(e) => setOrgName(e.target.value)} maxLength={120} aria-label="Organization name" />
              <button className="btn" disabled={!orgName.trim() || orgName.trim() === org.name}>Save</button>
            </div>
          </form>

          <div className="panel">
            <h2 className="section-title">Branches (tenants)</h2>
            <p className="muted small">Each branch has its own boards, people and activity. Nothing is shared between branches except what you see here as an Org Admin.</p>
            <ul className="row-list">
              {org.tenants.map((t) => (
                <TenantRow key={t.id} tenant={t} onRename={(tenant, name) => run(() => api.updateTenant(tenant.id, { name }), 'Branch renamed.')} onDelete={setDeleting} />
              ))}
            </ul>
            <form className="add-member-row" onSubmit={(e) => { e.preventDefault(); run(async () => { await api.createTenant({ organizationId: org.id, name: tenantName }); setTenantName(''); }, 'Branch created.'); }}>
              <input required placeholder="New branch name, e.g. Chennai" value={tenantName} onChange={(e) => setTenantName(e.target.value)} maxLength={120} aria-label="New branch name" />
              <button className="btn btn-primary"><Icon name="plus" /> Add branch</button>
            </form>
          </div>
        </section>

        <aside>
          <div className="panel">
            <h2 className="section-title">Org Admins</h2>
            <p className="muted small">Org Admins can work in every branch of {org.name}.</p>
            <ul className="member-list compact">
              {admins.map((m) => (
                <li key={m.id}>
                  <Avatar user={m.user} size="sm" />
                  <div className="member-info"><strong>{m.user.name}{m.user.id === user.id ? ' (you)' : ''}</strong><span>{m.user.email}</span></div>
                  <span className="spacer" />
                  {admins.length > 1 && (
                    <button className="icon-btn" aria-label={`Remove ${m.user.name}`} onClick={() => run(async () => { await api.removeMembership(m.id); await loadAdmins(); }, 'Org Admin removed.')}><Icon name="trash" /></button>
                  )}
                </li>
              ))}
            </ul>
            <form className="add-member-row" onSubmit={(e) => { e.preventDefault(); run(async () => { await api.addOrgAdmin(org.id, adminEmail); setAdminEmail(''); await loadAdmins(); }, 'Org Admin added.'); }}>
              <input type="email" required placeholder="email of a registered user" value={adminEmail} onChange={(e) => setAdminEmail(e.target.value)} aria-label="Email" />
              <button className="btn">Add</button>
            </form>
          </div>
        </aside>
      </div>

      {deleting && (
        <ConfirmDialog
          title={`Delete branch “${deleting.name}”?`}
          message="This permanently deletes its boards, cards, activity and memberships. It cannot be undone."
          confirmLabel="Delete branch"
          onConfirm={() => run(() => api.deleteTenant(deleting.id), 'Branch deleted.')}
          onClose={() => setDeleting(null)}
        />
      )}
    </div>
  );
}
