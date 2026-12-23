// node-postgres API on top of PGlite (PostgreSQL compiled to WebAssembly).
// PGlite has one connection, so a "client" is a turn on that connection.
let db = null;
export const setDb = (instance) => { db = instance; };
const plain = (v) => v;
const options = { parsers: { 1082: plain, 20: plain, 1700: plain } };

let tail = Promise.resolve();
function acquire() {
  let release;
  const turn = tail;
  tail = new Promise((r) => { release = r; });
  return turn.then(() => release);
}
async function run(text, params) {
  const values = params?.map((v) => (v === undefined ? null : v));
  const r = await db.query(text, values, options);
  return { rows: r.rows, rowCount: r.rows.length || r.affectedRows || 0 };
}
class Pool {
  on() {}
  async connect() {
    const release = await acquire();
    return { query: run, release };
  }
  async query(text, params) {
    const release = await acquire();
    try { return await run(text, params); } finally { release(); }
  }
  async end() {}
}
export default { Pool, Client: Pool, types: { setTypeParser() {} } };
