import { PGlite } from 'PGLITE';
import init from '../src/database/migrations/001_init.sql';
import rls from '../src/database/migrations/002_row_level_security.sql';
import { Buffer } from 'buffer';
import { setDb } from 'pg';
import { IncomingMessage, ServerResponse } from 'http';
import { activeServer } from 'socket.io';
import { createApp } from './backend/src/app.js';
import { initDatabase, isRlsActive } from './backend/src/config/database.js';
import { seedDemo } from './backend/src/db/seed.js';
import { attachRealtime } from './backend/src/sockets/index.js';

export async function startDemoServer(onStep = () => {}) {
  onStep('Starting PostgreSQL in your browser…');
  const db = await PGlite.create();
  setDb(db);
  onStep('Creating tables and sample data…');
  await db.exec(init);
  await db.exec(rls);
  await initDatabase();
  await seedDemo();
  const app = createApp();
  attachRealtime(null);

  /** One browser window = one cookie jar, as with a real server. */
  function createClient() {
    const jar = new Map();
    function request(method, url, headers = {}, body) {
      return new Promise((resolve) => {
        const req = new IncomingMessage();
        const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
        const buf = body === undefined || body === null ? null : Buffer.from(body, 'utf8');
        if (buf) lower['content-length'] = String(buf.length);
        if (jar.size) lower.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
        lower.host = 'demo.local';
        const socket = { remoteAddress: '127.0.0.1', encrypted: true, readable: true, destroy() {} };
        Object.assign(req, { method, url, originalUrl: url, headers: lower, httpVersion: '1.1', httpVersionMajor: 1, httpVersionMinor: 1, socket, connection: socket, complete: false });
        const res = new ServerResponse();
        res.init((out) => {
          const set = [].concat(out.headers.get('set-cookie') ?? []);
          for (const line of set) {
            const [pair] = line.split(';');
            const i = pair.indexOf('=');
            const value = pair.slice(i + 1);
            if (value) jar.set(pair.slice(0, i), value); else jar.delete(pair.slice(0, i));
          }
          resolve({ status: out.status, body: out.body, type: out.headers.get('content-type') ?? '' });
        });
        res.req = req;
        res.socket = socket;
        app(req, res);
        if (buf) req.push(buf);
        req.push(null);
        req.complete = true;
      });
    }
    return { request, connect: (auth, client) => activeServer.accept(auth, client) };
  }
  return { createClient, db, rlsActive: isRlsActive() };
}
