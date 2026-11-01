// Decouples services from Socket.IO. Services call publish() after a transaction
// has committed; the socket layer installs the real implementation at startup.
// In unit tests (no socket server) every call is a harmless no-op.
let impl = {
  emit() {},
  revalidateUser: async () => {},
  closeTenant() {},
};

export const setRealtime = (next) => {
  impl = { ...impl, ...next };
};

export const roomOf = (tenantId) => `tenant:${tenantId}`;

/** Broadcast to every authorised socket currently joined to the tenant's room. */
export const publish = (tenantId, event, payload) => impl.emit(tenantId, event, payload);

/** Re-check a user's sockets after a membership change; revoked ones leave the room. */
export const revalidateUser = (userId) => impl.revalidateUser(userId);

/** Evict everybody from a tenant room (tenant deleted). */
export const closeTenant = (tenantId) => impl.closeTenant(tenantId);
