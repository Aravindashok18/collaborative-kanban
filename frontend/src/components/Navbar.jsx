import { Link, NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { ROLE_LABEL } from '../lib/format.js';
import Avatar from './Avatar.jsx';
import Icon from './Icon.jsx';
import PresenceIndicator from './PresenceIndicator.jsx';

export function Logo() {
  return (
    <span className="logo" aria-hidden="true">
      <i /><i /><i />
    </span>
  );
}

function OrganizationSelector() {
  const { organizations } = useAuth();
  const { org, selectOrg } = useWorkspace();
  const navigate = useNavigate();
  if (!org) return null;
  return (
    <label className="org-select" title="Organization">
      <Icon name="building" />
      <span className="sr-only">Organization</span>
      <select
        value={org.id}
        onChange={(e) => {
          selectOrg(e.target.value);
          navigate('/');
        }}
        disabled={organizations.length < 2}
      >
        {organizations.map((o) => (
          <option key={o.id} value={o.id}>{o.name}</option>
        ))}
      </select>
      {organizations.length > 1 && <Icon name="chevron" size={14} />}
    </label>
  );
}

function TenantSwitcher() {
  const { org, tenant, selectTenant } = useWorkspace();
  const navigate = useNavigate();
  if (!org) return null;
  return (
    <div className="tenant-tabs" role="tablist" aria-label="Branch">
      <Icon name="branch" className="tenant-tabs-icon" />
      {org.tenants.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={t.id === tenant?.id}
          className={`tenant-tab ${t.id === tenant?.id ? 'is-active' : ''}`}
          onClick={() => {
            if (t.id !== tenant?.id) {
              selectTenant(t.id);
              navigate('/');
            }
          }}
        >
          {t.name}
        </button>
      ))}
    </div>
  );
}

export default function Navbar({ boardId }) {
  const { user, logout } = useAuth();
  const { org, tenant, role, isOrgAdmin } = useWorkspace();
  const navigate = useNavigate();

  return (
    <header className="topbar">
      <div className="topbar-row">
        <Link to="/" className="brand">
          <Logo />
          <span>Kanban Collab</span>
        </Link>
        <OrganizationSelector />
        <div className="spacer" />
        <PresenceIndicator boardId={boardId} />
        <div className="user-chip">
          <Avatar user={user} />
          <div className="user-chip-text">
            <strong>{user.name}</strong>
            <span>{role ? ROLE_LABEL[role] : 'No branch'}</span>
          </div>
          <button
            className="icon-btn"
            aria-label="Sign out"
            title="Sign out"
            onClick={async () => {
              await logout();
              navigate('/login');
            }}
          >
            <Icon name="logout" />
          </button>
        </div>
      </div>
      {org && (
        <div className="topbar-row topbar-row-2">
          <TenantSwitcher />
          <nav className="subnav" aria-label="Sections">
            <NavLink to="/" end><Icon name="grid" /> Boards</NavLink>
            {tenant && <NavLink to="/members"><Icon name="users" /> Members</NavLink>}
            {isOrgAdmin && <NavLink to="/organization"><Icon name="shield" /> Organization</NavLink>}
          </nav>
        </div>
      )}
    </header>
  );
}
