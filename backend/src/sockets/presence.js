/**
 * In-memory presence, keyed by socket so that a user with several tabs open stays
 * "online" until the LAST of their sockets disconnects.
 *
 * Single-process by design (see README "Scaling"): with several API instances this
 * map would move to Redis alongside the Socket.IO Redis adapter.
 */
export class PresenceTracker {
  constructor() {
    /** @type {Map<string, {tenantId: string, user: {id: string, name: string}, boardId: string | null}>} */
    this.sockets = new Map();
  }

  add(socketId, tenantId, user) {
    const wasOnline = this.isOnline(tenantId, user.id);
    this.sockets.set(socketId, { tenantId, user: { id: user.id, name: user.name }, boardId: null });
    return { becameOnline: !wasOnline };
  }

  /** Removes a socket; reports its previous tenant and whether that user is now fully offline there. */
  remove(socketId) {
    const entry = this.sockets.get(socketId);
    if (!entry) return null;
    this.sockets.delete(socketId);
    return { tenantId: entry.tenantId, user: entry.user, wentOffline: !this.isOnline(entry.tenantId, entry.user.id) };
  }

  get(socketId) {
    return this.sockets.get(socketId) ?? null;
  }

  setBoard(socketId, boardId) {
    const entry = this.sockets.get(socketId);
    if (entry) entry.boardId = boardId;
  }

  isOnline(tenantId, userId) {
    for (const e of this.sockets.values()) if (e.tenantId === tenantId && e.user.id === userId) return true;
    return false;
  }

  /** One row per user: how many connections and which boards they are looking at. */
  list(tenantId) {
    const byUser = new Map();
    for (const e of this.sockets.values()) {
      if (e.tenantId !== tenantId) continue;
      const row = byUser.get(e.user.id) ?? { id: e.user.id, name: e.user.name, connections: 0, boardIds: new Set() };
      row.connections += 1;
      if (e.boardId) row.boardIds.add(e.boardId);
      byUser.set(e.user.id, row);
    }
    return [...byUser.values()]
      .map((r) => ({ ...r, boardIds: [...r.boardIds] }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  socketsOfUser(userId) {
    return [...this.sockets.entries()].filter(([, e]) => e.user.id === userId).map(([id, e]) => ({ socketId: id, ...e }));
  }

  socketsOfTenant(tenantId) {
    return [...this.sockets.entries()].filter(([, e]) => e.tenantId === tenantId).map(([id, e]) => ({ socketId: id, ...e }));
  }
}
