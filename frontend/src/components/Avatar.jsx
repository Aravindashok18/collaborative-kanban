import { hueOf, initials } from '../lib/format.js';

export default function Avatar({ user, size = 'md', online = false, title }) {
  if (!user) return null;
  return (
    <span className={`avatar avatar-${size}`} style={{ '--h': hueOf(user.id ?? user.name) }} title={title ?? user.name}>
      {initials(user.name)}
      {online && <span className="avatar-dot" />}
    </span>
  );
}
