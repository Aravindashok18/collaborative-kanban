// One pane of the demo: the unchanged React app, signed in as the account in the address.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import App from '../App.jsx';
import { AuthProvider } from '../context/AuthContext.jsx';
import { ToastProvider } from '../context/ToastContext.jsx';
import '../styles/app.css';
import './pane.css';

const client = (window.kanbanClient = window.parent.kanbanServer.createClient());
const realFetch = window.fetch.bind(window);
window.fetch = async (url, options = {}) => {
  if (typeof url !== 'string' || !url.startsWith('/api')) return realFetch(url, options);
  const r = await client.request(options.method ?? 'GET', url, options.headers, options.body);
  return new Response(r.status === 204 ? null : r.body, { status: r.status, headers: { 'Content-Type': r.type || 'application/json' } });
};

const json = { 'Content-Type': 'application/json' };
const email = new URLSearchParams(location.search).get('user');
const login = await client.request('POST', '/api/auth/login', json, JSON.stringify({ email, password: 'Demo@1234' }));
if (login.status === 200 && !location.hash) {
  const auth = { Authorization: `Bearer ${JSON.parse(login.body).accessToken}` };
  const me = JSON.parse((await client.request('GET', '/api/auth/me', auth)).body);
  const org = me.organizations[0];
  const tenant = org?.tenants[0];
  if (tenant) {
    localStorage.setItem('kanban.workspace', JSON.stringify({ orgId: org.id, tenantId: tenant.id }));
    const { boards } = JSON.parse((await client.request('GET', `/api/boards?tenantId=${tenant.id}`, auth)).body);
    const board = boards.find((b) => b.name === 'Website Development') ?? boards[0];
    if (board) location.hash = `#/boards/${board.id}`;
  }
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <HashRouter>
      <ToastProvider>
        <AuthProvider>
          <App />
        </AuthProvider>
      </ToastProvider>
    </HashRouter>
  </StrictMode>,
);
window.parent.postMessage({ kanbanPane: 'ready' }, location.origin);
