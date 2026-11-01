import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { closeDatabase, initDatabase, query, tx } from '../config/database.js';
import { env } from '../config/env.js';
import { runMigrations } from './migrate.js';

export const DEMO_PASSWORD = 'Demo@1234';

const USERS = [
  { key: 'rahul', name: 'Rahul Sharma', email: 'rahul@abc.example' },
  { key: 'priya', name: 'Priya Reddy', email: 'priya@abc.example' },
  { key: 'arjun', name: 'Arjun Mehta', email: 'arjun@abc.example' },
  { key: 'sneha', name: 'Sneha Iyer', email: 'sneha@abc.example' },
  { key: 'vikram', name: 'Vikram Rao', email: 'vikram@abc.example' },
  { key: 'kiran', name: 'Kiran Patil', email: 'kiran@xyz.example' },
  { key: 'meera', name: 'Meera Nair', email: 'meera@xyz.example' },
];

const ORGS = [
  { key: 'abc', name: 'ABC Technologies', tenants: ['Hyderabad', 'Bangalore', 'Chennai'] },
  { key: 'xyz', name: 'XYZ Solutions', tenants: ['Mumbai', 'Pune'] },
];

// [user, organization, tenant | null, role]
const MEMBERSHIPS = [
  ['rahul', 'abc', null, 'org_admin'],
  ['priya', 'abc', 'Hyderabad', 'tenant_admin'],
  ['arjun', 'abc', 'Hyderabad', 'member'],
  ['sneha', 'abc', 'Bangalore', 'tenant_admin'],
  ['vikram', 'abc', 'Bangalore', 'member'],
  // Kiran belongs to two organizations: a member in XYZ Mumbai and in ABC Chennai
  ['kiran', 'xyz', 'Mumbai', 'member'],
  ['kiran', 'abc', 'Chennai', 'member'],
  ['meera', 'xyz', null, 'org_admin'],
];

const COLUMNS = ['To Do', 'In Progress', 'Testing', 'Done'];

// task: [title, assignee, priority, dueInDays | null, labels, description]
const BOARDS = [
  {
    org: 'abc', tenant: 'Hyderabad', name: 'Website Development', createdBy: 'priya',
    description: 'Customer portal: authentication, dashboard and deployment.',
    tasks: {
      'To Do': [
        ['Create Login Page', 'rahul', 'high', 5, ['frontend'], 'Email + password form with validation and error states.'],
        ['Fix API Validation', 'arjun', 'medium', 7, ['backend', 'bug'], 'Reject malformed payloads with a 400 and a field-level message.'],
        ['Design Dashboard Wireframes', 'priya', 'low', 10, ['design'], ''],
      ],
      'In Progress': [
        ['Develop Registration API', 'arjun', 'high', 3, ['backend'], 'POST /api/auth/register with bcrypt hashing and duplicate email handling.'],
        ['Set Up CI Pipeline', 'rahul', 'medium', 6, ['devops'], 'Run lint and tests on every pull request.'],
      ],
      Testing: [['Test Authentication', 'priya', 'urgent', 1, ['qa'], 'Cover token expiry, refresh and logout.']],
      Done: [
        ['Deploy Dashboard', 'rahul', 'medium', null, ['devops'], ''],
        ['Project Kickoff and Requirements', 'priya', 'low', null, ['planning'], ''],
      ],
    },
  },
  {
    org: 'abc', tenant: 'Hyderabad', name: 'Mobile Application Development', createdBy: 'priya',
    description: 'iOS and Android companion app.',
    tasks: {
      'To Do': [
        ['Push Notification Service', 'arjun', 'high', 12, ['backend'], ''],
        ['Offline Sync Strategy', 'priya', 'medium', 14, ['architecture'], 'Decide between last-write-wins and field-level merge.'],
      ],
      'In Progress': [['Onboarding Screens', 'rahul', 'medium', 4, ['frontend'], '']],
      Testing: [['Biometric Login QA', 'priya', 'high', 2, ['qa'], '']],
      Done: [['App Store Listing Draft', 'arjun', 'low', null, ['marketing'], '']],
    },
  },
  {
    org: 'abc', tenant: 'Bangalore', name: 'CRM Development', createdBy: 'sneha',
    description: 'Sales CRM for the Bangalore team.',
    tasks: {
      'To Do': [
        ['Lead Import via CSV', 'sneha', 'medium', 8, ['backend'], ''],
        ['Pipeline Stage Customisation', 'vikram', 'low', 15, ['frontend'], ''],
      ],
      'In Progress': [['Contact Deduplication', 'vikram', 'high', 3, ['backend', 'data'], 'Fuzzy match on email and phone.']],
      Done: [['Role Based Views', 'sneha', 'medium', null, ['security'], '']],
    },
  },
  {
    org: 'abc', tenant: 'Bangalore', name: 'AI Automation', createdBy: 'sneha',
    description: 'Internal automation experiments.',
    tasks: {
      'To Do': [['Email Triage Agent', 'sneha', 'high', 9, ['ai'], '']],
      'In Progress': [['Prompt Evaluation Harness', 'vikram', 'medium', 5, ['ai', 'testing'], '']],
      Done: [['Vendor Shortlist', 'sneha', 'low', null, ['research'], '']],
    },
  },
  {
    org: 'abc', tenant: 'Chennai', name: 'Logistics Dashboard', createdBy: 'rahul',
    description: 'Fleet and shipment visibility.',
    tasks: {
      'To Do': [['Map Clustering for Shipments', 'kiran', 'medium', 11, ['frontend'], '']],
      'In Progress': [['Driver Status Feed', 'kiran', 'high', 4, ['backend'], '']],
    },
  },
  {
    org: 'xyz', tenant: 'Mumbai', name: 'Customer Support Platform', createdBy: 'meera',
    description: 'Shared inbox, SLAs and escalations.',
    tasks: {
      'To Do': [['Ticket SLA Timers', 'kiran', 'high', 6, ['backend'], '']],
      'In Progress': [['Canned Responses', 'kiran', 'medium', 3, ['frontend'], '']],
      Testing: [['Escalation Rules', 'meera', 'urgent', 1, ['qa'], '']],
      Done: [['Inbox Prototype', 'meera', 'low', null, ['design'], '']],
    },
  },
  {
    org: 'xyz', tenant: 'Pune', name: 'Warehouse Tracking', createdBy: 'meera',
    description: 'Inbound and outbound stock movements.',
    tasks: {
      'To Do': [['Barcode Scanner Integration', 'meera', 'medium', 13, ['hardware'], '']],
      'In Progress': [['Stock Count Reconciliation', 'meera', 'high', 5, ['backend'], '']],
    },
  },
];

const isoDate = (offsetDays) => new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);

/** Loads the demo organizations, users, boards and tasks. All accounts share DEMO_PASSWORD. */
export async function seedDemo({ onlyIfEmpty = false } = {}) {
  if (onlyIfEmpty) {
    const { rows } = await query('SELECT count(*)::int AS n FROM users');
    if (rows[0].n > 0) return false;
  }
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, env.bcryptRounds);

  await tx(async (c) => {
    const userIds = {};
    for (const u of USERS) {
      const r = await c.query('INSERT INTO users (name, email, password_hash) VALUES ($1,$2,$3) RETURNING id', [u.name, u.email, passwordHash]);
      userIds[u.key] = r.rows[0].id;
    }
    const orgIds = {};
    const tenantIds = {};
    for (const o of ORGS) {
      orgIds[o.key] = (await c.query('INSERT INTO organizations (name) VALUES ($1) RETURNING id', [o.name])).rows[0].id;
      for (const t of o.tenants) {
        tenantIds[`${o.key}:${t}`] = (
          await c.query('INSERT INTO tenants (organization_id, name) VALUES ($1,$2) RETURNING id', [orgIds[o.key], t])
        ).rows[0].id;
      }
    }
    for (const [user, org, tenant, role] of MEMBERSHIPS) {
      await c.query('INSERT INTO memberships (user_id, organization_id, tenant_id, role) VALUES ($1,$2,$3,$4)', [
        userIds[user],
        orgIds[org],
        tenant ? tenantIds[`${org}:${tenant}`] : null,
        role,
      ]);
    }

    let hoursAgo = 96;
    for (const b of BOARDS) {
      const tenantId = tenantIds[`${b.org}:${b.tenant}`];
      const board = (
        await c.query(
          'INSERT INTO boards (organization_id, tenant_id, name, description, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id',
          [orgIds[b.org], tenantId, b.name, b.description, userIds[b.createdBy]],
        )
      ).rows[0];
      await c.query(
        `INSERT INTO activity_logs (tenant_id, user_id, board_id, entity_type, entity_id, action, details, created_at)
         VALUES ($1,$2,$3,'board',$3,'created',$4, now() - ($5 || ' hours')::interval)`,
        [tenantId, userIds[b.createdBy], board.id, JSON.stringify({ name: b.name }), String(hoursAgo)],
      );
      const columnIds = {};
      for (const [i, name] of COLUMNS.entries()) {
        columnIds[name] = (
          await c.query('INSERT INTO columns (board_id, tenant_id, name, position) VALUES ($1,$2,$3,$4) RETURNING id', [board.id, tenantId, name, i + 1])
        ).rows[0].id;
      }
      for (const [colName, tasks] of Object.entries(b.tasks)) {
        for (const [i, [title, assignee, priority, due, labels, description]] of tasks.entries()) {
          hoursAgo = Math.max(hoursAgo - 1, 1);
          const task = (
            await c.query(
              `INSERT INTO tasks (board_id, column_id, tenant_id, title, description, assigned_to, priority, due_date, labels, position, created_by)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
              [board.id, columnIds[colName], tenantId, title, description, userIds[assignee], priority, due === null ? null : isoDate(due), labels, (i + 1) * 1000, userIds[b.createdBy]],
            )
          ).rows[0];
          await c.query(
            `INSERT INTO activity_logs (tenant_id, user_id, board_id, entity_type, entity_id, action, details, created_at)
             VALUES ($1,$2,$3,'task',$4,'created',$5, now() - ($6 || ' hours')::interval)`,
            [tenantId, userIds[b.createdBy], board.id, task.id, JSON.stringify({ title, column: { id: columnIds[colName], name: colName } }), String(hoursAgo)],
          );
        }
      }
    }
  });
  console.log(`[seed] demo data loaded (password for every demo account: ${DEMO_PASSWORD})`);
  return true;
}

export const DEMO_ACCOUNTS = USERS.map((u) => ({ name: u.name, email: u.email }));

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  (async () => {
    await runMigrations();
    await initDatabase();
    const loaded = await seedDemo({ onlyIfEmpty: true });
    if (!loaded) console.log('[seed] database already has users; nothing to do');
    await closeDatabase();
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
