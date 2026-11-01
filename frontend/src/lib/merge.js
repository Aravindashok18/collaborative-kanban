// Three-way merge of a task edit.
//   base   : the task as it was when I started editing
//   mine   : my edited field values
//   theirs : the latest task from the server (what someone else saved meanwhile)
// A field I changed is safe to apply when nobody else touched it. Only fields changed
// by BOTH of us to different values need a human decision.

export const EDITABLE_FIELDS = ['title', 'description', 'assignedTo', 'priority', 'dueDate', 'labels'];

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function threeWayMerge(base, mine, theirs, fields = EDITABLE_FIELDS) {
  const merged = {};
  const conflicts = [];
  for (const field of fields) {
    if (same(mine[field], base[field])) continue; // I did not change it
    if (same(theirs[field], base[field]) || same(theirs[field], mine[field])) merged[field] = mine[field];
    else conflicts.push({ field, mine: mine[field], theirs: theirs[field] });
  }
  return { merged, conflicts };
}

export const changedFields = (base, mine, fields = EDITABLE_FIELDS) =>
  fields.filter((f) => !same(mine[f], base[f]));

export const sameValue = same;
