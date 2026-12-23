// HS256 only, same call signatures the API uses.
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const mac = (text, secret) => b64(hmac(sha256, enc.encode(secret), enc.encode(text)));
const seconds = (v) => (typeof v === 'number' ? v : Number(v.slice(0, -1)) * { s: 1, m: 60, h: 3600, d: 86400 }[v.at(-1)]);
const err = (name, message) => Object.assign(new Error(message), { name });
function sign(payload, secret, { subject, issuer, expiresIn }) {
  const iat = Math.floor(Date.now() / 1000);
  const body = { ...payload, iat, exp: iat + seconds(expiresIn), iss: issuer, sub: subject };
  const head = `${b64(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })))}.${b64(enc.encode(JSON.stringify(body)))}`;
  return `${head}.${mac(head, secret)}`;
}
function verify(token, secret, { issuer }) {
  const [h, p, s] = String(token).split('.');
  if (!s || JSON.parse(dec.decode(unb64(h))).alg !== 'HS256' || mac(`${h}.${p}`, secret) !== s) throw err('JsonWebTokenError', 'invalid signature');
  const body = JSON.parse(dec.decode(unb64(p)));
  if (body.iss !== issuer) throw err('JsonWebTokenError', 'jwt issuer invalid');
  if (body.exp <= Date.now() / 1000) throw err('TokenExpiredError', 'jwt expired');
  return body;
}
export default { sign, verify };
