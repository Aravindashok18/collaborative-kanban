export { Buffer } from 'buffer';
export const process = globalThis.process ?? (globalThis.process = {
  env: { NODE_ENV: 'development', JWT_SECRET: 'browser-demo-only-secret-no-server-uses-this', SEED_DEMO: 'true', RATE_LIMIT: 'off', BCRYPT_ROUNDS: '6' },
  argv: ['demo'], nextTick: (fn, ...a) => queueMicrotask(() => fn(...a)), version: 'v22.0.0', versions: {}, platform: 'browser', cwd: () => '/', emitWarning() {}, on() {}, stderr: {}, stdout: {},
});
export const setImmediate = globalThis.setImmediate ?? ((fn, ...a) => setTimeout(fn, 0, ...a));
