import {
  Children, cloneElement, createContext, isValidElement, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef,
  useState, useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertCircle, CheckCircle2, ChevronLeft, ChevronRight, Info, Loader2, MoreHorizontal, OctagonAlert, TriangleAlert } from 'lucide-react';
import { toggleDetails } from '../lib/slide.js';
import { playTap } from '../lib/soundFx.js';

/** `mood` ('good', 'moderate' or 'critical') tints the card's top edge: only for the card that carries the answer. */
export function Card({ title, hint, icon: Icon, actions, children, className = '', flush = false, as: As = 'section', id, mood }) {
  return (
    <As id={id} data-mood={mood || undefined} className={`card ${flush ? 'flush' : ''} ${className}`}>
      {(title || actions) && (
        <div className={`card-head ${flush ? 'card-pad' : ''}`} style={flush ? { marginBottom: 0 } : undefined}>
          <div>
            {title && (
              <h2>
                {Icon && <Icon size={18} aria-hidden="true" />}
                {title}
              </h2>
            )}
            {hint && <p className="hint">{hint}</p>}
          </div>
          {actions && <div className="row">{actions}</div>}
        </div>
      )}
      {children}
    </As>
  );
}

export function Stat({ label, value, unit, title }) {
  return (
    <div className="stat" title={title}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">
        {value}
        {unit && value !== '—' ? <small>{unit}</small> : null}
      </div>
    </div>
  );
}

const NOTICE_ICONS = { info: Info, warn: TriangleAlert, error: AlertCircle, success: CheckCircle2 };

export function Notice({ kind = 'info', children, role }) {
  const Icon = NOTICE_ICONS[kind];
  return (
    <div className={`notice ${kind}`} role={role || (kind === 'error' ? 'alert' : undefined)}>
      <Icon size={18} aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}

export function Empty({ icon: Icon, title, children, action }) {
  return (
    <div className="empty">
      {Icon && <Icon size={36} aria-hidden="true" />}
      <div>
        <strong style={{ color: 'var(--text)' }}>{title}</strong>
        {children && <p className="small" style={{ marginTop: 4 }}>{children}</p>}
      </div>
      {action}
    </div>
  );
}

export function Skeleton({ height = 120, style }) {
  return <div className="skeleton" style={{ height, ...style }} aria-hidden="true" />;
}

export function Loading({ label = 'Loading' }) {
  return (
    <div className="grid" aria-busy="true" aria-live="polite">
      <span className="sr-only">{label}…</span>
      <Skeleton height={36} style={{ width: 240 }} />
      <Skeleton height={180} />
      <Skeleton height={240} />
    </div>
  );
}

export function LoadError({ error, onRetry }) {
  return (
    <Notice kind="error">
      <strong>Could not load this page.</strong> {error?.message}
      {onRetry && (
        <div style={{ marginTop: 8 }}>
          <button className="btn sm" onClick={onRetry} type="button">Try again</button>
        </div>
      )}
    </Notice>
  );
}

/** "‹ Ponds" in the nav bar's leading slot, where iOS keeps it. */
export function BackLink({ to, children }) {
  const [slot, setSlot] = useState(null);
  useLayoutEffect(() => { setSlot(document.getElementById('nav-leading')); }, []);
  const link = <Link to={to} state={{ back: true }} className="back-link"><ChevronLeft size={24} aria-hidden="true" /><span>{children}</span></Link>;
  return slot ? createPortal(link, slot) : null;
}

const PRESS = { scale: 0.97 };
const PRESS_SPRING = { type: 'spring', stiffness: 500, damping: 30 };

export function Button({ busy, children, icon: Icon, className = '', disabled, ...props }) {
  const off = Boolean(busy || disabled);
  // `disabled` and `aria-busy` come after the spread, so a caller's props can never re-enable a busy button.
  // The press spring (docs/DESIGN.md § 6) is framer-motion's; it stands still under reduced motion.
  return (
    <motion.button className={`btn ${className}`} whileTap={off ? undefined : PRESS} transition={PRESS_SPRING}
      {...props} disabled={off} aria-busy={busy || undefined}>
      {busy ? <Loader2 size={18} className="spin" aria-hidden="true" /> : Icon ? <Icon size={18} aria-hidden="true" /> : null}
      {children}
    </motion.button>
  );
}

export function Field({ label, htmlFor, help, error, children }) {
  const helpId = help && !error ? `${htmlFor}-help` : null;
  const errorId = error ? `${htmlFor}-error` : null;
  const describedBy = [helpId, errorId].filter(Boolean).join(' ') || undefined;
  // Bind the help / error text to the control the label points at. Always map, so the child keeps its identity
  // (and focus) when an error appears or clears.
  const content = Children.map(children, (child) => {
    if (!describedBy || !isValidElement(child) || child.props.id !== htmlFor) return child;
    const own = child.props['aria-describedby'];
    return cloneElement(child, { 'aria-describedby': own ? `${own} ${describedBy}` : describedBy });
  });
  return (
    <div className="field">
      <label htmlFor={htmlFor}>{label}</label>
      {content}
      {help && !error && <span className="help" id={`${htmlFor}-help`}>{help}</span>}
      {error && (
        <span className="error" id={`${htmlFor}-error`}>
          <AlertCircle size={14} aria-hidden="true" /> {error}
        </span>
      )}
    </div>
  );
}

const PILL_SPRING = { type: 'spring', stiffness: 420, damping: 32 };

export function Segmented({ name, value, onChange, options, label }) {
  const pill = useId();
  return (
    <div role="radiogroup" aria-label={label} className="segmented">
      {options.map((opt) => {
        const o = typeof opt === 'string' ? { value: opt, label: opt } : opt;
        return (
          <label key={o.value}>
            <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => { onChange(o.value); playTap(); }} />
            {value === o.value && (
              <motion.i className="segmented-pill" layoutId={pill} transition={PILL_SPRING} style={{ borderRadius: 11 }} aria-hidden="true" />
            )}
            {o.icon ? <o.icon size={16} aria-hidden="true" /> : null}
            <span>{o.label}</span>
          </label>
        );
      })}
    </div>
  );
}

/** A row with an iOS switch. Underneath it is a plain checkbox, so keyboards and screen readers work as usual. */
export function Toggle({ checked, onChange, children }) {
  return (
    <label className="toggle">
      <span className="toggle-text">{children}</span>
      <span className="switch">
        <input type="checkbox" checked={checked} 
          // The tick comes second, so switching sounds on is heard and switching them off is not.
          onChange={(e) => { onChange(e.target.checked); playTap(); }} />
        <i className="switch-track" aria-hidden="true">
          <motion.i className="switch-on" initial={false} animate={{ opacity: checked ? 1 : 0 }} transition={{ duration: 0.16 }} />
          <motion.i className="switch-knob" initial={false} animate={{ x: checked ? 20 : 0 }} transition={PRESS_SPRING} />
        </i>
      </span>
    </label>
  );
}

/** A tick that draws itself once: two strokes growing from their own start, so only `transform` moves. */
export function DrawnCheck({ size = 20, className = '' }) {
  return (
    <svg className={`drawn-check ${className}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2.75" strokeLinecap="round" aria-hidden="true">
      <path className="drawn-check-short" d="M5 12.5l4.75 4.75" vectorEffect="non-scaling-stroke" />
      <path className="drawn-check-long" d="M9.75 17.25L19.5 7.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

const ToastCtx = createContext(() => {});
const TOAST_SPRING = { type: 'spring', stiffness: 440, damping: 30 };
const TOAST_ICONS = { good: null, info: Info, warn: TriangleAlert, alert: OctagonAlert }; // good draws its own tick

/**
 * `const toast = useToast(); toast('Pond saved')`. One capsule at a time: the newest message replaces the last.
 * Options: `tone` ('good', 'info', 'warn', 'alert'), `icon`, `key` (the same key updates the capsule in place, for quick
 * repeated taps) and `quiet` (the page already announces this to screen readers).
 */

export function ToastProvider({ children }) {
  const [toast, setToast] = useState(null);
  const timer = useRef(null);
  const count = useRef(0);
  const push = useCallback((message, { tone = 'good', icon = null, key = null, quiet = false } = {}) => {
    count.current += 1;
    const id = count.current;
    setToast((shown) => ({ id: key && shown?.key === key ? shown.id : id, message, tone, icon, key, quiet }));
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), tone === 'alert' ? 4600 : 3200);
  }, []);
  const dismiss = () => { clearTimeout(timer.current); setToast(null); };
  useEffect(() => () => clearTimeout(timer.current), []);
  const Icon = toast ? toast.icon || TOAST_ICONS[toast.tone] : null;
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toast-host" role="status" aria-live="polite">
        <AnimatePresence>
          {toast && (
            <motion.div key={toast.id} className={`toast is-${toast.tone}`} onClick={dismiss} aria-hidden={toast.quiet || undefined}
              initial={{ opacity: 0, y: -20, scale: 0.92 }} animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -14, scale: 0.96, transition: { duration: 0.16, ease: 'easeIn' } }} transition={TOAST_SPRING}>
              {Icon ? <Icon size={20} aria-hidden="true" /> : <DrawnCheck size={20} />}
              <span>{toast.message}</span>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);

/* ---- Progressive disclosure, overflow menus and responsive lists ------------------ */

/** A styled <details>. `meta` is a short line shown in the summary (e.g. "not set" hints). */
export function Disclosure({ summary, meta, children, defaultOpen = false, className = '', card = true, id }) {
  // Only the first render sets `open`; afterwards the browser owns the toggle state.
  const [initialOpen] = useState(defaultOpen);
  return (
    <details id={id} className={`disclosure ${card ? 'card' : ''} ${className}`} open={initialOpen || undefined}>
      <summary onClick={toggleDetails}>
        <ChevronRight size={18} aria-hidden="true" />
        <span className="disclosure-title">{summary}</span>
        {meta ? <span className="disclosure-meta">{meta}</span> : null}
      </summary>
      <div className="disclosure-body">{children}</div>
    </details>
  );
}

/**
 * A "⋯" button that opens a small menu. Closes on Escape, an outside click, or after a choice, and
 * returns focus to its trigger. Items: { label, icon, onClick, to (render prop for links), danger, disabled }.
 */
export function ActionMenu({ label, items, placement = 'down', icon: TriggerIcon = MoreHorizontal, triggerClassName = 'btn ghost icon',
  triggerContent, header, className = '' }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const menuId = useId();

  const close = useCallback((restoreFocus = true) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (e) => {
      if (wrapRef.current?.contains(e.target)) return;
      close(false);
      // Outside click on something that takes no focus: hand focus back to the trigger instead of <body>.
      setTimeout(() => {
        const a = document.activeElement;
        if (!a || a === document.body) triggerRef.current?.focus({ preventScroll: true });
      }, 0);
    };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); close(true); } };
    // Tabbing out of the menu closes it (focus has already moved on, so don't pull it back).
    const onFocusOut = (e) => { if (e.relatedTarget && !wrapRef.current?.contains(e.relatedTarget)) close(false); };
    const wrap = wrapRef.current;
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    wrap?.addEventListener('focusout', onFocusOut);
    // Move focus into the menu so keyboard users land on the first choice.
    menuRef.current?.querySelector('[role="menuitem"]:not([disabled])')?.focus();
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
      wrap?.removeEventListener('focusout', onFocusOut);
    };
  }, [open, close]);

  const onMenuKey = (e) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const els = [...(menuRef.current?.querySelectorAll('[role="menuitem"]:not([disabled])') || [])];
    if (!els.length) return;
    const i = els.indexOf(document.activeElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? els.length - 1
      : e.key === 'ArrowDown' ? (i + 1) % els.length : (i - 1 + els.length) % els.length;
    els[next].focus();
  };

  return (
    <div className={`action-menu ${placement === 'up' ? 'up' : ''} ${className}`} ref={wrapRef}>
      <button ref={triggerRef} type="button" className={triggerClassName} aria-label={label} aria-haspopup="menu"
        aria-expanded={open} aria-controls={open ? menuId : undefined} onClick={() => setOpen((v) => !v)}>
        {triggerContent ?? <TriggerIcon size={20} aria-hidden="true" />}
      </button>
      {open && (
        <div className="action-menu-pop">
          {header ? <div className="action-menu-header">{header}</div> : null}
          <div role="menu" id={menuId} aria-label={label} ref={menuRef} onKeyDown={onMenuKey}>
            {items.filter(Boolean).map((item) => {
              const { label: itemLabel, icon: Icon, onClick, danger, disabled, render } = item;
              const cls = `action-menu-item ${danger ? 'danger' : ''}`;
              const body = <>{Icon ? <Icon size={18} aria-hidden="true" /> : null}<span>{itemLabel}</span></>;
              if (render) return <span key={itemLabel} role="none">{render({ className: cls, role: 'menuitem', onClick: () => close(false), children: body })}</span>;
              return (
                <button key={itemLabel} type="button" role="menuitem" className={cls} disabled={disabled}
                  onClick={() => { close(true); onClick?.(); }}>
                  {body}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

const NARROW_QUERY = '(max-width: 639.98px)';
const subscribeNarrow = (cb) => {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  const mq = window.matchMedia(NARROW_QUERY);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
};
const getNarrow = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(NARROW_QUERY).matches : false);

/** True below 640 px. */
export function useIsNarrow() {
  return useSyncExternalStore(subscribeNarrow, getNarrow, () => false);
}

/** A table at 640 px and up, a card list below it. Only one of the two is rendered. */
export function ResponsiveList({ items, getKey, renderTable, renderCard, label, empty = null }) {
  const narrow = useIsNarrow();
  if (!items.length) return empty;
  if (!narrow) return renderTable();
  return (
    <ul className="rlist" aria-label={label}>
      {items.map((item) => <li key={getKey(item)} className="rlist-item">{renderCard(item)}</li>)}
    </ul>
  );
}
