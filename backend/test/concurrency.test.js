import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { buildWorld, startEnv } from './helpers.js';

let env, w, http;
before(async () => {
  env = await startEnv();
  http = env.http;
  w = await buildWorld(env);
});
after(() => env.stop());

const priya = () => w.users.priya.token;
const arjun = () => w.users.arjun.token;
const snapshot = async (board = w.hydBoard) => (await http('GET', `/boards/${board.id}/snapshot`, { token: priya() })).body;
const order = (snap, columnName, board = w.hydBoard) =>
  snap.tasks.filter((t) => t.columnId === board.col[columnName]).map((t) => t.title);

describe('optimistic locking', () => {
  it('two users edit the same task at once: exactly one wins, the other gets 409 with the latest task', async () => {
    const task = await w.task(w.hydBoard, priya(), 'Contended');
    const [a, b] = await Promise.all([
      http('PUT', `/tasks/${task.id}`, { token: priya(), body: { expectedVersion: 1, title: 'Priya title' } }),
      http('PUT', `/tasks/${task.id}`, { token: arjun(), body: { expectedVersion: 1, description: 'Arjun description' } }),
    ]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    const loser = a.status === 409 ? a : b;
    assert.equal(loser.body.error.code, 'VERSION_CONFLICT');
    assert.equal(loser.body.error.current.version, 2, 'the conflict response carries the authoritative task');
    const final = (await http('GET', `/tasks/${task.id}`, { token: priya() })).body;
    assert.equal(final.version, 2, 'only one write was applied: no silent overwrite');
  });

  it('a stale edit after a newer save is rejected, a fresh one is accepted', async () => {
    const task = await w.task(w.hydBoard, priya(), 'Stale edit');
    assert.equal((await http('PUT', `/tasks/${task.id}`, { token: priya(), body: { expectedVersion: 1, title: 'Rahul was here' } })).status, 200);
    const stale = await http('PUT', `/tasks/${task.id}`, { token: arjun(), body: { expectedVersion: 1, description: 'late' } });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error.current.title, 'Rahul was here');
    const retry = await http('PUT', `/tasks/${task.id}`, { token: arjun(), body: { expectedVersion: stale.body.error.current.version, description: 'late' } });
    assert.equal(retry.status, 200);
    assert.equal(retry.body.title, 'Rahul was here', 'the earlier title survived');
    assert.equal(retry.body.description, 'late');
  });

  it('two users move the same card to different columns: one commits, one gets 409, everyone converges', async () => {
    const task = await w.task(w.hydBoard, priya(), 'Double move');
    const [a, b] = await Promise.all([
      http('PATCH', `/tasks/${task.id}/move`, { token: priya(), body: { columnId: w.hydBoard.col['In Progress'], expectedVersion: 1 } }),
      http('PATCH', `/tasks/${task.id}/move`, { token: arjun(), body: { columnId: w.hydBoard.col['Done'], expectedVersion: 1 } }),
    ]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    const winner = a.status === 200 ? a : b;
    const final = (await http('GET', `/tasks/${task.id}`, { token: priya() })).body;
    assert.equal(final.columnId, winner.body.columnId);
    assert.equal(final.version, 2);
  });

  it('edit versus delete: the editor is told the task is gone (410), restore brings it back', async () => {
    const task = await w.task(w.hydBoard, priya(), 'Edit vs delete');
    assert.equal((await http('DELETE', `/tasks/${task.id}`, { token: priya() })).status, 200);
    const edit = await http('PUT', `/tasks/${task.id}`, { token: arjun(), body: { expectedVersion: 1, title: 'too late' } });
    assert.equal(edit.status, 410);
    assert.equal(edit.body.error.code, 'TASK_DELETED');
    const move = await http('PATCH', `/tasks/${task.id}/move`, { token: arjun(), body: { columnId: w.hydBoard.col['Done'], expectedVersion: 1 } });
    assert.equal(move.status, 410);
    assert.equal((await http('DELETE', `/tasks/${task.id}`, { token: priya() })).status, 200, 'deleting twice is harmless');
    const restored = (await http('POST', `/tasks/${task.id}/restore`, { token: priya() })).body;
    assert.equal((await http('PUT', `/tasks/${task.id}`, { token: arjun(), body: { expectedVersion: restored.version, title: 'back' } })).status, 200);
  });

  it('simultaneous edit and delete never leaves a half-applied state', async () => {
    const task = await w.task(w.hydBoard, priya(), 'Race');
    const [edit, del] = await Promise.all([
      http('PUT', `/tasks/${task.id}`, { token: arjun(), body: { expectedVersion: 1, title: 'edited' } }),
      http('DELETE', `/tasks/${task.id}`, { token: priya() }),
    ]);
    assert.equal(del.status, 200);
    assert.ok([200, 410].includes(edit.status), `edit was ${edit.status}`);
    const final = (await http('GET', `/tasks/${task.id}`, { token: priya() })).body;
    assert.ok(final.deletedAt, 'delete always wins');
  });
});

describe('ordering', () => {
  it('places cards by neighbour anchors', async () => {
    const b = (await http('POST', '/boards', { token: priya(), body: { tenantId: w.hyd.id, name: 'Ordering' } })).body;
    const board = { ...b, col: Object.fromEntries(b.columns.map((c) => [c.name, c.id])) };
    const a = await w.task(board, priya(), 'A');
    const bb = await w.task(board, priya(), 'B');
    const c = await w.task(board, priya(), 'C');
    const d = await w.task(board, priya(), 'D');
    // D goes between A and B
    let res = await http('PATCH', `/tasks/${d.id}/move`, { token: priya(), body: { columnId: board.col['To Do'], afterId: a.id, beforeId: bb.id, expectedVersion: 1 } });
    assert.equal(res.status, 200);
    assert.deepEqual(order(await snapshot(board), 'To Do', board), ['A', 'D', 'B', 'C']);
    // C to the very top (only a "before" anchor)
    res = await http('PATCH', `/tasks/${c.id}/move`, { token: priya(), body: { columnId: board.col['To Do'], beforeId: a.id, expectedVersion: 1 } });
    assert.deepEqual(order(await snapshot(board), 'To Do', board), ['C', 'A', 'D', 'B']);
    // across columns, appended to an empty column, then dropped before an existing card
    await http('PATCH', `/tasks/${a.id}/move`, { token: priya(), body: { columnId: board.col['Done'], expectedVersion: 1 } });
    await http('PATCH', `/tasks/${d.id}/move`, { token: priya(), body: { columnId: board.col['Done'], beforeId: a.id, expectedVersion: 2 } });
    const snap = await snapshot(board);
    assert.deepEqual(order(snap, 'Done', board), ['D', 'A']);
    assert.deepEqual(order(snap, 'To Do', board), ['C', 'B']);
  });

  it('falls back to the bottom when an anchor was moved away meanwhile', async () => {
    const b = (await http('POST', '/boards', { token: priya(), body: { tenantId: w.hyd.id, name: 'Anchors' } })).body;
    const board = { ...b, col: Object.fromEntries(b.columns.map((c) => [c.name, c.id])) };
    const a = await w.task(board, priya(), 'A');
    const x = await w.task(board, priya(), 'X');
    await http('PATCH', `/tasks/${a.id}/move`, { token: priya(), body: { columnId: board.col['Done'], expectedVersion: 1 } });
    const res = await http('PATCH', `/tasks/${x.id}/move`, { token: priya(), body: { columnId: board.col['To Do'], afterId: a.id, expectedVersion: 1 } });
    assert.equal(res.status, 200);
    assert.deepEqual(order(await snapshot(board), 'To Do', board), ['X']);
  });

  it('survives gap exhaustion: repeated insertion at the same spot triggers a renumber and keeps the order', async () => {
    const b = (await http('POST', '/boards', { token: priya(), body: { tenantId: w.hyd.id, name: 'Rebalance' } })).body;
    const board = { ...b, col: Object.fromEntries(b.columns.map((c) => [c.name, c.id])) };
    const anchor = await w.task(board, priya(), 'ANCHOR');
    await w.task(board, priya(), 'LAST');
    const inserted = [];
    // every card is dropped directly after ANCHOR, halving the gap each time (~40 halvings > 1e-6 from 1000)
    for (let i = 0; i < 40; i++) {
      const t = await w.task(board, priya(), `n${i}`, 'In Progress');
      const res = await http('PATCH', `/tasks/${t.id}/move`, { token: priya(), body: { columnId: board.col['To Do'], afterId: anchor.id, expectedVersion: 1 } });
      assert.equal(res.status, 200, `insert ${i}`);
      inserted.push(`n${i}`);
    }
    const snap = await snapshot(board);
    assert.deepEqual(order(snap, 'To Do', board), ['ANCHOR', ...inserted.reverse(), 'LAST']);
    const positions = snap.tasks.filter((t) => t.columnId === board.col['To Do']).map((t) => t.position);
    assert.equal(new Set(positions).size, positions.length, 'positions are distinct');
    assert.deepEqual([...positions].sort((x, y) => x - y), positions, 'and ascending');
    const minGap = Math.min(...positions.slice(1).map((p, i) => p - positions[i]));
    assert.ok(minGap > 1e-6, `smallest gap ${minGap} stays usable`);
  });

  it('concurrent moves of different cards into one column both succeed with distinct positions', async () => {
    const b = (await http('POST', '/boards', { token: priya(), body: { tenantId: w.hyd.id, name: 'Concurrent moves' } })).body;
    const board = { ...b, col: Object.fromEntries(b.columns.map((c) => [c.name, c.id])) };
    const cards = [];
    for (let i = 0; i < 12; i++) cards.push(await w.task(board, priya(), `c${i}`, 'In Progress'));
    const results = await Promise.all(
      cards.map((card, i) =>
        http('PATCH', `/tasks/${card.id}/move`, { token: i % 2 ? arjun() : priya(), body: { columnId: board.col['Done'], expectedVersion: 1 } }),
      ),
    );
    assert.ok(results.every((r) => r.status === 200), results.map((r) => r.status).join());
    const snap = await snapshot(board);
    const done = snap.tasks.filter((t) => t.columnId === board.col['Done']);
    assert.equal(done.length, 12);
    assert.equal(new Set(done.map((t) => t.position)).size, 12, 'no duplicate positions');
  });

  it('many simultaneous creations into one column get distinct, increasing positions', async () => {
    const b = (await http('POST', '/boards', { token: priya(), body: { tenantId: w.hyd.id, name: 'Burst' } })).body;
    const board = { ...b, col: Object.fromEntries(b.columns.map((c) => [c.name, c.id])) };
    const results = await Promise.all(Array.from({ length: 25 }, (_, i) => w.task(board, i % 2 ? arjun() : priya(), `burst ${i}`)));
    assert.ok(results.every((t) => t?.id));
    const positions = (await snapshot(board)).tasks.map((t) => t.position);
    assert.equal(positions.length, 25);
    assert.equal(new Set(positions).size, 25);
  });
});

describe('idempotency', () => {
  const body = () => ({ boardId: w.hydBoard.id, columnId: w.hydBoard.col['To Do'], title: 'Created once' });

  it('replays the stored response for a retried create instead of writing twice', async () => {
    const key = `create-${Date.now()}`;
    const first = await http('POST', '/tasks', { token: priya(), body: { ...body(), title: 'Retry me' }, headers: { 'Idempotency-Key': key } });
    const retry = await http('POST', '/tasks', { token: priya(), body: { ...body(), title: 'Retry me' }, headers: { 'Idempotency-Key': key } });
    assert.equal(first.status, 201);
    assert.equal(retry.status, 201);
    assert.equal(retry.headers.get('idempotent-replayed'), 'true');
    assert.equal(retry.body.id, first.body.id);
    const matches = (await snapshot()).tasks.filter((t) => t.title === 'Retry me');
    assert.equal(matches.length, 1);
  });

  it('five parallel requests with one key create exactly one task', async () => {
    const key = `parallel-${Date.now()}`;
    const res = await Promise.all(Array.from({ length: 5 }, () => http('POST', '/tasks', { token: priya(), body: { ...body(), title: 'Parallel' }, headers: { 'Idempotency-Key': key } })));
    assert.ok(res.every((r) => r.status === 201));
    assert.equal(new Set(res.map((r) => r.body.id)).size, 1);
    assert.equal((await snapshot()).tasks.filter((t) => t.title === 'Parallel').length, 1);
  });

  it('refuses a key reused for a different request, and makes a retried move harmless', async () => {
    const key = `reuse-${Date.now()}`;
    await http('POST', '/tasks', { token: priya(), body: { ...body(), title: 'One' }, headers: { 'Idempotency-Key': key } });
    const clash = await http('POST', '/tasks', { token: priya(), body: { ...body(), title: 'Two' }, headers: { 'Idempotency-Key': key } });
    assert.equal(clash.status, 422);
    assert.equal(clash.body.error.code, 'IDEMPOTENCY_KEY_REUSED');

    const task = await w.task(w.hydBoard, priya(), 'Move once');
    const moveKey = `move-${Date.now()}`;
    const mv = { columnId: w.hydBoard.col['Done'], expectedVersion: 1 };
    const m1 = await http('PATCH', `/tasks/${task.id}/move`, { token: priya(), body: mv, headers: { 'Idempotency-Key': moveKey } });
    const m2 = await http('PATCH', `/tasks/${task.id}/move`, { token: priya(), body: mv, headers: { 'Idempotency-Key': moveKey } });
    assert.equal(m1.status, 200);
    assert.equal(m2.status, 200, 'the retry returns the stored result, not a 409');
    assert.equal(m2.body.version, 2);
  });
});
