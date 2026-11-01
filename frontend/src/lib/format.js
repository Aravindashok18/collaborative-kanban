export const initials = (name = '?') =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('');

// Stable colour per person, so the same avatar looks the same on every screen.
export function hueOf(key = '') {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % 360;
  return h;
}

export const ROLE_LABEL = { org_admin: 'Org Admin', tenant_admin: 'Tenant Admin', member: 'Member' };
export const PRIORITIES = ['low', 'medium', 'high', 'urgent'];

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** 'YYYY-MM-DD' -> { label, tone } where tone is 'overdue' | 'soon' | 'normal'. */
export function dueInfo(dueDate) {
  if (!dueDate) return null;
  const [y, m, d] = dueDate.split('-').map(Number);
  const due = new Date(y, m - 1, d);
  const days = Math.round((due - startOfDay(new Date())) / 86400000);
  const label = due.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  if (days < 0) return { label, tone: 'overdue', hint: `${-days} day${days === -1 ? '' : 's'} overdue` };
  if (days === 0) return { label: 'Today', tone: 'soon', hint: 'Due today' };
  if (days <= 2) return { label, tone: 'soon', hint: `Due in ${days} day${days === 1 ? '' : 's'}` };
  return { label, tone: 'normal', hint: `Due ${label}` };
}

export function timeAgo(iso) {
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export const fullDate = (iso) =>
  new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** One-line, human description of an activity record. */
export function describeActivity(a) {
  const d = a.details ?? {};
  const who = a.user?.name ?? 'Someone';
  const title = d.title ? `“${d.title}”` : 'a task';
  switch (`${a.entityType}:${a.action}`) {
    case 'task:created':
      return { who, text: `created ${title}${d.column?.name ? ` in ${d.column.name}` : ''}` };
    case 'task:moved':
      return {
        who,
        text: d.reordered ? `reordered ${title} in ${d.to?.name}` : `moved ${title} from ${d.from?.name} to ${d.to?.name}`,
      };
    case 'task:assigned':
      return { who, text: `assigned ${title} to ${d.changes?.assignedTo?.to ?? 'nobody'}` };
    case 'task:updated': {
      const fields = Object.keys(d.changes ?? {});
      return { who, text: `updated ${fields.length ? fields.map(prettyField).join(', ') : 'details'} of ${title}` };
    }
    case 'task:deleted':
      return { who, text: `deleted ${title}` };
    case 'task:restored':
      return { who, text: `restored ${title}` };
    case 'board:created':
      return { who, text: `created board “${d.name}”` };
    case 'board:updated':
      return { who, text: `updated board “${d.name}”` };
    case 'board:deleted':
      return { who, text: `deleted board “${d.name}”` };
    case 'column:created':
      return { who, text: `added column “${d.name}”` };
    case 'column:updated':
      return { who, text: `renamed column “${d.from}” to “${d.name}”` };
    case 'column:deleted':
      return { who, text: `removed column “${d.name}”` };
    case 'membership:member_added':
      return { who, text: `added ${d.name} as ${ROLE_LABEL[d.role] ?? d.role}` };
    case 'membership:role_changed':
      return { who, text: `changed ${d.name} from ${ROLE_LABEL[d.from]} to ${ROLE_LABEL[d.to]}` };
    case 'membership:member_removed':
      return { who, text: `removed ${d.name}` };
    case 'tenant:updated':
      return { who, text: `renamed the branch to “${d.name}”` };
    default:
      return { who, text: `${a.action} ${a.entityType}` };
  }
}

const FIELD_NAMES = { title: 'the title', description: 'the description', assignedTo: 'the assignee', priority: 'the priority', dueDate: 'the due date', labels: 'the labels' };
const prettyField = (f) => FIELD_NAMES[f] ?? f;
export const fieldLabel = (f) => ({ title: 'Title', description: 'Description', assignedTo: 'Assignee', priority: 'Priority', dueDate: 'Due date', labels: 'Labels' })[f] ?? f;
