import { describeActivity, fullDate, timeAgo } from '../lib/format.js';
import Avatar from './Avatar.jsx';

export default function ActivityLog({ entries, loading, empty = 'No activity yet.' }) {
  if (loading && entries.length === 0) return <p className="muted small">Loading…</p>;
  if (entries.length === 0) return <p className="muted small">{empty}</p>;
  return (
    <ol className="activity">
      {entries.map((a) => {
        const { who, text } = describeActivity(a);
        return (
          <li key={a.id}>
            <Avatar user={a.user ?? { id: 'x', name: '?' }} size="sm" />
            <div>
              <p>
                <strong>{who}</strong> {text}
              </p>
              <time dateTime={a.createdAt} title={fullDate(a.createdAt)}>{timeAgo(a.createdAt)}</time>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
