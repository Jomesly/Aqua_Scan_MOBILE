import { useEffect, useState } from 'react';
import { Link, Navigate, NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  BookOpen, Camera, CircleHelp, ClipboardCheck, Info, LayoutDashboard, LogOut, Moon,
  Settings, Sun, UserRound, Waves,
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import { ActionMenu, Loading } from './ui';
import { UpdateProvider } from './UpdatePrompt';

/** Brand mark: a Nile tilapia (spiny back fin, barred tail) inside a gold ring that fills toward harvest size. */
export function FishMark({ size = 34 }) {
  const cut = 'var(--mark-cut, #0b4f4a)';
  return (
    <svg className="fish-mark" width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" fill="none">
      <circle cx="24" cy="24" r="21" stroke="currentColor" strokeWidth="2.4" opacity=".2" />
      <circle cx="24" cy="24" r="21" stroke="#f2b84b" strokeWidth="2.4" strokeLinecap="round"
        pathLength="100" strokeDasharray="68 100" transform="rotate(118 24 24)" />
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

function useTheme() {
  const [theme, setTheme] = useState(() => document.documentElement.getAttribute('data-theme') || 'light');
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem('theme', theme); } catch { /* private mode */ }
  }, [theme]);
  return [theme, setTheme];
}

export function ThemeToggle() {
  const [theme, setTheme] = useTheme();
  const next = theme === 'dark' ? 'light' : 'dark';
  return (
    <button type="button" className="btn ghost icon" onClick={() => setTheme(next)} aria-label={`Switch to ${next} theme`}>
      {theme === 'dark' ? <Sun size={20} aria-hidden="true" /> : <Moon size={20} aria-hidden="true" />}
    </button>
  );
}

const NAV = [
  { to: '/', label: 'Home', icon: LayoutDashboard, end: true },
  { to: '/sample', label: 'Scan', icon: Camera },
  { to: '/ponds', label: 'Ponds', icon: Waves },
  { to: '/settings', label: 'Settings', icon: Settings },
];

const PAGE_TITLES = [
  ['/ponds/', 'Pond'], ['/ponds', 'Ponds'], ['/rounds/', 'Sampling round'], ['/sample', 'New sampling round'],
  ['/evaluation', 'Results & accuracy'], ['/settings', 'Settings'], ['/faqs', 'FAQs'], ['/about', 'About Us'],
  ['/profile', 'Profile'],
];
/** One account button: Profile, Theme and Log out, plus the demo-mode note. */
function AccountMenu({ user, demo, logout }) {
  const [theme, setTheme] = useTheme();
  const next = theme === 'dark' ? 'light' : 'dark';
  const header = (
    <>
      <div className="account-who"><strong>{user.full_name}</strong><small>{user.username}</small></div>
      {demo && (
        <p className="account-demo" role="note">
          <Info size={16} aria-hidden="true" />
          <span><strong>Demo mode.</strong> The seeded ponds and past rounds are example data, labeled “Demo data”.
            Photos you upload are processed for real.</span>
        </p>
      )}
    </>
  );
  return (
    <ActionMenu
      className="account-menu"
      label={`Account: ${user.full_name}${demo ? ' (demo mode)' : ''}`}
      triggerClassName="btn ghost icon account-btn"
      triggerContent={<><UserRound size={20} aria-hidden="true" />{demo && <span className="account-dot" aria-hidden="true" />}</>}
      header={header}
      items={[
        { label: 'Profile', icon: UserRound, render: (p) => <Link to="/profile" {...p} /> },
        { label: theme === 'dark' ? 'Light theme' : 'Dark theme', icon: theme === 'dark' ? Sun : Moon, onClick: () => setTheme(next) },
        { label: 'Log out', icon: LogOut, onClick: logout, danger: true },
      ]}
    />
  );
}

// Results & accuracy is reached from Settings, so Settings stays highlighted there.
const navClass = (to, path) => ({ isActive }) => (isActive || (to === '/settings' && path.startsWith('/evaluation')) ? 'active' : '');

const pageTitle = (path) => (path === '/' ? 'Home' : (PAGE_TITLES.find(([p]) => path.startsWith(p)) || ['', ''])[1]);

export default function Shell() {
  const { user, system, loading, logout } = useAuth();
  const location = useLocation();
  if (loading) return <div className="content"><Loading /></div>;
  if (!user) {
    if (location.pathname === '/') return <Navigate to="/welcome" replace />;
    return <Navigate to={`/login?next=${encodeURIComponent(location.pathname)}`} replace />;
  }

  return (
    <>
      <a href="#main" className="skip-link">Skip to content</a>
      <div className="shell">
        <aside className="sidebar" aria-label="Main navigation">
          <Link to="/" className="brand">
            <span className="brand-mark"><FishMark /></span>
            <span>Tilapiers<small>Fish health · weight · harvest</small></span>
          </Link>
          <nav className="sidenav">
            {NAV.map(({ to, label, icon: Icon, end }) => (
              <NavLink key={to} to={to} end={end} className={navClass(to, location.pathname)}>
                <Icon size={19} aria-hidden="true" />
                {label}
              </NavLink>
            ))}
            <span className="sidenav-label">Help</span>
            <NavLink to="/faqs"><CircleHelp size={19} aria-hidden="true" />FAQs</NavLink>
            <NavLink to="/about"><BookOpen size={19} aria-hidden="true" />About Us</NavLink>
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
            <Link to="/" className="brand brand-mobile" aria-label="Tilapiers home">
              <span className="brand-mark"><FishMark /></span>
            </Link>
            <span className="topbar-title">{pageTitle(location.pathname)}</span>
            {system?.demo && (
              <span className="demo-pill" role="note" tabIndex={0}>
                <Info size={14} aria-hidden="true" />
                Demo mode
                <span className="demo-pill-tip">The two seeded ponds and their past rounds are example data, labeled
                  “Demo data”. Photos you upload are processed for real.</span>
              </span>
            )}
            <span className="topbar-spacer" />
            <AccountMenu user={user} demo={Boolean(system?.demo)} logout={logout} />
          </header>
          <main id="main" className="content" tabIndex={-1}>
            <UpdateProvider>
              <Outlet />
            </UpdateProvider>
          </main>
        </div>

        <nav className="bottomnav" aria-label="Main navigation">
          {NAV.map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end} aria-label={label} className={navClass(to, location.pathname)}>
              <Icon size={22} aria-hidden="true" />
              <span aria-hidden="true">{label}</span>
            </NavLink>
          ))}
        </nav>
      </div>
    </>
  );
}
