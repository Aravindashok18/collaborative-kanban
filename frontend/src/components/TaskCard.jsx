import { useEffect, useState } from 'react';
import { dueInfo } from '../lib/format.js';
import Avatar from './Avatar.jsx';
import Icon from './Icon.jsx';

/** Presentational card; drag behaviour is attached by the sortable wrapper. */
export default function TaskCard({ task, overlay = false, ghost = false, selected = false, flashKey = 0, onOpen, wrapperProps = {}, innerRef, style }) {
  const [flashing, setFlashing] = useState(false);
  // a brief highlight when somebody else changes this card, so live updates are noticeable
  useEffect(() => {
    if (!flashKey) return undefined;
    setFlashing(true);
    const t = setTimeout(() => setFlashing(false), 1500);
    return () => clearTimeout(t);
  }, [flashKey]);

  const due = dueInfo(task.dueDate);
  const labels = task.labels ?? [];

  return (
    <article
      ref={innerRef}
      style={style}
      className={`card prio-${task.priority} ${overlay ? 'is-overlay' : ''} ${ghost ? 'is-ghost' : ''} ${selected ? 'is-selected' : ''} ${flashing ? 'is-flash' : ''} ${task.pending ? 'is-pending' : ''}`}
      aria-label={`${task.title}, ${task.priority} priority`}
      {...wrapperProps}
      onClick={() => onOpen?.(task.id)}
      onKeyDown={(e) => {
        wrapperProps.onKeyDown?.(e);
        if (e.key === 'Enter' && !e.defaultPrevented) onOpen?.(task.id);
      }}
    >
      <h4 className="card-title">{task.title}</h4>
      {task.description && <p className="card-desc">{task.description}</p>}
      {labels.length > 0 && (
        <div className="card-labels">
          {labels.slice(0, 3).map((l) => (
            <span key={l} className="label">{l}</span>
          ))}
          {labels.length > 3 && <span className="label label-more">+{labels.length - 3}</span>}
        </div>
      )}
      <div className="card-foot">
        <span className={`chip chip-prio-${task.priority}`}>{task.priority}</span>
        {due && (
          <span className={`chip chip-due chip-due-${due.tone}`} title={due.hint}>
            <Icon name="calendar" size={12} /> {due.label}
          </span>
        )}
        <span className="spacer" />
        {task.assignee && <Avatar user={task.assignee} size="sm" title={`Assigned to ${task.assignee.name}`} />}
      </div>
    </article>
  );
}
