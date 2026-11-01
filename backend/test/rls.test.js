// Database-level isolation, independent of the API layer.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { buildWorld, startEnv } from './helpers.js';

let env, w, db;
before(async () => {
  env = await startEnv();
  w = await buildWorld(env);
  db = await import('../src/config/database.js');
});
after(() => env.stop());

describe('row level security (second isolation layer)', () => {
  it('is active in the test database', () => {
    assert.equal(db.isRlsActive(), true);
  });

  it('a query WITHOUT any tenant filter only ever sees the current tenant', async () => {
    const seen = await db.tenantTx(w.hyd.id, async (c) => (await c.query('SELECT DISTINCT tenant_id FROM tasks')).rows);
    assert.deepEqual(seen.map((r) => r.tenant_id), [w.hyd.id]);
    const boards = await db.tenantTx(w.hyd.id, async (c) => (await c.query('SELECT DISTINCT tenant_id FROM boards')).rows);
    assert.deepEqual(boards.map((r) => r.tenant_id), [w.hyd.id]);
  });

  it('fetching another tenant\'s row by primary key returns nothing', async () => {
    const rows = await db.tenantTx(w.hyd.id, async (c) => (await c.query('SELECT id FROM tasks WHERE id = $1', [w.blrTask.id])).rows);
    assert.equal(rows.length, 0);
  });

  it('cannot update or delete another tenant\'s rows', async () => {
    const result = await db.tenantTx(w.hyd.id, async (c) => {
      const upd = await c.query(`UPDATE tasks SET title = 'pwned' WHERE id = $1`, [w.blrTask.id]);
      const del = await c.query('DELETE FROM tasks WHERE id = $1', [w.blrTask.id]);
      return [upd.rowCount, del.rowCount];
    });
    assert.deepEqual(result, [0, 0]);
    const still = await db.query('SELECT title FROM tasks WHERE id = $1', [w.blrTask.id]);
    assert.equal(still.rows[0].title, 'Lead Import');
  });

  it('cannot insert a row into another tenant', async () => {
    await assert.rejects(
      db.tenantTx(w.hyd.id, (c) =>
        c.query(`INSERT INTO tasks (board_id, column_id, tenant_id, title, position) VALUES ($1,$2,$3,'x',1)`, [w.blrBoard.id, w.blrBoard.col['To Do'], w.blr.id]),
      ),
      /row-level security/i,
    );
  });

  it('with no valid tenant context nothing is visible', async () => {
    const rows = await db.tenantTx('00000000-0000-4000-8000-000000000000', async (c) => (await c.query('SELECT id FROM tasks')).rows);
    assert.equal(rows.length, 0);
  });

  it('the tenant role cannot read password hashes or rewrite the audit trail', async () => {
    await assert.rejects(db.tenantTx(w.hyd.id, (c) => c.query('SELECT password_hash FROM users')), /permission denied/i);
    await assert.rejects(db.tenantTx(w.hyd.id, (c) => c.query('DELETE FROM activity_logs')), /permission denied/i);
    await assert.rejects(db.tenantTx(w.hyd.id, (c) => c.query(`UPDATE activity_logs SET action = 'x'`)), /permission denied/i);
    const memberships = await db.tenantTx(w.hyd.id, async (c) => (await c.query('SELECT DISTINCT tenant_id FROM memberships')).rows);
    assert.ok(memberships.every((m) => m.tenant_id === w.hyd.id || m.tenant_id === null), 'only this tenant\'s memberships (and org-level admins) are visible');
  });
});

describe('schema integrity (composite foreign keys)', () => {
  it('a task cannot point at a column of another board', async () => {
    await assert.rejects(
      db.query(`INSERT INTO tasks (board_id, column_id, tenant_id, title, position) VALUES ($1,$2,$3,'x',1)`, [w.hydBoard.id, w.blrBoard.col['To Do'], w.hyd.id]),
      /violates foreign key/i,
    );
  });

  it('a task cannot claim a tenant different from its board\'s', async () => {
    await assert.rejects(
      db.query(`INSERT INTO tasks (board_id, column_id, tenant_id, title, position) VALUES ($1,$2,$3,'x',1)`, [w.hydBoard.id, w.hydBoard.col['To Do'], w.blr.id]),
      /violates foreign key/i,
    );
  });

  it('a board cannot be attached to a tenant of another organization', async () => {
    await assert.rejects(
      db.query(`INSERT INTO boards (organization_id, tenant_id, name) VALUES ($1,$2,'x')`, [w.xyz.id, w.hyd.id]),
      /violates foreign key/i,
    );
  });

  it('a membership cannot join a user to a tenant of a different organization', async () => {
    await assert.rejects(
      db.query(`INSERT INTO memberships (user_id, organization_id, tenant_id, role) VALUES ($1,$2,$3,'member')`, [w.users.rahul.id, w.abc.id, w.mum.id]),
      /violates foreign key/i,
    );
  });

  it('an org_admin must be organization-level and everyone else tenant-level', async () => {
    await assert.rejects(
      db.query(`INSERT INTO memberships (user_id, organization_id, tenant_id, role) VALUES ($1,$2,$3,'org_admin')`, [w.users.asha.id, w.abc.id, w.hyd.id]),
      /memberships_scope_ck/,
    );
    await assert.rejects(
      db.query(`INSERT INTO memberships (user_id, organization_id, tenant_id, role) VALUES ($1,$2,NULL,'member')`, [w.users.asha.id, w.abc.id]),
      /memberships_scope_ck/,
    );
  });
});
