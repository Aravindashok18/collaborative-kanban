import { sha256 } from '@noble/hashes/sha2.js';
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export function createHash() {
  let text = '';
  const api = { update: (s) => { text += s; return api; }, digest: () => hex(sha256(new TextEncoder().encode(text))) };
  return api;
}
export const randomUUID = () => globalThis.crypto.randomUUID();
export const webcrypto = globalThis.crypto;
export default { createHash, randomUUID, webcrypto };
