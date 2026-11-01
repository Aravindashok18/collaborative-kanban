import { Navigate, Outlet, Route, Routes, useMatch } from 'react-router-dom';
import ConnectionBanner from './components/ConnectionBanner.jsx';
import Navbar from './components/Navbar.jsx';
import Toasts from './components/Toasts.jsx';
import { useAuth } from './context/AuthContext.jsx';
import { WorkspaceProvider } from './context/WorkspaceContext.jsx';
import BoardPage from './pages/BoardPage.jsx';
import { Login, Register } from './pages/AuthPages.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Members from './pages/Members.jsx';
import Organization from './pages/Organization.jsx';

function Shell() {
  const match = useMatch('/boards/:boardId');
  return (
    <div className="app">
      <Navbar boardId={match?.params.boardId} />
      <ConnectionBanner />
      <main className="main">
        <Outlet />
      </main>
    </div>
  );
}

function RequireAuth() {
  const { status } = useAuth();
  if (status === 'loading') return <div className="splash" role="status" aria-label="Loading"><span className="spinner" /></div>;
  if (status !== 'authed') return <Navigate to="/login" replace />;
  return (
    <WorkspaceProvider>
      <Shell />
    </WorkspaceProvider>
  );
}

export default function App() {
  return (
    <>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route element={<RequireAuth />}>
          <Route index element={<Dashboard />} />
          <Route path="boards/:boardId" element={<BoardPage />} />
          <Route path="members" element={<Members />} />
          <Route path="organization" element={<Organization />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <Toasts />
    </>
  );
}
