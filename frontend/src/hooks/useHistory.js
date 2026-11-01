import { useCallback, useReducer, useRef, useState } from 'react';

/**
 * Undo / redo for one board session. Each entry carries async undo() and redo() callbacks
 * that re-issue the inverse operation through the normal, permission- and version-checked API,
 * so an undo can still be refused (e.g. the card was changed by someone else meanwhile).
 * A callback returns false when it could not be applied; the entry is then dropped.
 */
export function useHistory(limit = 50) {
  const undoStack = useRef([]);
  const redoStack = useRef([]);
  const [, rerender] = useReducer((n) => n + 1, 0);
  const [busy, setBusy] = useState(false);

  const push = useCallback(
    (entry) => {
      undoStack.current.push(entry);
      if (undoStack.current.length > limit) undoStack.current.shift();
      redoStack.current = []; // a new action invalidates the redo branch
      rerender();
    },
    [limit],
  );

  const run = useCallback(async (from, to, method) => {
    const entry = from.current.pop();
    if (!entry) return;
    setBusy(true);
    try {
      const ok = await entry[method]();
      if (ok !== false) to.current.push(entry);
    } catch {
      /* the entry is dropped; callers surface the error themselves */
    } finally {
      setBusy(false);
      rerender();
    }
  }, []);

  const undo = useCallback(() => run(undoStack, redoStack, 'undo'), [run]);
  const redo = useCallback(() => run(redoStack, undoStack, 'redo'), [run]);
  const clear = useCallback(() => {
    undoStack.current = [];
    redoStack.current = [];
    rerender();
  }, []);

  return {
    push,
    undo,
    redo,
    clear,
    busy,
    canUndo: undoStack.current.length > 0 && !busy,
    canRedo: redoStack.current.length > 0 && !busy,
    undoLabel: undoStack.current.at(-1)?.label,
    redoLabel: redoStack.current.at(-1)?.label,
  };
}
