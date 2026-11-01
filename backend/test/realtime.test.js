import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import { buildWorld, emitAck, recorder, sleep, startEnv } from './helpers.js';

let env, w, http;
before(async () => {
  env = await startEnv();
  http = env.http;
  w = await buildWorld(env);
});
after(() => env.stop());
// every test starts with no leftover sockets, so presence assertions are about that test only
beforeEach(() => env.closeSockets());

const TASK_EVENTS = ['task:created', 'task:updated', 'task:moved', 'task:deleted', 'task:restored', 'activity:new'];
const PRESENCE_EVENTS = ['presence:update', 'presence:online', 'presence:offline'];

/** Connects as a user and joins a tenant room. */
async function join(user, tenant, events = [...TASK_EVENTS, ...PRESENCE_EVENTS, 'access:revoked']) {
  const socket = await env.socket(user.token);
  const log = recorder(socket, events);
  const ack = await emitAck(socket, 'tenant:join', { tenantId: tenant.id });
  return { socket, log, ack };
}
const named = (log, event) => log.filter((e) => e.event === event);

describe('socket authentication and room authorization', () => {
  it('refuses connections without a valid token', async () => {
    await assert.rejects(env.socket(undefined), /UNAUTHENTICATED/);
    await assert.rejects(env.socket('not-a-token'), /INVALID_TOKEN/);
    const refreshLike = jwt.sign({ typ: 'refresh' }, (await import('../src/config/env.js')).env.jwtSecret, { subject: w.users.arjun.id, issuer: 'collaborative-kanban' });
    await assert.rejects(env.socket(refreshLike), /INVALID_TOKEN/);
  });

  it('lets a member join their own tenant', async () => {
    const { ack } = await join(w.users.arjun, w.hyd);
    assert.equal(ack.ok, true);
    assert.equal(ack.role, 'member');
    assert.ok(ack.users.some((u) => u.id === w.users.arjun.id));
  });

  it('REFUSES to join a tenant the user does not belong to, and delivers nothing from it', async () => {
    const intruder = await env.socket(w.users.arjun.token);
    const log = recorder(intruder, [...TASK_EVENTS, ...PRESENCE_EVENTS]);
    const ack = await emitAck(intruder, 'tenant:join', { tenantId: w.blr.id });
    assert.equal(ack.ok, false);
    assert.equal(ack.code, 'TENANT_FORBIDDEN');

    await http('POST', '/tasks', { token: w.users.sneha.token, body: { boardId: w.blrBoard.id, columnId: w.blrBoard.col['To Do'], title: 'secret' } });
    await sleep(250);
    assert.equal(log.length, 0, 'a socket that was refused receives nothing');

    assert.equal((await emitAck(intruder, 'tenant:join', { tenantId: w.mum.id })).ok, false, 'other organization too');
    assert.equal((await emitAck(intruder, 'tenant:join', { tenantId: 'nope' })).code, 'VALIDATION_ERROR');
    assert.equal((await emitAck(intruder, 'tenant:join', {})).ok, false);
  });

  it('cannot spy by joining the socket.io room name directly', async () => {
    const socket = await env.socket(w.users.arjun.token);
    const log = recorder(socket, TASK_EVENTS);
    socket.emit('join', `tenant:${w.blr.id}`); // there is no such handler: clients cannot pick rooms
    socket.emit('tenant:join', { tenantId: w.hyd.id });
    await http('POST', '/tasks', { token: w.users.sneha.token, body: { boardId: w.blrBoard.id, columnId: w.blrBoard.col['To Do'], title: 'secret 2' } });
    await sleep(250);
    assert.equal(named(log, 'task:created').length, 0);
  });

  it('only accepts board:view for boards of the joined tenant', async () => {
    const { socket } = await join(w.users.arjun, w.hyd);
    assert.equal((await emitAck(socket, 'board:view', { boardId: w.hydBoard.id })).ok, true);
    assert.equal((await emitAck(socket, 'board:view', { boardId: w.blrBoard.id })).ok, false);
    const fresh = await env.socket(w.users.arjun.token);
    assert.equal((await emitAck(fresh, 'board:view', { boardId: w.hydBoard.id })).code, 'NOT_JOINED');
  });
});

describe('live synchronisation', () => {
  it('broadcasts create / update / move / delete / restore to the tenant, after commit', async () => {
    const priya = await join(w.users.priya, w.hyd);
    const arjun = await join(w.users.arjun, w.hyd);
    const sneha = await join(w.users.sneha, w.blr);

    const task = (await http('POST', '/tasks', { token: priya.ack && w.users.priya.token, body: { boardId: w.hydBoard.id, columnId: w.hydBoard.col['To Do'], title: 'Live task' } })).body;
    await http('PUT', `/tasks/${task.id}`, { token: w.users.priya.token, body: { expectedVersion: 1, title: 'Live task v2' } });
    await http('PATCH', `/tasks/${task.id}/move`, { token: w.users.priya.token, body: { columnId: w.hydBoard.col['Done'], expectedVersion: 2 } });
    await http('DELETE', `/tasks/${task.id}`, { token: w.users.priya.token });
    await http('POST', `/tasks/${task.id}/restore`, { token: w.users.priya.token });
    await sleep(300);

    for (const side of [arjun, priya]) {
      assert.deepEqual(
        side.log.filter((e) => e.event.startsWith('task:')).map((e) => e.event),
        ['task:created', 'task:updated', 'task:moved', 'task:deleted', 'task:restored'],
      );
    }
    const moved = named(arjun.log, 'task:moved')[0].payload;
    assert.equal(moved.task.columnId, w.hydBoard.col['Done']);
    assert.equal(moved.task.version, 3);
    assert.equal(moved.tenantId, w.hyd.id);
    assert.equal(moved.actor.name, 'Priya');
    assert.equal(named(arjun.log, 'task:updated')[0].payload.task.title, 'Live task v2');
    assert.equal(named(arjun.log, 'activity:new').length, 5, 'activity feed updates live too');

    assert.equal(sneha.log.filter((e) => e.event.startsWith('task:') || e.event === 'activity:new').length, 0, 'Bangalore sees nothing of Hyderabad');
  });

  it('does not broadcast a change that failed validation or lost a version race', async () => {
    const arjun = await join(w.users.arjun, w.hyd);
    const task = await w.task(w.hydBoard, w.users.priya.token, 'Quiet failures');
    await sleep(150);
    arjun.log.length = 0;
    await http('PUT', `/tasks/${task.id}`, { token: w.users.priya.token, body: { expectedVersion: 99, title: 'nope' } });
    await http('PUT', `/tasks/${task.id}`, { token: w.users.priya.token, body: { expectedVersion: 1, title: '' } });
    await http('PATCH', `/tasks/${task.id}/move`, { token: w.users.priya.token, body: { columnId: w.blrBoard.col['Done'], expectedVersion: 1 } });
    await sleep(250);
    assert.equal(arjun.log.length, 0);
  });

  it('keeps tenants of the same organization separate, and users with two tenants follow the one they joined', async () => {
    // Kiran works in two organizations after being added to Hyderabad
    await http('POST', `/tenants/${w.hyd.id}/members`, { token: w.users.rahul.token, body: { email: w.users.kiran.email, role: 'member' } });
    const kiran = await join(w.users.kiran, w.mum);
    await http('POST', '/tasks', { token: w.users.priya.token, body: { boardId: w.hydBoard.id, columnId: w.hydBoard.col['To Do'], title: 'for hyd only' } });
    await http('POST', '/tasks', { token: w.users.kiran.token, body: { boardId: w.mumBoard.id, columnId: w.mumBoard.col['To Do'], title: 'for mumbai' } });
    await sleep(250);
    assert.deepEqual(named(kiran.log, 'task:created').map((e) => e.payload.task.title), ['for mumbai']);

    // switching branch moves the socket out of the old room
    const ack = await emitAck(kiran.socket, 'tenant:join', { tenantId: w.hyd.id });
    assert.equal(ack.ok, true);
    kiran.log.length = 0;
    await http('POST', '/tasks', { token: w.users.kiran.token, body: { boardId: w.mumBoard.id, columnId: w.mumBoard.col['To Do'], title: 'mumbai again' } });
    await http('POST', '/tasks', { token: w.users.priya.token, body: { boardId: w.hydBoard.id, columnId: w.hydBoard.col['To Do'], title: 'hyd again' } });
    await sleep(250);
    assert.deepEqual(named(kiran.log, 'task:created').map((e) => e.payload.task.title), ['hyd again']);
  });

  it('a reconnecting client receives nothing until it re-joins, then can resync from the snapshot', async () => {
    const first = await join(w.users.arjun, w.hyd);
    first.socket.close();
    await http('POST', '/tasks', { token: w.users.priya.token, body: { boardId: w.hydBoard.id, columnId: w.hydBoard.col['To Do'], title: 'while offline' } });
    const second = await env.socket(w.users.arjun.token);
    const log = recorder(second, TASK_EVENTS);
    await sleep(200);
    assert.equal(log.length, 0, 'missed events are not replayed; the client refetches');
    assert.equal((await emitAck(second, 'tenant:join', { tenantId: w.hyd.id })).ok, true);
    const snap = (await http('GET', `/boards/${w.hydBoard.id}/snapshot`, { token: w.users.arjun.token })).body;
    assert.ok(snap.tasks.some((t) => t.title === 'while offline'), 'the snapshot contains what was missed');
    assert.ok(snap.serverTime);
  });
});

describe('presence', () => {
  it('announces who is online and counts tabs, going offline only when the last tab closes', async () => {
    const watcher = await join(w.users.priya, w.hyd);
    watcher.log.length = 0;

    const tab1 = await join(w.users.arjun, w.hyd, []);
    await sleep(150);
    assert.deepEqual(named(watcher.log, 'presence:online').map((e) => e.payload.user.name), ['Arjun']);
    let users = named(watcher.log, 'presence:update').at(-1).payload.users;
    assert.equal(users.find((u) => u.id === w.users.arjun.id).connections, 1);

    const tab2 = await join(w.users.arjun, w.hyd, []);
    await sleep(150);
    assert.equal(named(watcher.log, 'presence:online').length, 1, 'a second tab is not a new arrival');
    users = named(watcher.log, 'presence:update').at(-1).payload.users;
    assert.equal(users.find((u) => u.id === w.users.arjun.id).connections, 2);

    tab1.socket.close();
    await sleep(200);
    assert.equal(named(watcher.log, 'presence:offline').length, 0, 'still online through the other tab');
    users = named(watcher.log, 'presence:update').at(-1).payload.users;
    assert.equal(users.find((u) => u.id === w.users.arjun.id).connections, 1);

    tab2.socket.close();
    await sleep(200);
    assert.deepEqual(named(watcher.log, 'presence:offline').map((e) => e.payload.user.name), ['Arjun']);
    users = named(watcher.log, 'presence:update').at(-1).payload.users;
    assert.ok(!users.some((u) => u.id === w.users.arjun.id));
  });

  it('reports which board each user is looking at, and keeps tenants\' presence apart', async () => {
    const priya = await join(w.users.priya, w.hyd);
    const sneha = await join(w.users.sneha, w.blr);
    await emitAck(priya.socket, 'board:view', { boardId: w.hydBoard.id });
    await sleep(150);
    const here = named(priya.log, 'presence:update').at(-1).payload.users;
    assert.deepEqual(here.find((u) => u.id === w.users.priya.id).boardIds, [w.hydBoard.id]);
    assert.ok(!here.some((u) => u.id === w.users.sneha.id), 'Bangalore users never appear in Hyderabad presence');
    const there = named(sneha.log, 'presence:update').at(-1).payload.users;
    assert.ok(!there.some((u) => u.id === w.users.priya.id));
  });
});

describe('access changes while connected', () => {
  it('kicks a socket out of the room when its membership is removed', async () => {
    const added = (await http('POST', `/tenants/${w.hyd.id}/members`, { token: w.users.priya.token, body: { email: w.users.asha.email, role: 'member' } })).body;
    const asha = await join(w.users.asha, w.hyd);
    assert.equal(asha.ack.ok, true);
    await http('DELETE', `/memberships/${added.id}`, { token: w.users.priya.token });
    await sleep(300);
    assert.equal(named(asha.log, 'access:revoked').length, 1);
    asha.log.length = 0;
    await http('POST', '/tasks', { token: w.users.priya.token, body: { boardId: w.hydBoard.id, columnId: w.hydBoard.col['To Do'], title: 'after revoke' } });
    await sleep(250);
    assert.equal(named(asha.log, 'task:created').length, 0, 'no events after revocation');
    assert.equal((await emitAck(asha.socket, 'tenant:join', { tenantId: w.hyd.id })).ok, false, 'and re-joining is refused');
  });

  it('drops a socket when its access token expires unless the client sends a fresh one', async () => {
    const { env: cfg } = await import('../src/config/env.js');
    const shortLived = jwt.sign({ typ: 'access', name: 'Arjun', email: w.users.arjun.email }, cfg.jwtSecret, { subject: w.users.arjun.id, issuer: 'collaborative-kanban', expiresIn: 1 });
    const socket = await env.socket(shortLived);
    const expired = new Promise((resolve) => socket.once('auth:expired', resolve));
    const closed = new Promise((resolve) => socket.once('disconnect', resolve));
    await Promise.race([expired, sleep(3000).then(() => assert.fail('no auth:expired'))]);
    await closed;

    // renewing before expiry keeps the socket alive
    const renewing = await env.socket(jwt.sign({ typ: 'access', name: 'Arjun', email: w.users.arjun.email }, cfg.jwtSecret, { subject: w.users.arjun.id, issuer: 'collaborative-kanban', expiresIn: 1 }));
    const fresh = jwt.sign({ typ: 'access', name: 'Arjun', email: w.users.arjun.email }, cfg.jwtSecret, { subject: w.users.arjun.id, issuer: 'collaborative-kanban', expiresIn: 60 });
    assert.equal((await emitAck(renewing, 'auth:refresh', { token: fresh })).ok, true);
    await sleep(1500);
    assert.equal(renewing.connected, true);
    const foreign = jwt.sign({ typ: 'access', name: 'x', email: 'x@x.test' }, cfg.jwtSecret, { subject: w.users.priya.id, issuer: 'collaborative-kanban', expiresIn: 60 });
    assert.equal((await emitAck(renewing, 'auth:refresh', { token: foreign })).ok, false, 'a token for another user is refused');
  });
});
