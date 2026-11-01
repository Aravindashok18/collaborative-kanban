import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import { buildWorld, startEnv } from './helpers.js';

let env, w, http;
before(async () => {
  env = await startEnv();
  http = env.http;
  w = await buildWorld(env);
});
after(() => env.stop());

describe('authentication', () => {
  it('registers, rejects duplicate emails and weak passwords', async () => {
    const email = `new.${w.run}@example.test`;
    const ok = await http('POST', '/auth/register', { body: { name: 'New User', email, password: 'longenough1' } });
    assert.equal(ok.status, 201);
    assert.ok(ok.body.accessToken);
    assert.match(ok.headers.get('set-cookie'), /kanban_rt=.*HttpOnly/i);
    assert.equal(ok.body.user.password_hash, undefined);

    const dup = await http('POST', '/auth/register', { body: { name: 'Again', email: email.toUpperCase(), password: 'longenough1' } });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.code, 'EMAIL_TAKEN');

    const weak = await http('POST', '/auth/register', { body: { name: 'Weak', email: `weak.${w.run}@example.test`, password: 'short' } });
    assert.equal(weak.status, 400);
    assert.equal(weak.body.error.code, 'VALIDATION_ERROR');
  });

  it('logs in with the right password only', async () => {
    const bad = await http('POST', '/auth/login', { body: { email: w.users.arjun.email, password: 'wrong-password' } });
    assert.equal(bad.status, 401);
    assert.equal(bad.body.error.code, 'INVALID_CREDENTIALS');
    const unknown = await http('POST', '/auth/login', { body: { email: 'nobody@example.test', password: 'whatever123' } });
    assert.equal(unknown.status, 401);
    assert.equal(unknown.body.error.message, bad.body.error.message, 'unknown email and wrong password must look identical');
    const good = await http('POST', '/auth/login', { body: { email: w.users.arjun.email, password: w.users.arjun.password } });
    assert.equal(good.status, 200);
  });

  it('rejects missing, malformed, tampered and expired tokens', async () => {
    assert.equal((await http('GET', '/auth/me')).status, 401);
    assert.equal((await http('GET', '/auth/me', { token: 'garbage' })).status, 401);
    const { env: cfg } = await import('../src/config/env.js');
    const expired = jwt.sign({ typ: 'access', name: 'x', email: 'x@x.test' }, cfg.jwtSecret, { subject: w.users.arjun.id, issuer: 'collaborative-kanban', expiresIn: -10 });
    const res = await http('GET', '/auth/me', { token: expired });
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'TOKEN_EXPIRED');
    const forged = jwt.sign({ typ: 'access' }, 'a-different-secret-entirely-1234567890', { subject: w.users.arjun.id, issuer: 'collaborative-kanban' });
    assert.equal((await http('GET', '/auth/me', { token: forged })).status, 401);
    const unsigned = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: w.users.arjun.id, typ: 'access', iss: 'collaborative-kanban' })).toString('base64url')}.`;
    assert.equal((await http('GET', '/auth/me', { token: unsigned })).status, 401);
    // a refresh token must not work as an access token
    const login = await http('POST', '/auth/login', { body: { email: w.users.arjun.email, password: w.users.arjun.password } });
    const refreshCookie = login.headers.get('set-cookie').split(';')[0].split('=')[1];
    assert.equal((await http('GET', '/auth/me', { token: refreshCookie })).status, 401);
  });

  it('refreshes from the httpOnly cookie and revokes all sessions on logout-all', async () => {
    const login = await http('POST', '/auth/login', { body: { email: w.users.asha.email, password: w.users.asha.password } });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const refreshed = await http('POST', '/auth/refresh', { headers: { cookie } });
    assert.equal(refreshed.status, 200);
    assert.ok(refreshed.body.accessToken);
    assert.equal((await http('POST', '/auth/refresh')).status, 401, 'no cookie, no session');

    await http('POST', '/auth/logout-all', { token: refreshed.body.accessToken });
    assert.equal((await http('POST', '/auth/refresh', { headers: { cookie } })).status, 401, 'old refresh token is dead');
  });

  it('returns the user\'s organizations, tenants and effective roles', async () => {
    const me = (await http('GET', '/auth/me', { token: w.users.rahul.token })).body;
    assert.equal(me.organizations.length, 1);
    assert.equal(me.organizations[0].role, 'org_admin');
    assert.deepEqual(me.organizations[0].tenants.map((t) => t.name).sort(), ['Bangalore', 'Hyderabad']);
    assert.ok(me.organizations[0].tenants.every((t) => t.role === 'org_admin'));
    const arjun = (await http('GET', '/auth/me', { token: w.users.arjun.token })).body;
    assert.deepEqual(arjun.organizations[0].tenants.map((t) => [t.name, t.role]), [['Hyderabad', 'member']]);
  });
});

describe('tenant isolation', () => {
  const arjun = () => w.users.arjun.token;

  it('hides tasks of another tenant behind 404 for every operation', async () => {
    const id = w.blrTask.id;
    const cases = [
      ['GET', `/tasks/${id}`],
      ['PUT', `/tasks/${id}`, { expectedVersion: 1, title: 'hacked' }],
      ['PATCH', `/tasks/${id}/move`, { columnId: w.blrBoard.col['Done'], expectedVersion: 1 }],
      ['DELETE', `/tasks/${id}`],
      ['POST', `/tasks/${id}/restore`],
      ['GET', `/tasks/${id}/activity`],
    ];
    for (const [method, url, body] of cases) {
      const res = await http(method, url, { token: arjun(), body });
      assert.equal(res.status, 404, `${method} ${url} must be 404, got ${res.status}`);
    }
    const unchanged = (await http('GET', `/tasks/${id}`, { token: w.users.sneha.token })).body;
    assert.equal(unchanged.title, 'Lead Import');
    assert.equal(unchanged.version, 1);
  });

  it('answers a non-existent id and a foreign id identically (no existence leak)', async () => {
    const foreign = await http('GET', `/tasks/${w.blrTask.id}`, { token: arjun() });
    const missing = await http('GET', '/tasks/00000000-0000-4000-8000-000000000000', { token: arjun() });
    assert.equal(foreign.status, missing.status);
    assert.equal(foreign.body.error.code, missing.body.error.code);
  });

  it('rejects a swapped tenantId on tenant-addressed endpoints (403)', async () => {
    assert.equal((await http('GET', `/boards?tenantId=${w.blr.id}`, { token: arjun() })).status, 403);
    assert.equal((await http('GET', `/tenants/${w.blr.id}`, { token: arjun() })).status, 403);
    assert.equal((await http('GET', `/tenants/${w.blr.id}/activity`, { token: arjun() })).status, 403);
    assert.equal((await http('GET', `/tenants/${w.blr.id}/members`, { token: arjun() })).status, 403);
    assert.equal((await http('GET', `/tasks?tenantId=${w.blr.id}`, { token: arjun() })).status, 403);
    const make = await http('POST', '/boards', { token: w.users.priya.token, body: { tenantId: w.blr.id, name: 'Smuggled' } });
    assert.equal(make.status, 403, 'a Hyderabad admin cannot create boards in Bangalore');
  });

  it('refuses a tenantId that contradicts the entity\'s real tenant', async () => {
    const res = await http('PUT', `/tasks/${w.hydTask.id}?tenantId=${w.blr.id}`, { token: w.users.priya.token, body: { expectedVersion: 1, title: 'x' } });
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'TENANT_MISMATCH');
    const body = await http('POST', '/tasks', {
      token: w.users.priya.token,
      body: { tenantId: w.blr.id, boardId: w.hydBoard.id, columnId: w.hydBoard.col['To Do'], title: 'x' },
    });
    assert.equal(body.status, 403);
  });

  it('cannot create a task on, or read, another tenant\'s board', async () => {
    const create = await http('POST', '/tasks', { token: arjun(), body: { boardId: w.blrBoard.id, columnId: w.blrBoard.col['To Do'], title: 'x' } });
    assert.equal(create.status, 404);
    assert.equal((await http('GET', `/boards/${w.blrBoard.id}/snapshot`, { token: arjun() })).status, 404);
    assert.equal((await http('GET', `/tasks?boardId=${w.blrBoard.id}`, { token: arjun() })).status, 404);
    const col = await http('POST', '/columns', { token: w.users.priya.token, body: { boardId: w.blrBoard.id, name: 'Sneaky' } });
    assert.equal(col.status, 404);
  });

  it('rejects references that cross a board or tenant boundary (400)', async () => {
    const otherBoardColumn = await w.task(w.hydBoard, w.users.priya.token, 'ok'); // sanity: create works
    assert.ok(otherBoardColumn.id);
    const second = (await http('POST', '/boards', { token: w.users.priya.token, body: { tenantId: w.hyd.id, name: 'Second Board' } })).body;
    const wrongBoard = await http('POST', '/tasks', {
      token: w.users.priya.token,
      body: { boardId: w.hydBoard.id, columnId: second.columns[0].id, title: 'column of another board' },
    });
    assert.equal(wrongBoard.status, 400);
    const foreignColumn = await http('POST', '/tasks', {
      token: w.users.priya.token,
      body: { boardId: w.hydBoard.id, columnId: w.blrBoard.col['To Do'], title: 'column of another tenant' },
    });
    assert.equal(foreignColumn.status, 400);
    assert.equal(foreignColumn.body.error.code, 'INVALID_REFERENCE');
    const move = await http('PATCH', `/tasks/${w.hydTask.id}/move`, {
      token: w.users.priya.token,
      body: { columnId: second.columns[0].id, expectedVersion: 1 },
    });
    assert.equal(move.status, 400, 'a card cannot jump to a column of a different board');
  });

  it('only allows assigning people who belong to the same tenant', async () => {
    const toOtherTenantUser = await http('PUT', `/tasks/${w.hydTask.id}`, {
      token: w.users.priya.token,
      body: { expectedVersion: 1, assignedTo: w.users.sneha.id },
    });
    assert.equal(toOtherTenantUser.status, 400);
    const toOtherOrgUser = await http('POST', '/tasks', {
      token: w.users.priya.token,
      body: { boardId: w.hydBoard.id, columnId: w.hydBoard.col['To Do'], title: 'x', assignedTo: w.users.kiran.id },
    });
    assert.equal(toOtherOrgUser.status, 400);
    const toOrgAdmin = await http('POST', '/tasks', {
      token: w.users.priya.token,
      body: { boardId: w.hydBoard.id, columnId: w.hydBoard.col['To Do'], title: 'org admin may be assigned', assignedTo: w.users.rahul.id },
    });
    assert.equal(toOrgAdmin.status, 201, 'an Org Admin has access to every tenant of the organization');
  });

  it('isolates organizations from each other', async () => {
    assert.equal((await http('GET', `/boards/${w.mumBoard.id}/snapshot`, { token: w.users.rahul.token })).status, 404);
    assert.equal((await http('GET', `/tenants/${w.mum.id}`, { token: w.users.rahul.token })).status, 403);
    assert.equal((await http('GET', `/organizations/${w.xyz.id}`, { token: w.users.rahul.token })).status, 404);
    assert.equal((await http('GET', `/boards/${w.hydBoard.id}/snapshot`, { token: w.users.kiran.token })).status, 404);
    const orgs = (await http('GET', '/organizations', { token: w.users.kiran.token })).body.organizations;
    assert.deepEqual(orgs.map((o) => o.name), ['XYZ Solutions']);
    const addToForeign = await http('POST', '/tenants', { token: w.users.kiran.token, body: { organizationId: w.abc.id, name: 'Intruder' } });
    assert.equal(addToForeign.status, 404, 'an Org Admin of XYZ cannot create tenants in ABC');
  });

  it('lets an Org Admin work in every tenant of their own organization', async () => {
    assert.equal((await http('GET', `/boards/${w.blrBoard.id}/snapshot`, { token: w.users.rahul.token })).status, 200);
    assert.equal((await http('GET', `/boards?tenantId=${w.hyd.id}`, { token: w.users.rahul.token })).status, 200);
  });

  it('keeps a user with memberships in two organizations scoped to each tenant', async () => {
    // Kiran (Org Admin of XYZ) is also added as a plain member of ABC's Hyderabad tenant
    const add = await http('POST', `/tenants/${w.hyd.id}/members`, { token: w.users.rahul.token, body: { email: w.users.kiran.email, role: 'member' } });
    assert.equal(add.status, 201);
    const me = (await http('GET', '/auth/me', { token: w.users.kiran.token })).body;
    assert.deepEqual(me.organizations.map((o) => o.name).sort(), ['ABC Technologies', 'XYZ Solutions']);
    assert.equal((await http('GET', `/boards/${w.hydBoard.id}/snapshot`, { token: w.users.kiran.token })).status, 200);
    assert.equal((await http('GET', `/boards/${w.blrBoard.id}/snapshot`, { token: w.users.kiran.token })).status, 404, 'Hyderabad member still cannot see Bangalore');
    assert.equal((await http('GET', `/boards/${w.mumBoard.id}/snapshot`, { token: w.users.kiran.token })).status, 200);
  });
});

describe('role based access control', () => {
  const member = () => w.users.arjun.token;
  const admin = () => w.users.priya.token;
  const orgAdmin = () => w.users.rahul.token;

  it('Member: works on tasks but cannot administer', async () => {
    assert.equal((await http('POST', '/boards', { token: member(), body: { tenantId: w.hyd.id, name: 'x' } })).status, 403);
    assert.equal((await http('PUT', `/boards/${w.hydBoard.id}`, { token: member(), body: { name: 'x' } })).status, 403);
    assert.equal((await http('DELETE', `/boards/${w.hydBoard.id}`, { token: member() })).status, 403);
    assert.equal((await http('POST', '/columns', { token: member(), body: { boardId: w.hydBoard.id, name: 'x' } })).status, 403);
    assert.equal((await http('POST', '/tenants', { token: member(), body: { organizationId: w.abc.id, name: 'x' } })).status, 403);
    assert.equal((await http('POST', `/tenants/${w.hyd.id}/members`, { token: member(), body: { email: w.users.asha.email, role: 'member' } })).status, 403);
    assert.equal((await http('GET', `/organizations/${w.abc.id}/members`, { token: member() })).status, 403);

    const mine = await http('POST', '/tasks', { token: member(), body: { boardId: w.hydBoard.id, columnId: w.hydBoard.col['To Do'], title: 'Arjun task' } });
    assert.equal(mine.status, 201);
    const edit = await http('PUT', `/tasks/${w.hydTask.id}`, { token: member(), body: { expectedVersion: 1, description: 'edited by a member' } });
    assert.equal(edit.status, 200, 'members collaborate on any task in their tenant');
    const move = await http('PATCH', `/tasks/${mine.body.id}/move`, { token: member(), body: { columnId: w.hydBoard.col['In Progress'], expectedVersion: 1 } });
    assert.equal(move.status, 200);
  });

  it('Member: may only assign to themselves and only delete their own tasks', async () => {
    const t = (await http('POST', '/tasks', { token: member(), body: { boardId: w.hydBoard.id, columnId: w.hydBoard.col['To Do'], title: 'assign test' } })).body;
    const toOther = await http('PUT', `/tasks/${t.id}`, { token: member(), body: { expectedVersion: 1, assignedTo: w.users.priya.id } });
    assert.equal(toOther.status, 403);
    assert.equal(toOther.body.error.code, 'ASSIGN_FORBIDDEN');
    const toSelf = await http('PUT', `/tasks/${t.id}`, { token: member(), body: { expectedVersion: 1, assignedTo: w.users.arjun.id } });
    assert.equal(toSelf.status, 200);

    const priyaTask = await w.task(w.hydBoard, admin(), 'Priya owns this');
    const del = await http('DELETE', `/tasks/${priyaTask.id}`, { token: member() });
    assert.equal(del.status, 403, 'a member cannot delete a task created by someone else');
    assert.equal((await http('DELETE', `/tasks/${t.id}`, { token: member() })).status, 200, 'but can delete their own');
  });

  it('Tenant Admin: manages boards, columns and members of their own tenant only', async () => {
    const board = await http('POST', '/boards', { token: admin(), body: { tenantId: w.hyd.id, name: 'Admin Board', columns: ['Backlog', 'Doing', 'Shipped'] } });
    assert.equal(board.status, 201);
    assert.deepEqual(board.body.columns.map((c) => c.name), ['Backlog', 'Doing', 'Shipped']);
    const col = await http('POST', '/columns', { token: admin(), body: { boardId: board.body.id, name: 'Blocked', position: 2 } });
    assert.equal(col.status, 201);
    const cols = (await http('GET', `/boards/${board.body.id}/columns`, { token: admin() })).body.columns;
    assert.deepEqual(cols.map((c) => [c.name, c.position]), [['Backlog', 1], ['Blocked', 2], ['Doing', 3], ['Shipped', 4]]);
    assert.equal((await http('PUT', `/boards/${board.body.id}`, { token: admin(), body: { name: 'Renamed' } })).status, 200);
    assert.equal((await http('DELETE', `/boards/${board.body.id}`, { token: admin() })).status, 204);

    assert.equal((await http('POST', '/tenants', { token: admin(), body: { organizationId: w.abc.id, name: 'New Branch' } })).status, 403, 'only Org Admins create tenants');
    assert.equal((await http('PUT', `/tenants/${w.hyd.id}`, { token: admin(), body: { name: 'Renamed' } })).status, 403);
    assert.equal((await http('DELETE', `/tenants/${w.hyd.id}`, { token: admin() })).status, 403);
    const elevate = await http('POST', `/tenants/${w.hyd.id}/members`, { token: admin(), body: { email: w.users.asha.email, role: 'org_admin' } });
    assert.equal(elevate.status, 400, 'a Tenant Admin cannot hand out org_admin');
    assert.equal((await http('PUT', `/boards/${w.blrBoard.id}`, { token: admin(), body: { name: 'x' } })).status, 404);
  });

  it('Org Admin: manages organization, tenants and members', async () => {
    const t = await http('POST', '/tenants', { token: orgAdmin(), body: { organizationId: w.abc.id, name: 'Chennai' } });
    assert.equal(t.status, 201);
    const dup = await http('POST', '/tenants', { token: orgAdmin(), body: { organizationId: w.abc.id, name: 'Chennai' } });
    assert.equal(dup.status, 409);
    assert.equal((await http('PUT', `/tenants/${t.body.id}`, { token: orgAdmin(), body: { name: 'Chennai HQ' } })).body.name, 'Chennai HQ');
    assert.equal((await http('DELETE', `/tenants/${t.body.id}`, { token: orgAdmin() })).status, 204);
    assert.equal((await http('PUT', `/organizations/${w.abc.id}`, { token: orgAdmin(), body: { name: 'ABC Technologies Ltd' } })).body.name, 'ABC Technologies Ltd');
    const members = (await http('GET', `/organizations/${w.abc.id}/members`, { token: orgAdmin() })).body.members;
    assert.ok(members.some((m) => m.role === 'org_admin' && m.user.id === w.users.rahul.id));
    assert.equal((await http('PUT', `/organizations/${w.abc.id}`, { token: w.users.priya.token, body: { name: 'x' } })).status, 403);
    assert.equal((await http('DELETE', `/organizations/${w.abc.id}`, { token: w.users.priya.token })).status, 403);
  });

  it('removing a membership removes access, and the last Org Admin cannot be removed', async () => {
    const members = (await http('GET', `/tenants/${w.hyd.id}/members`, { token: admin() })).body.members;
    const asha = await http('POST', `/tenants/${w.hyd.id}/members`, { token: admin(), body: { email: w.users.asha.email, role: 'member' } });
    assert.equal(asha.status, 201);
    assert.equal((await http('GET', `/boards?tenantId=${w.hyd.id}`, { token: w.users.asha.token })).status, 200);
    assert.equal((await http('DELETE', `/memberships/${asha.body.id}`, { token: admin() })).status, 204);
    assert.equal((await http('GET', `/boards?tenantId=${w.hyd.id}`, { token: w.users.asha.token })).status, 403);

    const rahulMembership = members.find((m) => m.user.id === w.users.rahul.id);
    assert.equal(rahulMembership.viaOrganization, true);
    const last = await http('DELETE', `/memberships/${rahulMembership.id}`, { token: orgAdmin() });
    assert.equal(last.status, 409);
    assert.equal(last.body.error.code, 'LAST_ORG_ADMIN');
    // a Tenant Admin may not touch organization-level memberships
    assert.equal((await http('DELETE', `/memberships/${rahulMembership.id}`, { token: admin() })).status, 403);
  });
});

describe('CRUD, validation and activity', () => {
  const t = () => w.users.priya.token;

  it('validates task input', async () => {
    const base = { boardId: w.hydBoard.id, columnId: w.hydBoard.col['To Do'] };
    for (const bad of [{ title: '' }, { title: '   ' }, { title: 'x'.repeat(201) }, { title: 'ok', priority: 'asap' }, { title: 'ok', dueDate: '2026-13-45' }, { title: 'ok', labels: 'a' }, {}]) {
      const res = await http('POST', '/tasks', { token: t(), body: { ...base, ...bad } });
      assert.equal(res.status, 400, JSON.stringify(bad));
    }
    assert.equal((await http('GET', '/tasks/not-a-uuid', { token: t() })).status, 400);
    assert.equal((await http('PUT', `/tasks/${w.hydTask.id}`, { token: t(), body: { title: 'no version' } })).status, 400);
  });

  it('creates, reads, updates and soft-deletes a task with all fields', async () => {
    const created = await http('POST', '/tasks', {
      token: t(),
      body: { boardId: w.hydBoard.id, columnId: w.hydBoard.col['In Progress'], title: '  Register API  ', description: 'bcrypt', assignedTo: w.users.arjun.id, priority: 'high', dueDate: '2030-01-31', labels: ['backend'] },
    });
    assert.equal(created.status, 201);
    const task = created.body;
    assert.equal(task.title, 'Register API');
    assert.equal(task.dueDate, '2030-01-31');
    assert.equal(task.assignee.name, 'Arjun');
    assert.equal(task.version, 1);

    const updated = await http('PUT', `/tasks/${task.id}`, { token: t(), body: { expectedVersion: 1, priority: 'urgent', dueDate: null, labels: ['backend', 'security'] } });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.version, 2);
    assert.equal(updated.body.dueDate, null);

    const same = await http('PUT', `/tasks/${task.id}`, { token: t(), body: { expectedVersion: 2, priority: 'urgent' } });
    assert.equal(same.body.version, 2, 'an update that changes nothing does not bump the version');

    const del = await http('DELETE', `/tasks/${task.id}`, { token: t() });
    assert.equal(del.status, 200);
    assert.ok(del.body.deletedAt);
    const list = (await http('GET', `/tasks?boardId=${w.hydBoard.id}`, { token: t() })).body.tasks;
    assert.ok(!list.some((x) => x.id === task.id), 'deleted tasks disappear from lists');
    const restored = await http('POST', `/tasks/${task.id}/restore`, { token: t() });
    assert.equal(restored.body.deletedAt, null);
    assert.ok((await http('GET', `/tasks?boardId=${w.hydBoard.id}`, { token: t() })).body.tasks.some((x) => x.id === task.id));
  });

  it('refuses to delete a column that still has tasks', async () => {
    const res = await http('DELETE', `/columns/${w.hydBoard.col['To Do']}`, { token: t() });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'COLUMN_NOT_EMPTY');
  });

  it('records activity for every important action, newest first, tenant-scoped', async () => {
    const created = (await http('POST', '/boards', { token: t(), body: { tenantId: w.hyd.id, name: 'Activity Board' } })).body;
    const board = { ...created, col: Object.fromEntries(created.columns.map((c) => [c.name, c.id])) };
    const task = await w.task(board, t(), 'Audit me');
    await http('PUT', `/tasks/${task.id}`, { token: t(), body: { expectedVersion: 1, title: 'Audit me again' } });
    await http('PATCH', `/tasks/${task.id}/move`, { token: w.users.arjun.token, body: { columnId: board.col['Done'], expectedVersion: 2 } });
    await http('DELETE', `/tasks/${task.id}`, { token: t() });

    const feed = (await http('GET', `/tenants/${w.hyd.id}/activity?boardId=${board.id}`, { token: w.users.arjun.token })).body.activity;
    assert.deepEqual(feed.map((a) => a.action), ['deleted', 'moved', 'updated', 'created', 'created']);
    const moved = feed[1];
    assert.equal(moved.user.name, 'Arjun');
    assert.equal(moved.details.from.name, 'To Do');
    assert.equal(moved.details.to.name, 'Done');
    assert.equal(feed[2].details.changes.title.to, 'Audit me again');

    const forTask = (await http('GET', `/tasks/${task.id}/activity`, { token: t() })).body.activity;
    assert.equal(forTask.length, 4);
    assert.ok(feed.every((a) => a.tenantId === w.hyd.id));
    const other = (await http('GET', `/tenants/${w.blr.id}/activity`, { token: w.users.sneha.token })).body.activity;
    assert.ok(other.every((a) => a.tenantId === w.blr.id));
    assert.ok(!other.some((a) => a.boardId === board.id), 'Bangalore never sees Hyderabad history');
  });
});
