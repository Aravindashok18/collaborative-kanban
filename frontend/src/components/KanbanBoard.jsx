import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCorners,
  defaultDropAnimationSideEffects,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { arrayMove, sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { useMemo, useState } from 'react';
import BoardColumn from './BoardColumn.jsx';
import TaskCard from './TaskCard.jsx';

const dropAnimation = { sideEffects: defaultDropAnimationSideEffects({ styles: { active: { opacity: '0.4' } } }) };

/**
 * Drag and drop across and within columns.
 *
 * While a card is being dragged we work on a throw-away copy of the column->ids layout.
 * Only on drop do we describe the result to the server as "put it between card X and card Y",
 * which stays correct even if other people reorder the column at the same moment.
 */
export default function KanbanBoard({ columns, tasksByColumn, canManage, selectedId, flash, onMove, onOpen, onCreate, onRenameColumn, onDeleteColumn }) {
  const tasks = useMemo(() => Object.fromEntries(Object.values(tasksByColumn).flat().map((t) => [t.id, t])), [tasksByColumn]);
  const base = useMemo(() => Object.fromEntries(columns.map((c) => [c.id, (tasksByColumn[c.id] ?? []).map((t) => t.id)])), [columns, tasksByColumn]);
  const [drag, setDrag] = useState(null); // { items, origin, activeId } while dragging
  const items = drag?.items ?? base;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space'] },
    }),
  );

  const containerOf = (id, layout) => (id in layout ? id : Object.keys(layout).find((k) => layout[k].includes(id)));

  const onDragStart = ({ active }) => setDrag({ items: base, origin: containerOf(active.id, base), activeId: active.id });

  const onDragOver = ({ active, over }) => {
    if (!over) return;
    setDrag((d) => {
      if (!d) return d;
      const from = containerOf(active.id, d.items);
      const to = containerOf(over.id, d.items);
      if (!from || !to || from === to) return d;
      const target = d.items[to];
      const overIndex = target.indexOf(over.id);
      const below = over.id in d.items ? true : active.rect.current.translated && active.rect.current.translated.top > over.rect.top + over.rect.height / 2;
      const index = over.id in d.items ? target.length : overIndex + (below ? 1 : 0);
      return {
        ...d,
        items: {
          ...d.items,
          [from]: d.items[from].filter((id) => id !== active.id),
          [to]: [...target.slice(0, index), active.id, ...target.slice(index)],
        },
      };
    });
  };

  const onDragEnd = ({ active, over }) => {
    const current = drag?.items ?? base;
    const origin = drag?.origin;
    setDrag(null);
    if (!over) return; // dropped outside any column: the card snaps back
    const container = containerOf(active.id, current);
    const overContainer = containerOf(over.id, current);
    if (!container || container !== overContainer) return;

    let list = current[container];
    if (over.id !== container) {
      const from = list.indexOf(active.id);
      const to = list.indexOf(over.id);
      if (from !== to && from !== -1 && to !== -1) list = arrayMove(list, from, to);
    }
    const index = list.indexOf(active.id);
    if (container === origin && index === base[origin].indexOf(active.id)) return; // dropped where it started
    onMove(active.id, { columnId: container, afterId: list[index - 1] ?? null, beforeId: list[index + 1] ?? null });
  };

  const activeTask = drag ? tasks[drag.activeId] : null;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={() => setDrag(null)}
    >
      <div className="board-scroller">
        <div className="board-columns">
          {columns.map((column) => (
            <BoardColumn
              key={column.id}
              column={column}
              taskIds={items[column.id] ?? []}
              tasks={tasks}
              canManage={canManage}
              selectedId={selectedId}
              flash={flash}
              onOpen={onOpen}
              onCreate={onCreate}
              onRename={onRenameColumn}
              onDelete={onDeleteColumn}
            />
          ))}
        </div>
      </div>
      <DragOverlay dropAnimation={dropAnimation}>{activeTask ? <TaskCard task={activeTask} overlay /> : null}</DragOverlay>
    </DndContext>
  );
}
