// Small, honest benchmark: API latency, concurrent writes and WebSocket fan-out.
// Runs against a throw-away PostgreSQL started by embedded-postgres, single Node process.
//   npm run bench
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { io as connect } from 'socket.io-client';

process.env.NODE_ENV = 'test';
process.env.RATE_LIMIT = 'off';

const TASKS = Number(process.env.BENCH_TASKS ?? 2000);
const FANOUT = Number(process.env.BENCH_SOCKETS ?? 200);

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
const pct = (arr, p) => [...arr].sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor((p / 100) * arr.length))];
const ms = (n) => `${n.toFixed(1)} ms`;
const timed = async (fn) => {
  const t = performance.now();
  await fn();
  return performance.now() - t;
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanban-bench-'));
const pgPort = await freePort();
const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'postgres', port: pgPort, persistent: false, onLog: () => {}, onError: () => {} });
await pg.initialise();
await pg.start();
await pg.createDatabase('bench');
process.env.DATABASE_URL = `postgres://postgres:postgres@localhost:${pgPort}/bench`;

const { startServer } = await import('../src/server.js');
const db = await import('../src/config/database.js');
const server = await startServer({ port: 0 });
const base = `http://localhost:${server.port}`;

const api = async (method, url, token, body) => {
  const res = await fetch(`${base}/api${url}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

// ---- setup through the API, then bulk-load tasks with SQL ----------------------------
const reg = await api('POST', '/auth/register', null, { name: 'Bench Admin', email: 'bench@example.test', password: 'Password@123' });
const token = reg.body.accessToken;
const org = (await api('POST', '/organizations', token, { name: 'Bench Org', firstTenantName: 'Branch' })).body;
const tenant = org.tenants[0];
const board = (await api('POST', '/boards', token, { tenantId: tenant.id, name: 'Big board' })).body;
const cols = board.columns.map((c) => c.id);
await db.query(
  `INSERT INTO tasks (board_id, column_id, tenant_id, title, position, priority, labels)
   SELECT $1, ($2::uuid[])[1 + (g % 4)], $3, 'Task ' || g, g * 1000.0, 'medium', ARRAY['bench']
     FROM generate_series(1, $4) g`,
  [board.id, cols, tenant.id, TASKS],
);

console.log(`\nBenchmark: ${TASKS} cards on one board, 1 Node process, embedded PostgreSQL, ${os.cpus()[0].model}, ${os.cpus().length} cores\n`);
const rows = [];

// 1. snapshot of a big board
await api('GET', `/boards/${board.id}/snapshot`, token); // warm-up
const snap = [];
for (let i = 0; i < 50; i++) snap.push(await timed(() => api('GET', `/boards/${board.id}/snapshot`, token)));
rows.push([`GET board snapshot (${TASKS} cards)`, '50 sequential', ms(pct(snap, 50)), ms(pct(snap, 95))]);

// 2. sequential moves
const list = (await api('GET', `/tasks?boardId=${board.id}`, token)).body.tasks;
const seq = [];
for (let i = 0; i < 200; i++) {
  const t = list[i];
  const r = await api('GET', `/tasks/${t.id}`, token);
  const dt = await timed(() => api('PATCH', `/tasks/${t.id}/move`, token, { columnId: cols[(i + 1) % 4], expectedVersion: r.body.version }));
  seq.push(dt);
}
rows.push(['PATCH move (writes task, log, broadcast)', '200 sequential', ms(pct(seq, 50)), ms(pct(seq, 95))]);

// 3. concurrent moves into ONE column (the lock-contended case)
const targets = list.slice(300, 340);
const t0 = performance.now();
const results = await Promise.all(targets.map((t) => api('PATCH', `/tasks/${t.id}/move`, token, { columnId: cols[0], expectedVersion: t.version })));
const dur = performance.now() - t0;
const ok = results.filter((r) => r.status === 200).length;
rows.push([`${targets.length} simultaneous moves into one column`, `${ok} ok / ${targets.length - ok} failed`, `${ms(dur)} total`, `${(ok / (dur / 1000)).toFixed(0)} moves/s`]);

// 4. optimistic-lock contention: 20 clients edit one card with the same version
const hot = (await api('GET', `/tasks/${list[500].id}`, token)).body;
const edits = await Promise.all(Array.from({ length: 20 }, (_, i) => api('PUT', `/tasks/${hot.id}`, token, { expectedVersion: hot.version, title: `edit ${i}` })));
const won = edits.filter((r) => r.status === 200).length;
const lost = edits.filter((r) => r.status === 409).length;
rows.push(['20 clients edit one card at the same version', `${won} won / ${lost} got 409`, '-', '-']);

// 5. WebSocket fan-out
const sockets = [];
const open = () =>
  new Promise((resolve, reject) => {
    const s = connect(base, { auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true });
    sockets.push(s);
    s.on('error', () => {});
    s.on('connect', () => s.emit('tenant:join', { tenantId: tenant.id }, (ack) => (ack.ok ? resolve(s) : reject(new Error(ack.code)))));
    s.on('connect_error', reject);
  });
// ramp up in batches: a burst of hundreds of simultaneous TCP connects exceeds the OS listen backlog
const joined = [];
for (let i = 0; i < FANOUT; i += 25) joined.push(...(await Promise.all(Array.from({ length: Math.min(25, FANOUT - i) }, open))));
const mover = list[900];
const lat = [];
const start = performance.now();
let got = 0;
await new Promise((resolve) => {
  for (const s of joined) {
    s.once('task:moved', () => {
      lat.push(performance.now() - start);
      if (++got === FANOUT) resolve();
    });
  }
  api('PATCH', `/tasks/${mover.id}/move`, token, { columnId: cols[3], expectedVersion: mover.version });
});
rows.push([`one move broadcast to ${FANOUT} connected sockets`, 'time until delivered', ms(pct(lat, 50)), ms(pct(lat, 100 - 1))]);

const w = [Math.max(...rows.map((r) => r[0].length)), 24, 14, 14];
const line = (r) => `| ${r.map((c, i) => String(c).padEnd(w[i])).join(' | ')} |`;
console.log(line(['Scenario', 'Detail', 'p50 / total', 'p95 / rate']));
console.log(`|${w.map((n) => '-'.repeat(n + 2)).join('|')}|`);
rows.forEach((r) => console.log(line(r)));
console.log('\nSingle machine, no network latency, one process: a smoke test of the design, not a capacity claim.\n');

sockets.forEach((s) => s.close());
await server.stop();
await pg.stop();
fs.rmSync(dir, { recursive: true, force: true });
process.exit(0);
