import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, refreshSession, tokenStore } from '../services/api.js';
import { disconnectSocket } from '../services/socket.js';

const AuthCtx = createContext(null);
const ANON = { status: 'anon', user: null, organizations: [] };

export function AuthProvider({ children }) {
  const [state, setState] = useState({ status: 'loading', user: null, organizations: [] });

  const reload = useCallback(async () => {
    const me = await api.me();
    setState({ status: 'authed', user: me.user, organizations: me.organizations });
    return me;
  }, []);

  // On page load: the httpOnly refresh cookie is the only thing that survives a reload.
  useEffect(() => {
    (async () => {
      try {
        await refreshSession();
        await reload();
      } catch {
        setState(ANON);
      }
    })();
  }, [reload]);

  // Keep the short-lived access token fresh; a revoked session drops us back to the login page.
  useEffect(() => {
    if (state.status !== 'authed') return undefined;
    const id = setInterval(() => refreshSession().catch(() => setState(ANON)), 10 * 60 * 1000);
    return () => clearInterval(id);
  }, [state.status]);

  const login = useCallback(
    async (credentials) => {
      const data = await api.login(credentials);
      tokenStore.set(data.accessToken);
      await reload();
    },
    [reload],
  );

  const register = useCallback(
    async (details) => {
      const data = await api.register(details);
      tokenStore.set(data.accessToken);
      await reload();
    },
    [reload],
  );

  const logout = useCallback(async () => {
    await api.logout().catch(() => {});
    tokenStore.set(null);
    disconnectSocket();
    setState(ANON);
    try {
      localStorage.removeItem('kanban.workspace');
    } catch {
      /* storage can be unavailable */
    }
  }, []);

  const value = useMemo(() => ({ ...state, reload, login, register, logout }), [state, reload, login, register, logout]);
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export const useAuth = () => useContext(AuthCtx);
