/* Motion layer for Aqua Scan. The grammar (durations, springs, what may move) lives in docs/DESIGN.md § 6.
   Everything here animates transform and opacity only, and renders its final state at once when the user
   asks the system to reduce motion. */
import {
  createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, MotionConfig, animate, motion, useReducedMotion } from 'framer-motion';
import { Link } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useIsNarrow } from './ui';

export const EASE_OUT = [0.16, 1, 0.3, 1];
export const SPRING_PRESS = { type: 'spring', stiffness: 500, damping: 30 };
export const SPRING_SHEET = { type: 'spring', stiffness: 380, damping: 36 };
export const SPRING_PILL = { type: 'spring', stiffness: 420, damping: 32 };
export const SPRING_PUSH = { type: 'spring', stiffness: 380, damping: 34 };
export const SPRING_POP = { type: 'spring', stiffness: 520, damping: 22 };
export const TAP = { scale: 0.97 };

/** App-wide: framer-motion follows the system "reduce motion" setting. */
export function MotionProvider({ children }) {
  return <MotionConfig reducedMotion="user">{children}</MotionConfig>;
}

const ENTER = { fade: { opacity: 0 }, push: { opacity: 0, x: 16 }, pop: { opacity: 0, x: -16 } };

/** Page entrance. `kind`: 'fade' between tabs, 'push' when going deeper, 'pop' when going back. */
export function PageTransition({ routeKey, kind = 'fade', children }) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      key={routeKey}
      className="page-transition"
      initial={reduce ? false : ENTER[kind]}
      animate={{ opacity: 1, x: 0 }}
      transition={kind === 'fade' ? { duration: 0.14, ease: 'easeOut' } : SPRING_PUSH}
    >
      {children}
    </motion.div>
  );
}

/**
 * A soft glow behind the top of a page, in the colour of its status ('good', 'moderate', 'critical'). It fades in once and
 * only repeats what the status already says in words. Place it first inside the page.
 */
export function AmbientWash({ mood }) {
  const reduce = useReducedMotion();
  if (!mood) return null;
  return (
    <motion.span key={mood} className="ambient-wash" data-mood={mood} aria-hidden="true"
      initial={reduce ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.6, ease: 'easeOut' }} />
  );
}

/** A new result springs into place. `when` is read on first show only, so results that were already there stay still. */
export function ResultPop({ when, children, ...rest }) {
  const reduce = useReducedMotion();
  return (
    <motion.div initial={when && !reduce ? { opacity: 0, y: 14, scale: 0.97 } : false} animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={SPRING_PUSH} {...rest}>
      {children}
    </motion.div>
  );
}

/** A number that gives a small spring whenever it changes, for a value the finger is changing. */
export function PopNumber({ value, className = 'pop-num' }) {
  const ref = useRef(null);
  const last = useRef(value);
  const reduce = useReducedMotion();
  useEffect(() => {
    if (last.current === value) return undefined;
    last.current = value;
    if (reduce) return undefined;
    const controls = animate(ref.current, { scale: [1.2, 1] }, SPRING_POP);
    return () => controls.stop();
  }, [value, reduce]);
  return <span ref={ref} className={className}>{value}</span>;
}

const STAGGER = { hidden: {}, show: { transition: { staggerChildren: 0.045 } } };
const STAGGER_ITEM = {
  hidden: { opacity: 0, y: 12 },
  show: { opacity: 1, y: 0, transition: { duration: 0.36, ease: EASE_OUT } },
};

/** A list whose children (StaggerItem) settle in one after another, 45ms apart. */
export function StaggerList({ as = 'div', children, ...rest }) {
  const reduce = useReducedMotion();
  const Tag = motion[as];
  return (
    <Tag variants={STAGGER} initial={reduce ? false : 'hidden'} animate="show" {...rest}>
      {children}
    </Tag>
  );
}

export function StaggerItem({ as = 'div', children, ...rest }) {
  const Tag = motion[as];
  return <Tag variants={STAGGER_ITEM} {...rest}>{children}</Tag>;
}

/** Scroll reveal (once). Keeps the element's own tag and class, so frozen layouts keep their DOM. */
export function Reveal({ as = 'div', delay = 0, y = 18, children, ...rest }) {
  const reduce = useReducedMotion();
  const Tag = motion[as];
  return (
    <Tag
      initial={reduce ? false : { opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.15 }}
      transition={{ duration: 0.5, ease: EASE_OUT, delay }}
      {...rest}
    >
      {children}
    </Tag>
  );
}

/** Tactile spring on press for any element: <PressScale as="li" …>. */
export function PressScale({ as = 'div', children, ...rest }) {
  const Tag = motion[as];
  return <Tag whileTap={TAP} transition={SPRING_PRESS} {...rest}>{children}</Tag>;
}

/** A router <Link> with the press spring. */
export const MotionLink = motion.create(Link);

const defaultFormat = (n) => String(Math.round(n));

/**
 * Counts up to `value` (from 0 on first show, then quickly from the previous value). The text is written straight
 * to the node so a count-up never re-renders React; screen readers get the final value from the parent.
 */
export function AnimatedNumber({ value, format = defaultFormat, duration = 0.9, className = 'anim-num' }) {
  const ref = useRef(null);
  const reduce = useReducedMotion();
  const target = Number(value) || 0;
  const from = useRef(reduce ? target : 0);
  const shown = useRef(false);

  useLayoutEffect(() => {
    if (ref.current && !ref.current.textContent) ref.current.textContent = format(from.current);
  });

  useEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    if (reduce || from.current === target) {
      node.textContent = format(target);
      from.current = target;
      shown.current = true;
      return undefined;
    }
    const controls = animate(from.current, target, {
      duration: shown.current ? Math.min(duration, 0.25) : duration, ease: EASE_OUT, onUpdate: (v) => { node.textContent = format(v); },
    });
    from.current = target;
    shown.current = true;
    return () => controls.stop();
    // `format` is a pure formatter; re-running on its identity would restart the count.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, reduce, duration]);

  return <span ref={ref} className={className} />;
}

/** An object URL for a picked File/Blob, revoked when it changes or unmounts. */
export function useObjectUrl(blob) {
  const url = useMemo(() => (typeof Blob !== 'undefined' && blob instanceof Blob ? URL.createObjectURL(blob) : null), [blob]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  return url;
}

/**
 * The photo being analysed with an aqua scan beam sweeping over it and a sonar ring in the middle.
 * Shown only while the AI runs; with reduced motion the beam and ring stand still.
 */
export function ScanningOverlay({ src, label = 'Checking your photo…' }) {
  const reduce = useReducedMotion();
  return (
    <div className="scan-overlay" role="status" aria-live="polite">
      {src ? <img className="scan-overlay-img" src={src} alt="" /> : <span className="scan-overlay-ph" aria-hidden="true" />}
      <span className="scan-overlay-tint" aria-hidden="true" />
      <motion.span
        className="scan-beam-track"
        aria-hidden="true"
        initial={{ y: '0%' }}
        animate={reduce ? { y: '48%' } : { y: ['0%', '96%'] }}
        transition={reduce ? { duration: 0 } : { duration: 1.6, ease: 'easeInOut', repeat: Infinity, repeatType: 'mirror' }}
      >
        <span className="scan-beam" />
      </motion.span>
      <span className="scan-sonar" aria-hidden="true">
        {!reduce && [0, 0.8].map((delay) => (
          <motion.span
            key={delay}
            className="scan-sonar-ring"
            initial={{ scale: 0.5, opacity: 0.55 }}
            animate={{ scale: 1.9, opacity: 0 }}
            transition={{ duration: 1.6, ease: 'easeOut', repeat: Infinity, delay }}
          />
        ))}
        <span className="scan-sonar-core" />
      </span>
      <span className="scan-overlay-label"><Loader2 size={16} className="spin" aria-hidden="true" />{label}</span>
    </div>
  );
}

/* ----------------------------------------------------------------------------- ConfirmSheet */

const ConfirmCtx = createContext(null);

/**
 * `const confirm = useConfirm(); if (!(await confirm({ title, message, confirmLabel, tone }))) return;`
 * tone: 'primary' (default) or 'danger'. Resolves true on confirm, false on cancel / Escape / backdrop.
 */
export function useConfirm() {
  const ctx = useContext(ConfirmCtx);
  // Outside the provider (unit tests, isolated renders) fall back to the browser prompt.
  return ctx || ((opts) => Promise.resolve(window.confirm(opts?.message || opts?.title || 'Are you sure?')));
}

export function ConfirmProvider({ children }) {
  const [request, setRequest] = useState(null);
  const current = useRef(null);
  const confirm = useCallback((opts) => new Promise((resolve) => {
    current.current?.resolve(false); // a second prompt replaces (and cancels) an open one
    const next = { ...opts, resolve, returnFocus: document.activeElement };
    current.current = next;
    setRequest(next);
  }), []);
  const close = useCallback((answer) => {
    const r = current.current;
    if (!r) return;
    current.current = null;
    setRequest(null);
    r.resolve(answer);
    // Hand focus back to whatever opened the sheet, once it has closed.
    const el = r.returnFocus;
    setTimeout(() => { if (el && document.contains(el)) el.focus?.({ preventScroll: true }); }, 0);
  }, []);
  return (
    <ConfirmCtx.Provider value={confirm}>
      {children}
      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>{request && <ConfirmSheet key="confirm" request={request} onClose={close} />}</AnimatePresence>,
        document.body,
      )}
    </ConfirmCtx.Provider>
  );
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

/** What every full-screen layer needs: first focus, Tab kept inside, Escape to close, and a still page behind it. */
export function useModal(rootRef, onClose, firstRef) {
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    firstRef.current?.focus({ preventScroll: true });
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    // On document: tapping text or a photo in the layer leaves focus on <body>.
    const onKeyDown = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close.current(false); return; }
      if (e.key !== 'Tab') return;
      const els = [...(rootRef.current?.querySelectorAll(FOCUSABLE) || [])];
      if (!els.length) return;
      const at = els.indexOf(document.activeElement);
      if (e.shiftKey ? at <= 0 : at === -1 || at === els.length - 1) {
        e.preventDefault();
        els[e.shiftKey ? els.length - 1 : 0].focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [rootRef, firstRef]);
}

function ConfirmSheet({ request, onClose }) {
  const {
    title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', tone = 'primary',
  } = request;
  const narrow = useIsNarrow();
  const panelRef = useRef(null);
  const cancelRef = useRef(null);
  const confirmRef = useRef(null);
  const titleId = useId();
  const bodyId = useId();

  // Destructive choices start on Cancel; everything else on the confirm button.
  useModal(panelRef, onClose, tone === 'danger' ? cancelRef : confirmRef);

  return (
    <div className="sheet-root">
      <motion.div
        className="sheet-backdrop"
        aria-hidden="true"
        onClick={() => onClose(false)}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0, transition: { duration: 0.16 } }}
      />
      <motion.div
        ref={panelRef}
        className={`sheet-panel ${tone === 'danger' ? 'is-danger' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={message ? bodyId : undefined}
        initial={narrow ? { y: '100%' } : { opacity: 0, y: 24, scale: 0.98 }}
        animate={narrow ? { y: 0 } : { opacity: 1, y: 0, scale: 1 }}
        exit={narrow ? { y: '100%', transition: { duration: 0.18, ease: 'easeIn' } } : { opacity: 0, y: 12, transition: { duration: 0.16 } }}
        transition={SPRING_SHEET}
        drag={narrow ? 'y' : false}
        dragConstraints={{ top: 0, bottom: 0 }}
        dragElastic={{ top: 0, bottom: 0.7 }}
        onDragEnd={(_, { offset, velocity }) => { if (offset.y > 90 || velocity.y > 500) onClose(false); }}
      >
        {narrow && <span className="sheet-grabber" aria-hidden="true" />}
        <h2 id={titleId} className="sheet-title">{title}</h2>
        {message && <p id={bodyId} className="sheet-message">{message}</p>}
        <div className="sheet-actions">
          <motion.button
            ref={confirmRef}
            type="button"
            className={`btn ${tone === 'danger' ? 'danger-solid' : 'primary'} sheet-confirm`}
            whileTap={TAP}
            transition={SPRING_PRESS}
            onClick={() => onClose(true)}
          >
            {confirmLabel}
          </motion.button>
          <motion.button
            ref={cancelRef}
            type="button"
            className="btn sheet-cancel"
            whileTap={TAP}
            transition={SPRING_PRESS}
            onClick={() => onClose(false)}
          >
            {cancelLabel}
          </motion.button>
        </div>
      </motion.div>
    </div>
  );
}
