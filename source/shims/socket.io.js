// The part of the Socket.IO server API this app uses, delivered in-process instead of over a WebSocket.
let n = 0;
export let activeServer = null;
class ServerSocket {
  constructor(io, auth, client) {
    this.io = io; this.id = `demo-${++n}`; this.client = client; this.rooms = new Set([this.id]);
    this.handshake = { auth }; this.data = {}; this.handlers = new Map();
  }
  on(e, fn) { this.handlers.set(e, [...(this.handlers.get(e) ?? []), fn]); }
  fire(e, ...args) { for (const fn of this.handlers.get(e) ?? []) fn(...args); }
  /** Payload arrives as JSON text, so it is parsed here like a real network message. */
  receive(e, json, ack) { this.fire(e, JSON.parse(json), ack); }
  join(room) { this.rooms.add(room); }
  leave(room) { this.rooms.delete(room); }
  emit(e, payload) { this.client.deliver(e, payload); }
  to(room) { return { emit: (e, p) => this.io.send(room, e, p, this) }; }
  disconnect() { this.close('io server disconnect'); }
  close(reason) {
    if (!this.io.sockets.sockets.delete(this.id)) return;
    this.fire('disconnect', reason); this.client.closed(reason);
  }
}
export class Server {
  constructor() { this.sockets = { sockets: new Map() }; this.middleware = []; this.listeners = []; activeServer = this; }
  use(fn) { this.middleware.push(fn); }
  on(e, fn) { if (e === 'connection') this.listeners.push(fn); }
  send(room, e, payload, except) {
    for (const s of this.sockets.sockets.values()) if (s !== except && s.rooms.has(room)) s.emit(e, payload);
  }
  to(room) { return { emit: (e, p) => this.send(room, e, p) }; }
  close() {}
  async accept(auth, client) {
    const s = new ServerSocket(this, auth, client);
    for (const fn of this.middleware) await new Promise((ok, no) => fn(s, (err) => (err ? no(err) : ok())));
    this.sockets.sockets.set(s.id, s);
    this.listeners.forEach((fn) => fn(s));
    return s;
  }
}
