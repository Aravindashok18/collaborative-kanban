import { useCallback, useEffect, useMemo, useState } from 'react';
import { useToast } from '../context/ToastContext.jsx';
import { PRIORITIES, fieldLabel, fullDate } from '../lib/format.js';
import { changedFields, threeWayMerge } from '../lib/merge.js';
import { api } from '../services/api.js';
import ActivityLog from './ActivityLog.jsx';
import Avatar from './Avatar.jsx';
import Icon from './Icon.jsx';
import Modal, { ConfirmDialog } from './Modal.jsx';

const toForm = (t) => ({
  title: t.title,
  description: t.description ?? '',
  assignedTo: t.assignedTo ?? '',
  priority: t.priority,
  dueDate: t.dueDate ?? '',
  labels: (t.labels ?? []).join(', '),
});

const fromForm = (f) => ({
  title: f.title.trim(),
  description: f.description,
  assignedTo: f.assignedTo || null,
  priority: f.priority,
  dueDate: f.dueDate || null,
  labels: [...new Set(f.labels.split(',').map((s) => s.trim()).filter(Boolean))].slice(0, 10),
});

const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k]]));

function display(field, value, members) {
  if (field === 'assignedTo') return members.find((m) => m.id === value)?.name ?? 'Unassigned';
  if (field === 'labels') return (value ?? []).join(', ') || 'None';
  if (field === 'dueDate') return value ?? 'None';
  return value === '' || value == null ? 'Empty' : String(value);
}

/** Shown only when both people changed the same field to different values. */
function ConflictDialog({ conflict, members, onResolve, onCancel }) {
  const [choice, setChoice] = useState(() => Object.fromEntries(conflict.conflicts.map((c) => [c.field, 'theirs'])));
  const merged = Object.keys(conflict.merged);
  return (
    <Modal
      title="This card was changed while you were editing"
      onClose={onCancel}
      wide
      footer={
        <>
          <button className="btn" onClick={onCancel}>Keep editing</button>
          <button className="btn btn-primary" onClick={() => onResolve(choice)}>Save my choices</button>
        </>
      }
    >
      <p className="muted">
        Someone else saved this card first. You both changed the fields below, so pick which version to keep.
        {merged.length > 0 && ` Your other changes (${merged.map(fieldLabel).join(', ')}) don't overlap and will be kept.`}
      </p>
      <div className="conflicts">
        {conflict.conflicts.map(({ field, mine, theirs }) => (
          <fieldset key={field} className="conflict">
            <legend>{fieldLabel(field)}</legend>
            {[
              ['theirs', 'Their version', theirs],
              ['mine', 'Your version', mine],
            ].map(([key, label, value]) => (
              <label key={key} className={`conflict-option ${choice[field] === key ? 'is-picked' : ''}`}>
                <input type="radio" name={field} checked={choice[field] === key} onChange={() => setChoice({ ...choice, [field]: key })} />
                <span>
                  <strong>{label}</strong>
                  <span className="conflict-value">{display(field, value, members)}</span>
                </span>
              </label>
            ))}
          </fieldset>
        ))}
      </div>
    </Modal>
  );
}

export default function TaskDetails({ task, columns, members, me, canAssignAnyone, canDelete, onClose, onSave, onMove, onDelete }) {
  const toast = useToast();
  const [base, setBase] = useState(task); // the version I started editing from
  const [form, setForm] = useState(() => toForm(task));
  const [remote, setRemote] = useState(null); // newer version saved by someone else while I have unsaved edits
  const [conflict, setConflict] = useState(null);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [history, setHistory] = useState({ loading: true, entries: [] });

  const mine = useMemo(() => fromForm(form), [form]);
  const dirtyFields = useMemo(() => changedFields(base, mine), [base, mine]);
  const dirty = dirtyFields.length > 0;

  // A newer version arrived over the socket. Adopt it silently unless that would clobber my draft.
  useEffect(() => {
    if (task.version <= base.version) return;
    if (!dirty) {
      setBase(task);
      setForm(toForm(task));
      setRemote(null);
    } else {
      setRemote(task);
    }
  }, [task, base.version, dirty]);

  // history of this card, refreshed whenever the card changes
  useEffect(() => {
    let live = true;
    api
      .taskActivity(task.id)
      .then((r) => live && setHistory({ loading: false, entries: r.activity }))
      .catch(() => live && setHistory({ loading: false, entries: [] }));
    return () => {
      live = false;
    };
  }, [task.id, task.version]);

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const adopt = useCallback((saved) => {
    setBase(saved);
    setForm(toForm(saved));
    setRemote(null);
  }, []);

  /** Saves; on a version conflict tries an automatic three-way merge before asking the user. */
  const save = useCallback(async () => {
    if (!dirty || saving) return;
    if (!mine.title) return toast.push('A card needs a title.', 'error');
    setSaving(true);
    let expected = base.version;
    let patch = pick(mine, dirtyFields);
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const saved = await onSave(task.id, expected, patch);
          adopt(saved);
          if (attempt > 0) toast.push('Saved. Your changes were merged with what someone else changed.', 'ok');
          return;
        } catch (err) {
          if (err.status !== 409 || !err.current) throw err;
          const { merged, conflicts } = threeWayMerge(base, mine, err.current);
          if (conflicts.length > 0) {
            setConflict({ theirs: err.current, merged, conflicts });
            return;
          }
          if (Object.keys(merged).length === 0) {
            adopt(err.current); // everything I changed was already changed the same way
            toast.push('Someone already made the same changes.', 'info');
            return;
          }
          expected = err.current.version;
          patch = merged;
        }
      }
      toast.push('The card keeps changing. Try saving again in a moment.', 'warn');
    } catch (err) {
      if (err.status === 410) toast.push('This card was deleted by someone else.', 'warn');
      else toast.push(err.message ?? 'Could not save.', 'error');
    } finally {
      setSaving(false);
    }
  }, [dirty, saving, mine, dirtyFields, base, task.id, onSave, adopt, toast]);

  const resolve = async (choice) => {
    const { theirs, merged, conflicts } = conflict;
    const patch = { ...merged };
    for (const c of conflicts) if (choice[c.field] === 'mine') patch[c.field] = c.mine;
    setConflict(null);
    setSaving(true);
    try {
      const saved = Object.keys(patch).length ? await onSave(task.id, theirs.version, patch) : theirs;
      adopt(saved);
      toast.push('Saved with your choices.', 'ok');
    } catch (err) {
      if (err.status === 409 && err.current) {
        setBase(err.current);
        setRemote(err.current);
        toast.push('It changed again while you were deciding. Review and save again.', 'warn');
      } else toast.push(err.message ?? 'Could not save.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const requestClose = () => (dirty ? setConfirm('discard') : onClose());

  useEffect(() => {
    const onKey = (e) => {
      if (conflict || confirm) return;
      if (e.key === 'Escape') requestClose();
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') save();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const assignable = canAssignAnyone ? members : members.filter((m) => m.id === me || m.id === base.assignedTo);

  return (
    <>
      <div className="drawer-backdrop" onMouseDown={requestClose} />
      <aside className="drawer" role="dialog" aria-label="Task details">
        <header className="drawer-head">
          <span className="muted small">Card details</span>
          <span className="spacer" />
          {canDelete && (
            <button className="icon-btn" aria-label="Delete card" title="Delete card" onClick={() => setConfirm('delete')}>
              <Icon name="trash" />
            </button>
          )}
          <button className="icon-btn" aria-label="Close" onClick={requestClose}>
            <Icon name="x" />
          </button>
        </header>

        <div className="drawer-body">
          {remote && (
            <div className="notice" role="status">
              <Icon name="alert" />
              <div>
                <strong>Someone updated this card.</strong>
                <p>You have unsaved edits. When you save, only fields you both changed need a decision.</p>
              </div>
              <button className="btn btn-sm" onClick={() => adopt(remote)}>Discard mine, load latest</button>
            </div>
          )}

          <label className="field">
            <span>Title</span>
            <input value={form.title} onChange={set('title')} maxLength={200} className="title-input" />
          </label>

          <label className="field">
            <span>Description</span>
            <textarea value={form.description} onChange={set('description')} rows={5} maxLength={10000} placeholder="Add more detail…" />
          </label>

          <div className="field-grid">
            <label className="field">
              <span>Status</span>
              <select value={task.columnId} onChange={(e) => onMove(task.id, { columnId: e.target.value })} disabled={task.pending}>
                {columns.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Priority</span>
              <select value={form.priority} onChange={set('priority')}>
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Assignee</span>
              <select value={form.assignedTo} onChange={set('assignedTo')}>
                <option value="">Unassigned</option>
                {assignable.map((m) => (
                  <option key={m.id} value={m.id}>{m.name}{m.id === me ? ' (you)' : ''}</option>
                ))}
              </select>
              {!canAssignAnyone && <small className="muted">Members can assign cards to themselves.</small>}
            </label>
            <label className="field">
              <span>Due date</span>
              <input type="date" value={form.dueDate} onChange={set('dueDate')} />
            </label>
          </div>

          <label className="field">
            <span>Labels</span>
            <input value={form.labels} onChange={set('labels')} placeholder="frontend, bug" />
          </label>

          <dl className="meta">
            <div><dt>Created</dt><dd>{fullDate(task.createdAt)}</dd></div>
            <div><dt>Last updated</dt><dd>{fullDate(task.updatedAt)}</dd></div>
            <div><dt>Version</dt><dd>v{task.version}</dd></div>
            {task.assignee && (
              <div><dt>Assigned to</dt><dd className="meta-person"><Avatar user={task.assignee} size="sm" /> {task.assignee.name}</dd></div>
            )}
          </dl>

          <section>
            <h3 className="section-title">History</h3>
            <ActivityLog entries={history.entries} loading={history.loading} />
          </section>
        </div>

        {dirty && (
          <footer className="drawer-foot">
            <span className="muted small">{dirtyFields.map(fieldLabel).join(', ')} changed</span>
            <span className="spacer" />
            <button className="btn" onClick={() => setForm(toForm(base))} disabled={saving}>Discard</button>
            <button className="btn btn-primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</button>
          </footer>
        )}
      </aside>

      {conflict && <ConflictDialog conflict={conflict} members={members} onResolve={resolve} onCancel={() => { setConflict(null); setRemote(conflict.theirs); }} />}
      {confirm === 'discard' && (
        <ConfirmDialog title="Discard unsaved changes?" message="Your edits to this card haven't been saved." confirmLabel="Discard" onConfirm={onClose} onClose={() => setConfirm(null)} />
      )}
      {confirm === 'delete' && (
        <ConfirmDialog title="Delete this card?" message="It disappears for everyone on the board. You can undo this right after." onConfirm={() => onDelete(task.id)} onClose={() => setConfirm(null)} />
      )}
    </>
  );
}
