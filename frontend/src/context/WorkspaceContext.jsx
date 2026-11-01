import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { refreshSession, tokenStore } from '../services/api.js';
import { emitWithAck, getSocket } from '../services/socket.js';
import { useAuth } from './AuthContext.jsx';
import { useToast } from './ToastContext.jsx';

const WorkspaceCtx = createContext(null);
const STORAGE_KEY = 'kanban.workspace';

function readStored() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) ?? {};
  } catch {
    return {};
  }
}

const AUTH_ERRORS = new Set(['TOKEN_EXPIRED', 'INVALID_TOKEN', 'UNAUTHENTICATED']);

/**
 * Holds the selected organization + tenant (branch) and owns the realtime connection:
 * it joins the tenant's room, tracks presence, and reports connection health.
 * Everything the UI shows is limited to what /auth/me says the user may access.
 */
export function WorkspaceProvider({ children }) {
  const { status, organizations, reload, logout } = useAuth();
  const toast = useToast();
  const [selection, setSelection] = useState(readStored);

  const org = organizations.find((o) => o.id === selection.orgId) ?? organizations[0] ?? null;
  const tenant = org?.tenants.find((t) => t.id === selection.tenantId) ?? org?.tenants[0] ?? null;

  useEffect(() => {
    if (!org) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ orgId: org.id, tenantId: tenant?.id ?? null }));
    } catch {
      /* ignore */
    }
  }, [org, tenant]);

  const selectOrg = useCallback(
    (orgId) => {
      const next = organizations.find((o) => o.id === orgId);
      if (next) setSelection({ orgId, tenantId: next.tenants[0]?.id ?? null });
    },
    [organizations],
  );

  const selectTenant = useCallback(
    (tenantId) => {
      const owner = organizations.find((o) => o.tenants.some((t) => t.id === tenantId));
      if (owner) setSelection({ orgId: owner.id, tenantId });
    },
    [organizations],
  );

  // ---- realtime ----------------------------------------------------------
  const [connection, setConnection] = useState('connecting'); // connecting | connected | reconnecting | offline
  const [presence, setPresence] = useState([]);
  const [joinedTenantId, setJoinedTenantId] = useState(null);
  // bumped after a reconnect + re-join, telling open boards to refetch (events missed while offline are not replayed)
  const [syncEpoch, setSyncEpoch] = useState(0);
  const [membersEpoch, setMembersEpoch] = useState(0);

  const tenantIdRef = useRef(null);
  tenantIdRef.current = tenant?.id ?? null;
  const needsResync = useRef(false);

  const joinCurrent = useCallback(async () => {
    const wanted = tenantIdRef.current;
    if (!wanted) {
      await emitWithAck('tenant:leave', {});
      setJoinedTenantId(null);
      setPresence([]);
      return;
    }
    const ack = await emitWithAck('tenant:join', { tenantId: wanted });
    if (tenantIdRef.current !== wanted) return; // the user switched branch while we were joining
    if (!ack?.ok) {
      setJoinedTenantId(null);
      if (ack?.code === 'TENANT_FORBIDDEN') reload().catch(() => {});
      return;
    }
    setJoinedTenantId(wanted);
    setPresence(ack.users);
    if (needsResync.current) {
      needsResync.current = false;
      setSyncEpoch((n) => n + 1);
    }
  }, [reload]);

  useEffect(() => {
    if (status !== 'authed') return undefined;
    const socket = getSocket();

    const onConnect = () => {
      setConnection('connected');
      joinCurrent();
    };
    const onDisconnect = (reason) => {
      needsResync.current = true;
      setJoinedTenantId(null);
      if (reason === 'io client disconnect') return setConnection('offline');
      setConnection('reconnecting');
      // The server drops sockets whose token expired; fetch a new token and reconnect.
      if (reason === 'io server disconnect') refreshSession().then(() => socket.connect(), () => logout());
    };
    const onConnectError = (err) => {
      setConnection('reconnecting');
      // A refused handshake (expired token) is not retried automatically by socket.io.
      if (AUTH_ERRORS.has(err?.message)) refreshSession().then(() => socket.connect(), () => logout());
    };
    const onPresence = (payload) => {
      if (payload.tenantId === tenantIdRef.current) setPresence(payload.users);
    };
    const onRevoked = ({ tenantId }) => {
      if (tenantId !== tenantIdRef.current) return;
      toast.push('Your access to this branch was changed by an administrator.', 'warn', 8000);
      setJoinedTenantId(null);
      reload().catch(() => {});
    };
    const onMembers = () => setMembersEpoch((n) => n + 1);
    // keep the open socket authorised as the access token is renewed
    const unsubscribeToken = tokenStore.subscribe((token) => {
      if (token && socket.connected) socket.emit('auth:refresh', { token });
    });

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);
    socket.on('presence:update', onPresence);
    socket.on('access:revoked', onRevoked);
    socket.on('members:changed', onMembers);
    socket.on('auth:expired', () => {});
    if (!socket.connected) socket.connect();
    else onConnect();

    return () => {
      unsubscribeToken();
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectError);
      socket.off('presence:update', onPresence);
      socket.off('access:revoked', onRevoked);
      socket.off('members:changed', onMembers);
    };
  }, [status, joinCurrent, reload, logout, toast]);

  // switching branch (or finishing the first load) joins that branch's room
  useEffect(() => {
    const socket = getSocket();
    if (status === 'authed' && socket.connected) {
      setPresence([]);
      joinCurrent();
    }
  }, [tenant?.id, status, joinCurrent]);

  const value = useMemo(
    () => ({
      org,
      tenant,
      role: tenant?.role ?? null,
      isOrgAdmin: org?.role === 'org_admin',
      selectOrg,
      selectTenant,
      connection,
      presence,
      joined: joinedTenantId === tenant?.id && !!tenant,
      syncEpoch,
      membersEpoch,
    }),
    [org, tenant, selectOrg, selectTenant, connection, presence, joinedTenantId, syncEpoch, membersEpoch],
  );
  return <WorkspaceCtx.Provider value={value}>{children}</WorkspaceCtx.Provider>;
}

export const useWorkspace = () => useContext(WorkspaceCtx);
