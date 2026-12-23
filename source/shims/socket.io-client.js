// Browser half of the in-process Socket.IO stand-in. Messages are copied as JSON, as they would be on the wire.
const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
export function io(opts) {
  const handlers = new Map();
  let server = null;
  const fire = (e, ...args) => [...(handlers.get(e) ?? [])].forEach((fn) => fn(...args));
  const socket = {
    connected: false,
    on(e, fn) { handlers.set(e, [...(handlers.get(e) ?? []), fn]); return socket; },
    off(e, fn) { handlers.set(e, (handlers.get(e) ?? []).filter((f) => f !== fn)); return socket; },
    connect() {
      if (socket.connected) return socket;
      opts.auth(async (auth) => {
        try {
          server = await window.kanbanClient.connect(copy(auth), {
            deliver: (e, p) => { const m = copy(p); setTimeout(() => fire(e, m), 0); },
            closed: (reason) => { socket.connected = false; fire('disconnect', reason); },
          });
          socket.connected = true;
          fire('connect');
        } catch (err) { fire('connect_error', err); }
      });
      return socket;
    },
    disconnect() { server?.close('io client disconnect'); return socket; },
    emit(e, payload, ack) { server?.receive(e, JSON.stringify(payload ?? null), (r) => ack?.(copy(r))); return socket; },
    timeout: () => ({ emit: (e, payload, cb) => socket.emit(e, payload, (r) => cb(null, r)) }),
  };
  window.addEventListener('pagehide', () => server?.close('transport close'));
  return socket;
}
