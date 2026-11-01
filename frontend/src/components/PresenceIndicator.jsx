import { useAuth } from '../context/AuthContext.jsx';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import Avatar from './Avatar.jsx';

/** Who is online in the current branch right now (multiple tabs count as one person). */
export default function PresenceIndicator({ boardId }) {
  const { user } = useAuth();
  const { presence, joined } = useWorkspace();
  if (!joined) return null;
  const sorted = [...presence].sort((a, b) => (a.id === user.id ? -1 : b.id === user.id ? 1 : 0));
  const shown = sorted.slice(0, 5);
  const extra = sorted.length - shown.length;
  const names = sorted.map((u) => `${u.name}${u.id === user.id ? ' (you)' : ''}${boardId && u.boardIds.includes(boardId) ? ' · on this board' : ''}`).join('\n');

  return (
    <div className="presence" title={names} aria-label={`${sorted.length} online`}>
      <div className="presence-stack">
        {shown.map((u) => (
          <Avatar key={u.id} user={u} online title={`${u.name}${u.id === user.id ? ' (you)' : ''}`} />
        ))}
        {extra > 0 && <span className="avatar avatar-md avatar-more">+{extra}</span>}
      </div>
      <span className="presence-count">{sorted.length} online</span>
    </div>
  );
}
