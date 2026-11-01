// Test harness: a throw-away PostgreSQL (embedded-postgres) + the real API server + real sockets.
// Each test file runs in its own process, so each gets its own database.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { io as connectSocket } from 'socket.io-client';

process.env.NODE_ENV = 'test';

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function startEnv() {
  const pgPort = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanban-test-pg-'));
  const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'postgres', port: pgPort, persistent: false, onLog: () => {}, onError: () => {} });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('kanban_test');
  process.env.DATABASE_URL = `postgres://postgres:postgres@localhost:${pgPort}/kanban_test`;

  // imported only now, after DATABASE_URL is set
  const { startServer } = await import('../src/server.js');
  const server = await startServer({ port: 0 });
  const baseUrl = `http://localhost:${server.port}`;
  const sockets = [];

  const http = async (method, url, { token, body, headers = {} } = {}) => {
    const res = await fetch(`${baseUrl}/api${url}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, body: json, headers: res.headers };
  };

  /** Opens a socket (not yet joined to any tenant). Resolves once connected or rejects on auth failure. */
  const socket = (token) =>
    new Promise((resolve, reject) => {
      const s = connectSocket(baseUrl, { auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true });
      sockets.push(s);
      s.once('connect', () => resolve(s));
      s.once('connect_error', (err) => reject(err));
    });

  /** Disconnects every socket opened so far, so a test starts from a clean presence state. */
  const closeSockets = async () => {
    for (const s of sockets.splice(0)) s.close();
    await sleep(120);
  };

  const stop = async () => {
    for (const s of sockets) s.close();
    await server.stop();
    await pg.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return { http, socket, closeSockets, stop, baseUrl, server };
}

export const emitAck = (socket, event, payload) =>
  new Promise((resolve) => socket.emit(event, payload, (ack) => resolve(ack)));

/** Collects every occurrence of the given events on a socket. */
export function recorder(socket, events) {
  const log = [];
  for (const event of events) socket.on(event, (payload) => log.push({ event, payload }));
  return log;
}

let counter = 0;
const unique = () => `${Date.now().toString(36)}${(counter++).toString(36)}`;

/**
 * Builds the scenario from the assignment through the public API:
 *
 *   ABC Technologies (org)      rahul = Org Admin
 *     Hyderabad (tenant)        priya = Tenant Admin, arjun = Member
 *     Bangalore (tenant)        sneha = Tenant Admin
 *   XYZ Solutions (org)         kiran = Org Admin
 *     Mumbai (tenant)           asha  = Member
 */
export async function buildWorld(env) {
  const { http } = env;
  const run = unique();
  const users = {};
  for (const name of ['rahul', 'priya', 'arjun', 'sneha', 'kiran', 'asha']) {
    const res = await http('POST', '/auth/register', {
      body: { name: name[0].toUpperCase() + name.slice(1), email: `${name}.${run}@example.test`, password: 'Password@123' },
    });
    if (res.status !== 201) throw new Error(`register ${name} failed: ${JSON.stringify(res.body)}`);
    users[name] = { ...res.body.user, token: res.body.accessToken, password: 'Password@123' };
  }

  const abc = (await http('POST', '/organizations', { token: users.rahul.token, body: { name: 'ABC Technologies', firstTenantName: 'Hyderabad' } })).body;
  const hyd = abc.tenants[0];
  const blr = (await http('POST', '/tenants', { token: users.rahul.token, body: { organizationId: abc.id, name: 'Bangalore' } })).body;
  await http('POST', `/tenants/${hyd.id}/members`, { token: users.rahul.token, body: { email: users.priya.email, role: 'tenant_admin' } });
  await http('POST', `/tenants/${hyd.id}/members`, { token: users.priya.token, body: { email: users.arjun.email, role: 'member' } });
  await http('POST', `/tenants/${blr.id}/members`, { token: users.rahul.token, body: { email: users.sneha.email, role: 'tenant_admin' } });

  const xyz = (await http('POST', '/organizations', { token: users.kiran.token, body: { name: 'XYZ Solutions', firstTenantName: 'Mumbai' } })).body;
  const mum = xyz.tenants[0];
  await http('POST', `/tenants/${mum.id}/members`, { token: users.kiran.token, body: { email: users.asha.email, role: 'member' } });

  const board = async (tenant, token, name) => {
    const b = (await http('POST', '/boards', { token, body: { tenantId: tenant.id, name } })).body;
    return { ...b, col: Object.fromEntries(b.columns.map((c) => [c.name, c.id])) };
  };
  const hydBoard = await board(hyd, users.priya.token, 'Website Development');
  const blrBoard = await board(blr, users.sneha.token, 'CRM Development');
  const mumBoard = await board(mum, users.kiran.token, 'Customer Support');

  const task = async (b, token, title, column = 'To Do', extra = {}) =>
    (await http('POST', '/tasks', { token, body: { boardId: b.id, columnId: b.col[column], title, ...extra } })).body;

  return {
    run, users, abc, xyz, hyd, blr, mum, hydBoard, blrBoard, mumBoard, task,
    hydTask: await task(hydBoard, users.priya.token, 'Create Login Page'),
    blrTask: await task(blrBoard, users.sneha.token, 'Lead Import'),
    mumTask: await task(mumBoard, users.kiran.token, 'SLA Timers'),
  };
}
