import { useDroppable } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useRef, useState } from 'react';
import Icon from './Icon.jsx';
import TaskCard from './TaskCard.jsx';

function SortableCard({ task, onOpen, selected, flashKey, disabled }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id, disabled });
  return (
    <TaskCard
      task={task}
      innerRef={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      ghost={isDragging}
      selected={selected}
      flashKey={flashKey}
      onOpen={onOpen}
      wrapperProps={{ ...attributes, ...listeners }}
    />
  );
}

function Composer({ onSubmit, onCancel }) {
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef(null);

  const submit = async () => {
    const value = title.trim();
    if (!value || busy) return;
    setBusy(true);
    try {
      await onSubmit(value);
      setTitle('');
      ref.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="composer">
      <textarea
        ref={ref}
        autoFocus
        rows={2}
        value={title}
        maxLength={200}
        placeholder="What needs to be done?"
        aria-label="New card title"
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
          if (e.key === 'Escape') onCancel();
        }}
      />
      <div className="composer-actions">
        <button className="btn btn-primary btn-sm" onClick={submit} disabled={!title.trim() || busy}>Add card</button>
        <button className="btn btn-ghost btn-sm" onClick={onCancel}>Done</button>
      </div>
    </div>
  );
}

export default function BoardColumn({ column, taskIds, tasks, canManage, selectedId, flash, onOpen, onCreate, onRename, onDelete }) {
  const { setNodeRef, isOver } = useDroppable({ id: column.id });
  const [composing, setComposing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(column.name);

  const commitName = () => {
    setEditing(false);
    const value = name.trim();
    if (value && value !== column.name) onRename(column.id, value);
    else setName(column.name);
  };

  return (
    <section className={`column ${isOver ? 'is-over' : ''}`} aria-label={column.name}>
      <header className="column-head">
        {editing ? (
          <input
            className="column-rename"
            autoFocus
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitName();
              if (e.key === 'Escape') {
                setName(column.name);
                setEditing(false);
              }
            }}
          />
        ) : (
          <h3
            className={canManage ? 'is-editable' : ''}
            title={canManage ? 'Click to rename' : undefined}
            onClick={() => canManage && (setName(column.name), setEditing(true))}
          >
            {column.name}
          </h3>
        )}
        <span className="count">{taskIds.length}</span>
        <span className="spacer" />
        {canManage && (
          <button className="icon-btn column-delete" aria-label={`Delete column ${column.name}`} title="Delete column" onClick={() => onDelete(column)}>
            <Icon name="trash" size={14} />
          </button>
        )}
      </header>

      <SortableContext items={taskIds} strategy={verticalListSortingStrategy}>
        <div className="column-body" ref={setNodeRef}>
          {taskIds.map((id) =>
            tasks[id] ? (
              <SortableCard key={id} task={tasks[id]} onOpen={onOpen} selected={selectedId === id} flashKey={flash[id] ?? 0} />
            ) : null,
          )}
          {taskIds.length === 0 && !composing && <div className="column-empty">Drop cards here</div>}
        </div>
      </SortableContext>

      <footer className="column-foot">
        {composing ? (
          <Composer onSubmit={(title) => onCreate(column.id, title)} onCancel={() => setComposing(false)} />
        ) : (
          <button className="add-card" onClick={() => setComposing(true)}>
            <Icon name="plus" size={14} /> Add card
          </button>
        )}
      </footer>
    </section>
  );
}
