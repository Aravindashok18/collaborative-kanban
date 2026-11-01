// Thin fetch wrapper: JSON in/out, bearer token, and one silent refresh on expiry.

let accessToken = null;
const listeners = new Set();

export const tokenStore = {
  get: () => accessToken,
  set(token) {
    accessToken = token;
    listeners.forEach((fn) => fn(token));
  },
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

export class ApiError extends Error {
  constructor(status, payload) {
    const error = payload?.error ?? {};
    super(error.message ?? `Request failed (${status})`);
    this.status = status;
    this.code = error.code ?? 'ERROR';
    // On 409 / 410 the server returns the authoritative task.
    this.current = error.current ?? null;
    this.details = error;
  }
}

const AUTH_CODES = new Set(['TOKEN_EXPIRED', 'INVALID_TOKEN', 'UNAUTHENTICATED']);

async function send(method, path, { body, headers } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return { res, data: null };
  const data = await res.json().catch(() => null);
  return { res, data };
}

let refreshing = null;
/** Trades the httpOnly refresh cookie for a new access token. Concurrent callers share one request. */
export function refreshSession() {
  refreshing ??= (async () => {
    const { res, data } = await send('POST', '/auth/refresh');
    if (!res.ok) {
      tokenStore.set(null);
      throw new ApiError(res.status, data);
    }
    tokenStore.set(data.accessToken);
    return data;
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

export async function request(method, path, options = {}) {
  let { res, data } = await send(method, path, options);
  if (res.status === 401 && AUTH_CODES.has(data?.error?.code) && !options.noRefresh) {
    await refreshSession();
    ({ res, data } = await send(method, path, options));
  }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

const get = (p, o) => request('GET', p, o);
const post = (p, body, o) => request('POST', p, { ...o, body });
const put = (p, body, o) => request('PUT', p, { ...o, body });
const patch = (p, body, o) => request('PATCH', p, { ...o, body });
const del = (p, o) => request('DELETE', p, o);

const idemKey = () => ({ headers: { 'Idempotency-Key': crypto.randomUUID() } });

export const api = {
  config: () => get('/config'),
  // auth
  register: (b) => post('/auth/register', b, { noRefresh: true }),
  login: (b) => post('/auth/login', b, { noRefresh: true }),
  logout: () => post('/auth/logout', undefined, { noRefresh: true }),
  me: () => get('/auth/me'),
  // organizations / tenants / members
  createOrganization: (b) => post('/organizations', b),
  updateOrganization: (id, b) => put(`/organizations/${id}`, b),
  orgMembers: (id) => get(`/organizations/${id}/members`),
  addOrgAdmin: (id, email) => post(`/organizations/${id}/members`, { email }),
  createTenant: (b) => post('/tenants', b),
  updateTenant: (id, b) => put(`/tenants/${id}`, b),
  deleteTenant: (id) => del(`/tenants/${id}`),
  tenantMembers: (id) => get(`/tenants/${id}/members`),
  addTenantMember: (id, b) => post(`/tenants/${id}/members`, b),
  updateMembership: (id, role) => put(`/memberships/${id}`, { role }),
  removeMembership: (id) => del(`/memberships/${id}`),
  tenantActivity: (id, params = {}) => get(`/tenants/${id}/activity?${new URLSearchParams(params)}`),
  // boards & columns
  boards: (tenantId) => get(`/boards?tenantId=${tenantId}`),
  createBoard: (b) => post('/boards', b),
  updateBoard: (id, b) => put(`/boards/${id}`, b),
  deleteBoard: (id) => del(`/boards/${id}`),
  snapshot: (id) => get(`/boards/${id}/snapshot`),
  createColumn: (b) => post('/columns', b),
  updateColumn: (id, b) => put(`/columns/${id}`, b),
  deleteColumn: (id) => del(`/columns/${id}`),
  // tasks
  createTask: (b) => post('/tasks', b, idemKey()),
  updateTask: (id, b) => put(`/tasks/${id}`, b),
  moveTask: (id, b) => patch(`/tasks/${id}/move`, b, idemKey()),
  deleteTask: (id) => del(`/tasks/${id}`),
  restoreTask: (id) => post(`/tasks/${id}/restore`),
  taskActivity: (id) => get(`/tasks/${id}/activity?limit=30`),
};
