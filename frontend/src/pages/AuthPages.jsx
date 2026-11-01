import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Logo } from '../components/Navbar.jsx';
import Icon from '../components/Icon.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { api } from '../services/api.js';

const DEMO_PASSWORD = 'Demo@1234';
const DEMO_ACCOUNTS = [
  ['Rahul Sharma', 'rahul@abc.example', 'Org Admin · ABC Technologies'],
  ['Priya Reddy', 'priya@abc.example', 'Tenant Admin · Hyderabad'],
  ['Arjun Mehta', 'arjun@abc.example', 'Member · Hyderabad'],
  ['Sneha Iyer', 'sneha@abc.example', 'Tenant Admin · Bangalore'],
  ['Kiran Patil', 'kiran@xyz.example', 'Member · XYZ Mumbai and ABC Chennai'],
  ['Meera Nair', 'meera@xyz.example', 'Org Admin · XYZ Solutions'],
];

function AuthLayout({ title, subtitle, children, footer }) {
  return (
    <main className="auth">
      <section className="auth-hero">
        <div className="brand brand-light">
          <Logo />
          <span>Kanban Collab</span>
        </div>
        <h1>One board. Every branch. Live.</h1>
        <ul>
          <li><Icon name="building" /> Organizations with isolated branch workspaces</li>
          <li><Icon name="activity" /> Cards move on everyone's screen as they happen</li>
          <li><Icon name="shield" /> Role-based access enforced on the server</li>
        </ul>
      </section>
      <section className="auth-card">
        <h2>{title}</h2>
        <p className="muted">{subtitle}</p>
        {children}
        <p className="auth-footer">{footer}</p>
      </section>
    </main>
  );
}

export function Login() {
  const { status, login } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({ email: '', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [demo, setDemo] = useState(false);

  useEffect(() => {
    api.config().then((c) => setDemo(c.demoMode)).catch(() => {});
  }, []);

  if (status === 'authed') return <Navigate to="/" replace />;

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await login(form);
      navigate('/');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout title="Welcome back" subtitle="Sign in to your workspace." footer={<>New here? <Link to="/register">Create an account</Link></>}>
      <form onSubmit={submit} className="form">
        <label className="field">
          <span>Email</span>
          <input type="email" autoComplete="username" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        </label>
        <label className="field">
          <span>Password</span>
          <input type="password" autoComplete="current-password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        </label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="btn btn-primary btn-lg" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>

      {demo && (
        <div className="demo">
          <h3>Demo accounts</h3>
          <p className="muted small">Shared password <code>{DEMO_PASSWORD}</code>. Click one to fill the form. Open two different accounts in two browsers to see live collaboration.</p>
          <ul>
            {DEMO_ACCOUNTS.map(([name, email, role]) => (
              <li key={email}>
                <button type="button" onClick={() => setForm({ email, password: DEMO_PASSWORD })}>
                  <strong>{name}</strong>
                  <span>{role}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </AuthLayout>
  );
}

export function Register() {
  const { status, register } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({ name: '', email: '', password: '', confirm: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (status === 'authed') return <Navigate to="/" replace />;

  const submit = async (e) => {
    e.preventDefault();
    if (form.password !== form.confirm) return setError('Passwords do not match.');
    setBusy(true);
    setError('');
    try {
      await register({ name: form.name, email: form.email, password: form.password });
      navigate('/');
    } catch (err) {
      setError(err.details?.issues?.[0] ? `${err.details.issues[0].path}: ${err.details.issues[0].message}` : err.message);
    } finally {
      setBusy(false);
    }
  };
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  return (
    <AuthLayout title="Create your account" subtitle="Start an organization or ask an admin to add you to one." footer={<>Already have an account? <Link to="/login">Sign in</Link></>}>
      <form onSubmit={submit} className="form">
        <label className="field"><span>Full name</span><input required value={form.name} onChange={set('name')} autoComplete="name" maxLength={120} /></label>
        <label className="field"><span>Email</span><input type="email" required value={form.email} onChange={set('email')} autoComplete="email" /></label>
        <label className="field"><span>Password</span><input type="password" required minLength={8} value={form.password} onChange={set('password')} autoComplete="new-password" /><small className="muted">At least 8 characters.</small></label>
        <label className="field"><span>Confirm password</span><input type="password" required value={form.confirm} onChange={set('confirm')} autoComplete="new-password" /></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="btn btn-primary btn-lg" disabled={busy}>{busy ? 'Creating…' : 'Create account'}</button>
      </form>
    </AuthLayout>
  );
}
