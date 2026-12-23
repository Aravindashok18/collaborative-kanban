// Request and response objects for Express, without a network.
import { Readable } from 'stream';
import { EventEmitter } from 'events';
import { Buffer } from 'buffer';
export const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH', 'TRACE', 'CONNECT'];
export const STATUS_CODES = { 200: 'OK', 201: 'Created', 204: 'No Content', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict', 410: 'Gone', 413: 'Payload Too Large', 415: 'Unsupported Media Type', 422: 'Unprocessable Entity', 429: 'Too Many Requests', 500: 'Internal Server Error' };
export function IncomingMessage() { Readable.call(this); }
IncomingMessage.prototype = Object.create(Readable.prototype, { constructor: { value: IncomingMessage, writable: true, configurable: true } });
IncomingMessage.prototype._read = function read() {};
export function ServerResponse() { EventEmitter.call(this); }
ServerResponse.prototype = Object.create(EventEmitter.prototype, { constructor: { value: ServerResponse, writable: true, configurable: true } });
Object.assign(ServerResponse.prototype, {
  init(done) { this._h = new Map(); this._chunks = []; this.statusCode = 200; this.headersSent = false; this.finished = false; this.writableEnded = false; this._done = done; },
  setHeader(k, v) { this._h.set(k.toLowerCase(), v); return this; },
  getHeader(k) { return this._h.get(k.toLowerCase()); },
  getHeaders() { return Object.fromEntries(this._h); },
  getHeaderNames() { return [...this._h.keys()]; },
  hasHeader(k) { return this._h.has(k.toLowerCase()); },
  removeHeader(k) { this._h.delete(k.toLowerCase()); },
  writeHead(code, headers) { this.statusCode = code; for (const [k, v] of Object.entries(headers ?? {})) this.setHeader(k, v); return this; },
  _implicitHeader() {},
  write(chunk, encoding) { this._chunks.push(Buffer.from(chunk, encoding)); return true; },
  end(chunk, encoding) {
    if (this.finished) return this;
    if (chunk && typeof chunk !== 'function') this.write(chunk, encoding);
    this.headersSent = true; this.finished = true; this.writableEnded = true;
    this._done({ status: this.statusCode, headers: this._h, body: Buffer.concat(this._chunks).toString('utf8') });
    this.emit('finish'); this.emit('close');
    return this;
  },
});
export const createServer = () => { throw new Error('No network server in the browser demo'); };
export default { METHODS, STATUS_CODES, IncomingMessage, ServerResponse, createServer };
