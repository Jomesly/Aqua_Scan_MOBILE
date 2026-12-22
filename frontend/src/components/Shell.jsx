import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigationType } from 'react-router-dom';
import { motion, useReducedMotion } from 'framer-motion';
import {
  BookOpen, Camera, CircleHelp, ClipboardCheck, Home, LogOut, Moon, Settings, Sun, UserRound, Waves,
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import { playTap } from '../lib/soundFx';
import { ActionMenu, Loading, useToast } from './ui';
import { UpdateProvider } from './UpdatePrompt';
import { PageTransition, SPRING_PILL, SPRING_PRESS } from './Motion';

/** Brand mark: a Nile tilapia (spiny back fin, barred tail) inside a gold ring that fills toward harvest size. */
export function FishMark({ size = 34 }) {
  const cut = 'var(--mark-cut, #0b4f4a)';
  const reduce = useReducedMotion();
  return (
    <svg className="fish-mark" width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" fill="none">
      <circle cx="24" cy="24" r="21" stroke="currentColor" strokeWidth="2.4" opacity=".2" />
      {/* The harvest ring draws itself in once when the mark first appears. */}
      <motion.circle cx="24" cy="24" r="21" stroke="#f2b84b" strokeWidth="2.4" strokeLinecap="round"
        transform="rotate(118 24 24)"
        initial={reduce ? false : { pathLength: 0 }} animate={{ pathLength: 0.68 }}
        transition={{ duration: 1.1, ease: [0.16, 1, 0.3, 1], delay: 0.15 }} />
      <g transform="translate(23.6 24) scale(.9) translate(-24.6 -24.6)">
        <path fill="currentColor" d="M13.2 18.1l1.2-2.5 1.2 1.6 1.4-2.6 1.3 1.9 1.5-2.4 1.4 2.1 1.5-2 1.3 2.1c3.6-.7 7.2.9 9 4.1z" />
        <path fill="currentColor" d="M23 31.2l3.4 3.4c2.2-1 4-2.8 4.8-5.4z" />
        <path fill="currentColor" d="M7 24.6c.8-4.5 5.6-7.6 11.8-7.8 6.2-.2 11.4 2 14.4 5.2l.4 2.4-.4 2.4c-3 3.2-8 5-14 5-6.6 0-11.4-2.8-12.2-7.2z" />
        <path fill="currentColor" d="M32.8 21.6c2.4-1.6 5.8-2.4 8-2 1 1.6 1.4 3.2 1.4 4.8s-.4 3.2-1.4 4.8c-2.2.4-5.6-.4-8-2z" />
        <path d="M36 21v6.8M38.6 20.2v8.4" stroke={cut} strokeWidth="1.1" strokeLinecap="round" opacity=".5" />
        <path d="M14.6 19.4c-1.4 3-1.4 7.2 0 10.2" stroke={cut} strokeWidth="1.3" strokeLinecap="round" opacity=".5" />
        <circle cx="10.6" cy="23.3" r="1.7" fill="#f2b84b" />
        <circle cx="10.3" cy="23.1" r=".7" fill={cut} />
      </g>
    </svg>
  );
}

/* One theme store shared by every toggle (top bar, landing, login), so they never disagree. */
const themeListeners = new Set();
const readTheme = () => document.documentElement.getAttribute('data-theme') || 'light';
function writeTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  try { localStorage.setItem('theme', theme); } catch { /* private mode */ }
  themeListeners.forEach((fn) => fn());
}
const subscribeTheme = (fn) => { themeListeners.add(fn); return () => { themeListeners.delete(fn); }; };

/** `onSwitch(next)` runs after a switch. The signed-in app uses it to confirm; Landing and Login do not. */
export function ThemeToggle({ onSwitch }) {
  const theme = useSyncExternalStore(subscribeTheme, readTheme, () => 'light');
  const next = theme === 'dark' ? 'light' : 'dark';
  return (
    <button type="button" className="btn ghost icon" onClick={() => { writeTheme(next); onSwitch?.(next); }} aria-label={`Switch to ${next} theme`}>
      {theme === 'dark' ? <Sun size={20} aria-hidden="true" /> : <Moon size={20} aria-hidden="true" />}
    </button>
  );
}

/** The theme button with its confirmation, for use inside the signed-in app. */
export function AppThemeToggle() {
  const toast = useToast();
  return (
    <ThemeToggle onSwitch={(next) => {
      playTap();
      toast(next === 'dark' ? 'Dark screen on' : 'Light screen on', { key: 'setting', icon: next === 'dark' ? Moon : Sun });
    }} />
  );
}

const NAV = [
  { to: '/', label: 'Home', icon: Home, end: true },
  { to: '/sample', label: 'Scan', icon: Camera },
  { to: '/ponds', label: 'Ponds', icon: Waves },
  { to: '/settings', label: 'Settings', icon: Settings },
];

const PAGE_TITLES = [
  ['/ponds/', 'Pond'], ['/ponds', 'Ponds'], ['/rounds/', 'Scan'], ['/sample', 'Start a scan'],
  ['/evaluation', 'Results & accuracy'], ['/settings', 'Settings'], ['/faqs', 'FAQs'], ['/about', 'About Us'],
  ['/profile', 'Profile'],
];

/** One account button: Profile and Log out, plus a plain-language demo note. */
function AccountMenu({ user, demo, logout }) {
  const header = (
    <>
      <div className="account-who"><strong>{user.full_name}</strong><small>{user.username}</small></div>
      {demo && (
        <p className="account-demo" role="note">
          <ClipboardCheck size={16} aria-hidden="true" />
          <span><strong>Example data is loaded.</strong> The two example ponds and their past checks are labeled
            “Demo data”. Photos you take are checked for real.</span>
        </p>
      )}
    </>
  );
  return (
    <ActionMenu
      className="account-menu"
      label={`Account: ${user.full_name}${demo ? ' (demo mode)' : ''}`}
      triggerClassName="btn ghost icon account-btn"
      triggerContent={<UserRound size={20} aria-hidden="true" />}
      header={header}
      items={[
        { label: 'Profile', icon: UserRound, render: (p) => <Link to="/profile" {...p} /> },
        { label: 'Log out', icon: LogOut, onClick: logout, danger: true },
      ]}
    />
  );
}

// Results & accuracy is reached from Settings, so Settings stays highlighted there.
const isActiveFor = (to, path, isActive) => isActive || (to === '/settings' && path.startsWith('/evaluation'));

const pageTitle = (path) => (path === '/' ? 'Home' : (PAGE_TITLES.find(([p]) => path.startsWith(p)) || ['', ''])[1]);

const isTabRoot = ({ pathname, search }) => NAV.some(({ to }) => to === pathname) && !new URLSearchParams(search).has('tab');

/** Tabs cross-fade. A page inside a tab slides in from the right, and going back slides from the left. */
function transitionKind(location, navigationType) {
  if (location.state?.back || (navigationType === 'POP' && location.key !== 'default')) return 'pop';
  return isTabRoot(location) ? 'fade' : 'push';
}

/** A small spring when a tab becomes the current one. */
function TabIcon({ Icon, active }) {
  return (
    <motion.span key={String(active)} className="tab-icon" initial={active ? { scale: 0.78 } : false} animate={{ scale: 1 }}
      transition={{ ...SPRING_PRESS, damping: 14 }}>
      <Icon size={26} aria-hidden="true" />
    </motion.span>
  );
}

/** The four main destinations: a plain tab bar on phones, a sidebar with a gliding pill on desktop. */
function NavItems({ variant, path }) {
  const bottom = variant === 'bottom';
  return NAV.map(({ to, label, icon: Icon, end }) => (
    <NavLink
      key={to}
      to={to}
      end={end}
      aria-label={bottom ? label : undefined}
      onClick={bottom ? () => playTap() : undefined}
      className={({ isActive }) => (isActiveFor(to, path, isActive) ? 'active' : '')}
    >
      {({ isActive }) => (
        <>
          {!bottom && isActiveFor(to, path, isActive) && (
            <motion.span className="nav-pill" layoutId="sidenav-pill" transition={SPRING_PILL} aria-hidden="true" />
          )}
          {bottom ? <TabIcon Icon={Icon} active={isActiveFor(to, path, isActive)} /> : <Icon size={19} aria-hidden="true" />}
          <span className="nav-label" aria-hidden={bottom ? 'true' : undefined}>{label}</span>
        </>
      )}
    </NavLink>
  ));
}

/**
 * The page's own large title, repeated small in the nav bar once it has scrolled underneath (as iOS does).
 * Hidden from screen readers: the <h1> already says it.
 */
function NavTitle({ path }) {
  const [title, setTitle] = useState({ text: '', shown: false });
  useEffect(() => {
    const main = document.getElementById('main');
    if (!main) return undefined;
    let seen;
    let io;
    const watch = () => {
      const h1 = main.querySelector('h1');
      if (h1 === seen) return;
      seen = h1;
      io?.disconnect();
      setTitle({ text: h1?.textContent || '', shown: false });
      if (!h1) return;
      io = new IntersectionObserver(([entry]) => setTitle({
        text: h1.textContent, shown: !entry.isIntersecting && entry.boundingClientRect.top < window.innerHeight / 2,
      }), { rootMargin: '-60px 0px 0px 0px' });
      io.observe(h1);
    };
    const changes = new MutationObserver(watch);
    changes.observe(main, { childList: true, subtree: true });
    watch();
    return () => { changes.disconnect(); io?.disconnect(); };
  }, [path]);
  return <span className={`topbar-title ${title.shown ? 'is-shown' : ''}`} aria-hidden="true">{title.text || pageTitle(path)}</span>;
}

/** The signed-in app wears src/app-ios.css. On <body>, so sheets and toasts (portals) get it too. */
function AppSkin() {
  useLayoutEffect(() => {
    document.body.classList.add('app-ios');
    return () => document.body.classList.remove('app-ios');
  }, []);
  return null;
}

export default function Shell() {
  const { user, system, loading, logout } = useAuth();
  const location = useLocation();
  const navigationType = useNavigationType();
  if (loading) return <div className="content"><AppSkin /><Loading /></div>;
  if (!user) {
    if (location.pathname === '/') return <Navigate to="/welcome" replace />;
    return <Navigate to={`/login?next=${encodeURIComponent(location.pathname)}`} replace />;
  }
  const path = location.pathname;
  const demo = Boolean(system?.demo);
  const tab = new URLSearchParams(location.search).get('tab') || '';

  return (
    <>
      <AppSkin />
      <a href="#main" className="skip-link">Skip to content</a>
      <div className="shell">
        <aside className="sidebar" aria-label="Main navigation">
          <Link to="/" className="brand">
            <span className="brand-mark"><FishMark /></span>
            <span>Tilapiers<small>Fish health · weight · harvest</small></span>
          </Link>
          <nav className="sidenav">
            <NavItems variant="side" path={path} />
            <span className="sidenav-label">Help</span>
            <NavLink to="/faqs"><CircleHelp size={19} aria-hidden="true" /><span className="nav-label">FAQs</span></NavLink>
            <NavLink to="/about"><BookOpen size={19} aria-hidden="true" /><span className="nav-label">About Us</span></NavLink>
          </nav>
          <div className="sidebar-foot">
            <Link to="/profile" className="user-chip">
              <UserRound size={18} aria-hidden="true" />
              <span>{user.full_name}<small>{user.username}</small></span>
            </Link>
            <span className="subtle">
              <ClipboardCheck size={14} aria-hidden="true" style={{ verticalAlign: '-2px' }} /> Screening and
              decision support only: not a diagnosis, and not a harvest decision.
            </span>
          </div>
        </aside>

        <div className="main">
          <header className="topbar">
            {/* BackLink (ui.jsx) renders here. */}
            <div className="topbar-leading" id="nav-leading">
              {demo && <span className="demo-badge">Demo<span className="sr-only"> data is loaded</span></span>}
            </div>
            <NavTitle path={path} />
            <div className="topbar-trailing">
              <AppThemeToggle />
              <AccountMenu user={user} demo={demo} logout={logout} />
            </div>
          </header>
          <main id="main" className="content" tabIndex={-1}>
            <UpdateProvider>
              <PageTransition routeKey={`${path}?${tab}`} kind={transitionKind(location, navigationType)}>
                <Outlet />
              </PageTransition>
            </UpdateProvider>
          </main>
        </div>

        <nav className="bottomnav" aria-label="Main navigation">
          <NavItems variant="bottom" path={path} />
        </nav>
      </div>
    </>
  );
}
