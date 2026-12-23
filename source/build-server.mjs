import { build } from 'esbuild';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const std = require('node-stdlib-browser');
const S = path.resolve('src/shims');
const own = { pg: 'pg.js', jsonwebtoken: 'jsonwebtoken.js', crypto: 'crypto.js', 'socket.io': 'socket.io.js', http: 'http.js', net: 'net.js', fs: 'empty.js', async_hooks: 'empty.js', 'dotenv/config': 'empty.js', tty: 'empty.js', url: 'url.cjs' };
const plugin = { name: 'node-in-browser', setup(b) {
  b.onResolve({ filter: /^REALURL$/ }, () => ({ path: require.resolve(std.url) }));
  b.onResolve({ filter: /^PGLITE$/ }, () => ({ path: './pglite/index.js', external: true }));
  b.onResolve({ filter: /^[^./]/ }, (a) => {
    const id = a.path.replace(/^node:/, '');
    if (own[id]) return { path: path.join(S, own[id]) };
    if (std[id]) return { path: require.resolve(std[id]) };
  });
  b.onResolve({ filter: /migrate\.js$/ }, () => ({ path: path.join(S, 'migrate.js') }));
} };
await build({ entryPoints: ['src/server-entry.js'], outfile: process.argv[2] ?? 'dist/server/api.js', bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: true, loader: { '.sql': 'text' }, plugins: [plugin], inject: ['src/shims/globals.js'], define: { global: 'globalThis' }, logLevel: 'info', legalComments: 'none' });
