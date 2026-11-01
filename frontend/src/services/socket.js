import { io } from 'socket.io-client';
import { tokenStore } from './api.js';

let socket = null;

/** One socket for the whole app. The token is read fresh on every (re)connect attempt. */
export function getSocket() {
  socket ??= io({
    autoConnect: false,
    auth: (cb) => cb({ token: tokenStore.get() }),
    reconnection: true,
    reconnectionDelay: 500,
    reconnectionDelayMax: 5000,
  });
  return socket;
}

export function disconnectSocket() {
  socket?.disconnect();
}

/** Emits an event and resolves with the server's acknowledgement (or a failure after a timeout). */
export function emitWithAck(event, payload, timeoutMs = 8000) {
  return new Promise((resolve) => {
    getSocket().timeout(timeoutMs).emit(event, payload, (err, ack) => {
      resolve(err ? { ok: false, code: 'TIMEOUT', message: 'No response from server' } : ack);
    });
  });
}
