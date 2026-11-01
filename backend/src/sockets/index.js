import { Server } from 'socket.io';
import { z } from 'zod';
import { env } from '../config/env.js';
import { tenantTx } from '../config/database.js';
import { unauthorized } from '../lib/errors.js';
import { userFromClaims, verifyAccessToken } from '../lib/tokens.js';
import { getEffectiveAccess } from '../services/access.service.js';
import { PresenceTracker } from './presence.js';
import { roomOf, setRealtime } from './publisher.js';

const joinPayload = z.object({ tenantId: z.uuid() });
const viewPayload = z.object({ boardId: z.uuid().nullable() });
const refreshPayload = z.object({ token: z.string().min(10) });

const fail = (code, message) => ({ ok: false, code, message });

/**
 * Socket.IO server.
 *  - A socket must present a valid access token to connect.
 *  - It receives NOTHING until it joins a tenant room, and the server only lets it join
 *    after re-checking the user's membership in the database. A client can ask for any
 *    tenantId; it only gets in if it is genuinely a member.
 *  - A socket sits in at most one tenant room at a time, so switching branch leaves the old one.
 *  - Sockets cannot outlive their token: the client sends `auth:refresh` with each new
 *    access token, and the server drops the socket when the current one expires.
 */
export function attachRealtime(httpServer) {
  const io = new Server(httpServer, {
    cors: env.clientOrigins.length ? { origin: env.clientOrigins, credentials: true } : undefined,
    // heartbeat: a dead connection (laptop lid closed, wifi dropped) is detected in ~15s
    pingInterval: 8000,
    pingTimeout: 7000,
  });
  const presence = new PresenceTracker();

  const broadcastPresence = (tenantId) =>
    io.to(roomOf(tenantId)).emit('presence:update', { tenantId, users: presence.list(tenantId) });

  /** Takes a socket out of its tenant room and announces it. */
  function leaveTenant(socket) {
    const left = presence.remove(socket.id);
    if (!left) return null;
    socket.leave(roomOf(left.tenantId));
    if (left.wentOffline) io.to(roomOf(left.tenantId)).emit('presence:offline', { tenantId: left.tenantId, user: left.user });
    broadcastPresence(left.tenantId);
    return left;
  }

  io.use((socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token) throw unauthorized();
      const claims = verifyAccessToken(token);
      socket.data.user = userFromClaims(claims);
      socket.data.tokenExp = claims.exp;
      next();
    } catch (err) {
      next(new Error(err.code ?? 'UNAUTHENTICATED'));
    }
  });

  io.on('connection', (socket) => {
    const { user } = socket.data;
    socket.join(`user:${user.id}`);

    let expiryTimer;
    const armExpiry = () => {
      clearTimeout(expiryTimer);
      const ms = Math.max(socket.data.tokenExp * 1000 - Date.now(), 0);
      expiryTimer = setTimeout(() => {
        socket.emit('auth:expired');
        socket.disconnect(true);
      }, ms);
      expiryTimer.unref?.();
    };
    armExpiry();

    socket.on('auth:refresh', (payload, ack) => {
      try {
        const { token } = refreshPayload.parse(payload);
        const claims = verifyAccessToken(token);
        if (claims.sub !== user.id) throw unauthorized();
        socket.data.tokenExp = claims.exp;
        armExpiry();
        ack?.({ ok: true });
      } catch {
        ack?.(fail('INVALID_TOKEN', 'Invalid token'));
      }
    });

    socket.on('tenant:join', async (payload, ack) => {
      try {
        const parsed = joinPayload.safeParse(payload);
        if (!parsed.success) return ack?.(fail('VALIDATION_ERROR', 'tenantId must be a UUID'));
        const { tenantId } = parsed.data;

        // Authorisation happens here, against the database, on every join (also after every reconnect).
        const access = await getEffectiveAccess(user.id, tenantId);
        if (!access) return ack?.(fail('TENANT_FORBIDDEN', 'You do not have access to this tenant'));

        const current = presence.get(socket.id);
        if (current && current.tenantId !== tenantId) leaveTenant(socket);

        await socket.join(roomOf(tenantId));
        const { becameOnline } = presence.add(socket.id, tenantId, user);
        if (becameOnline) socket.to(roomOf(tenantId)).emit('presence:online', { tenantId, user: { id: user.id, name: user.name } });
        broadcastPresence(tenantId);
        ack?.({ ok: true, tenantId, role: access.role, users: presence.list(tenantId), serverTime: new Date().toISOString() });
      } catch (err) {
        console.error('[socket] tenant:join failed', err);
        ack?.(fail('INTERNAL_ERROR', 'Could not join tenant'));
      }
    });

    socket.on('tenant:leave', (_payload, ack) => {
      leaveTenant(socket);
      ack?.({ ok: true });
    });

    // Which board is this tab looking at? Only boards of the joined tenant are accepted.
    socket.on('board:view', async (payload, ack) => {
      try {
        const parsed = viewPayload.safeParse(payload);
        const entry = presence.get(socket.id);
        if (!parsed.success || !entry) return ack?.(fail('NOT_JOINED', 'Join a tenant first'));
        const { boardId } = parsed.data;
        if (boardId) {
          const found = await tenantTx(entry.tenantId, (c) =>
            c.query('SELECT 1 FROM boards WHERE id = $1 AND tenant_id = $2', [boardId, entry.tenantId]),
          );
          if (found.rowCount === 0) return ack?.(fail('NOT_FOUND', 'Board not found'));
        }
        presence.setBoard(socket.id, boardId);
        broadcastPresence(entry.tenantId);
        ack?.({ ok: true });
      } catch {
        ack?.(fail('INTERNAL_ERROR', 'Could not update board view'));
      }
    });

    socket.on('disconnect', () => {
      clearTimeout(expiryTimer);
      leaveTenant(socket);
    });
  });

  setRealtime({
    emit(tenantId, event, payload) {
      io.to(roomOf(tenantId)).emit(event, { tenantId, ...payload });
    },

    /** After a membership change: anyone who lost access is removed from the room immediately. */
    async revalidateUser(userId) {
      for (const entry of presence.socketsOfUser(userId)) {
        const access = await getEffectiveAccess(userId, entry.tenantId);
        if (access) continue;
        const socket = io.sockets.sockets.get(entry.socketId);
        if (!socket) continue;
        leaveTenant(socket);
        socket.emit('access:revoked', { tenantId: entry.tenantId });
      }
    },

    closeTenant(tenantId) {
      for (const entry of presence.socketsOfTenant(tenantId)) {
        const socket = io.sockets.sockets.get(entry.socketId);
        if (!socket) continue;
        leaveTenant(socket);
        socket.emit('access:revoked', { tenantId });
      }
    },
  });

  return io;
}
