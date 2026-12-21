import { useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ChevronDown, ChevronUp, Cpu, LogIn, RotateCcw, Scale, Server, ShieldCheck, Sprout } from 'lucide-react';
import { motion, useReducedMotion } from 'framer-motion';
import { FishMark, ThemeToggle } from '../components/Shell';
import { Button, Field, Notice } from '../components/ui';
import { EASE_OUT, SPRING_PRESS, TAP } from '../components/Motion';
import { probeServerConnection } from '../lib/api';
import { useAuth } from '../lib/auth';
import { isNativePlatform } from '../lib/mobile';
import {
  clearStoredServerUrl,
  getApiBaseUrl,
  getEnvApiBaseUrl,
  getStoredServerUrl,
  normalizeServerUrl,
  setStoredServerUrl,
} from '../lib/serverConfig';

export default function Login() {
  const { user, system, login, refresh } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const native = isNativePlatform();
  const reduce = useReducedMotion();
  const [form, setForm] = useState({ username: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const [activeServer, setActiveServer] = useState(() => getApiBaseUrl());
  const [hasOverride, setHasOverride] = useState(() => Boolean(getStoredServerUrl()));
  const [serverOpen, setServerOpen] = useState(false);
  const [serverInput, setServerInput] = useState(() => getApiBaseUrl());
  const [serverBusy, setServerBusy] = useState(false);
  const [serverStatus, setServerStatus] = useState(null);

  const offlineActive = native && !activeServer;
  const next = params.get('next') || '/';

  if (user) return <Navigate to={next.startsWith('/login') ? '/' : next} replace />;

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(form.username, form.password);
      navigate(next.startsWith('/login') ? '/' : next, { replace: true });
    } catch (err) {
      setError(err.message);
      if (err?.status === 0 && !offlineActive) setServerOpen(true);
    } finally {
      setBusy(false);
    }
  };

  const applyServerUrl = async (e) => {
    e.preventDefault();
    setServerStatus(null);
    const checked = normalizeServerUrl(serverInput);
    if (!checked.ok) {
      setServerStatus({ kind: 'error', text: checked.error });
      return;
    }
    const saved = setStoredServerUrl(checked.value);
    if (!saved.ok) {
      setServerStatus({ kind: 'error', text: saved.error });
      return;
    }
    const effective = getApiBaseUrl();
    setActiveServer(effective);
    setHasOverride(Boolean(getStoredServerUrl()));
    setServerInput(effective);
    setError(null);
    setServerBusy(true);
    try {
      await probeServerConnection(effective);
      await refresh();
      setServerStatus({
        kind: 'info',
        text: effective
          ? `Connected to ${effective}`
          : native
            ? 'Using Offline Mode (On-Device AI).'
            : 'Connected to default same-origin server.',
      });
    } catch (err) {
      setServerStatus({ kind: 'error', text: err.message });
    } finally {
      setServerBusy(false);
    }
  };

  const resetServerUrl = async () => {
    const cleared = clearStoredServerUrl();
    if (!cleared.ok) {
      setServerStatus({ kind: 'error', text: cleared.error });
      return;
    }
    const envDefault = getEnvApiBaseUrl();
    setActiveServer(envDefault);
    setHasOverride(false);
    setServerInput(envDefault);
    setError(null);
    setServerStatus({
      kind: 'info',
      text: envDefault
        ? `Reset to build default (${envDefault}).`
        : native
          ? 'Switched to Offline Mode (On-Device AI).'
          : 'Reset to same-origin default.',
    });
    await refresh();
  };

  const modeLabel = activeServer
    ? activeServer
    : native
      ? 'Offline Mode (On-Device AI)'
      : 'Same origin';

  return (
    <div className="login-wrap">
      <motion.aside className="login-panel" aria-label="About Tilapiers"
        initial={reduce ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.6, ease: EASE_OUT }}>
        <div className="login-panel-brand">
          <span className="brand-mark lg"><FishMark size={46} /></span>
          <span>Tilapiers</span>
        </div>
        <div className="login-panel-copy">
          <h2>Fish health, weight and harvest readiness for outdoor Nile tilapia ponds.</h2>
          <ul>
            <li><ShieldCheck size={18} aria-hidden="true" />Flags visible skin defects on each sampled fish: skin erosion and red sores</li>
            <li><Scale size={18} aria-hidden="true" />Tracks weight and condition from your scale and ruler</li>
            <li><Sprout size={18} aria-hidden="true" />Tracks growth toward harvest size, round by round</li>
          </ul>
        </div>
        <p className="login-panel-foot">College of Computer Studies · Technological Institute of the Philippines, in cooperation with BFAR</p>
      </motion.aside>
      <main className="login-main">
        <Link to="/welcome" className="back-link login-back"><ArrowLeft size={16} aria-hidden="true" />Product overview</Link>
        <div className="login-theme"><ThemeToggle /></div>
        <motion.div className="login-card"
          initial={reduce ? false : { opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, ease: EASE_OUT, delay: 0.08 }}>
          <div className="login-brand">
            <span className="brand-mark lg"><FishMark size={46} /></span>
            <span>Tilapiers</span>
          </div>
          <div>
            <h1>Log in</h1>
            <p className="muted login-lede">
              {offlineActive
                ? 'Running 100% offline with on-device AI. Sign in with your operator account.'
                : 'Sign in with your operator account.'}
            </p>
          </div>
          <form onSubmit={submit} className="stack" noValidate>
            <Field label="Username" htmlFor="username">
              <input id="username" className="input" autoComplete="username" autoCapitalize="none" required
                value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
            </Field>
            <Field label="Password" htmlFor="password">
              <input id="password" className="input" type="password" autoComplete="current-password" required
                value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            </Field>
            {error && <Notice kind="error">{error}</Notice>}
            <Button type="submit" className="primary block" busy={busy} icon={LogIn}>Log in</Button>
          </form>

          <div className="server-box">
            <button
              type="button"
              className="server-toggle"
              aria-expanded={serverOpen}
              aria-controls="server-url-panel"
              onClick={() => setServerOpen((v) => !v)}
            >
              <span className="server-toggle-label">
                {offlineActive ? <Cpu size={15} aria-hidden="true" /> : <Server size={15} aria-hidden="true" />}
                <span>{offlineActive ? 'Mode' : 'Server URL'}</span>
                <code className="server-pill">{modeLabel}</code>
              </span>
              {serverOpen ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
            </button>
            {serverOpen && (
              <form id="server-url-panel" className="server-panel" onSubmit={applyServerUrl} noValidate>
                <Field
                  label="Backend server address (optional)"
                  htmlFor="server-url"
                  help={native
                    ? 'Leave blank for Offline Mode (On-Device AI), or enter a LAN server such as http://192.168.1.50:8000.'
                    : 'Example: http://192.168.1.50:8000 for local Wi-Fi demos. Leave blank for same-origin web.'}
                >
                  <input
                    id="server-url"
                    type="url"
                    inputMode="url"
                    className="input mono"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="http://192.168.1.50:8000"
                    value={serverInput}
                    onChange={(e) => setServerInput(e.target.value)}
                  />
                </Field>
                {serverStatus && <Notice kind={serverStatus.kind}>{serverStatus.text}</Notice>}
                <div className="row wrap gap-s">
                  <Button type="submit" className="sm" busy={serverBusy}>Save &amp; check</Button>
                  {hasOverride && (
                    <Button type="button" className="sm ghost" icon={RotateCcw} onClick={resetServerUrl}>
                      {native ? 'Use Offline Mode' : 'Reset'}
                    </Button>
                  )}
                </div>
              </form>
            )}
          </div>

          {system?.demo_accounts?.length > 0 && (
            <div className="demo-accounts">
              <p className="subtle">Demo mode. Tap below to fill in the demo operator account:</p>
              <motion.button
                type="button"
                className="btn block"
                whileTap={TAP}
                transition={SPRING_PRESS}
                onClick={() => setForm({ username: system.demo_accounts[0].username, password: system.demo_accounts[0].password })}
              >
                Use demo account
              </motion.button>
            </div>
          )}
        </motion.div>
        <p className="subtle login-foot">College of Computer Studies · Technological Institute of the Philippines, in cooperation with BFAR</p>
      </main>
    </div>
  );
}
