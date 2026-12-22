import {
  CheckCircle2, CircleDashed, Clock, Database, Eye, FlaskConical, HelpCircle, ShieldAlert, ShieldCheck,
  OctagonAlert, TrendingUp, Droplet, Eraser, Fish, Hash,
} from 'lucide-react';
import { NEEDS_ACTION, normalizeHealth } from '../lib/labels';
import { BATCH_CLASS, formatSegConf } from '../lib/batchPostProcess';

const HEALTH = {
  // Stored labels stay as they are; every screen says Healthy / Watch / Needs care.
  Normal: { tone: 'good', Icon: ShieldCheck, label: 'Healthy' },
  Watch: { tone: 'moderate', Icon: Eye },
  [NEEDS_ACTION]: { tone: 'critical', Icon: OctagonAlert, label: 'Needs care' },
  'Not screened': { tone: 'unknown', Icon: CircleDashed },
  'Insufficient data': { tone: 'unknown', Icon: HelpCircle, label: 'No data' },
  // Batch photo rounds count tilapia only: neutral, never an alert.
  'Count only': { tone: 'aqua', Icon: Hash },
  Counted: { tone: 'aqua', Icon: Fish },
};

const READINESS = {
  Ready: { tone: 'good', Icon: CheckCircle2 },
  'Size reached - health review needed': { tone: 'moderate', Icon: ShieldAlert, label: 'Size reached · health review' },
  Approaching: { tone: 'accent', Icon: TrendingUp },
  'Not Ready': { tone: 'unknown', Icon: Clock, label: 'Not ready' },
  'Insufficient data': { tone: 'unknown', Icon: HelpCircle, label: 'No data' },
};

const CLASSES = {
  Healthy: { tone: 'good', Icon: ShieldCheck },
  'Skin erosion': { tone: 'critical', Icon: Eraser },
  'Red sores': { tone: 'critical', Icon: Droplet },
};

function Badge({ map, value, size, prefix, suffix }) {
  const spec = map[value] || { tone: 'unknown', Icon: HelpCircle };
  const { Icon } = spec;
  const text = spec.label || value || '—';
  return (
    <span className={`badge tone-${spec.tone} ${size === 'lg' ? 'lg' : ''}`}>
      <Icon size={size === 'lg' ? 18 : 15} aria-hidden="true" />
      {prefix ? <span className="sr-only">{prefix}: </span> : null}
      {text}
      {suffix ? <span className="badge-suffix">{suffix}</span> : null}
    </span>
  );
}

export const HealthBadge = ({ value, ...p }) => <Badge map={HEALTH} prefix="Health" value={normalizeHealth(value)} {...p} />;
export const ReadinessBadge = (p) => <Badge map={READINESS} prefix="Harvest readiness" {...p} />;

export function ClassBadge({ cls, conf, size }) {
  if (!cls) return <Badge map={HEALTH} value="Not screened" size={size} prefix="Screening" />;
  return <Badge map={CLASSES} value={cls} size={size} prefix="Screening"
    suffix={conf != null ? `${Math.round(conf * 100)}%` : null} />;
}

const IDENTIFIED = { [BATCH_CLASS]: { tone: 'aqua', Icon: Fish } };

/** Batch photo identification: "Tilapia 87%" (segmenter confidence). Never a screening result. */
export function TilapiaBadge({ conf, size }) {
  return <Badge map={IDENTIFIED} value={BATCH_CLASS} size={size} prefix="Identified" suffix={formatSegConf(conf)} />;
}

export function DemoTag() {
  return <span className="tag demo"><Database size={12} aria-hidden="true" />Demo data</span>;
}

export function ProvisionalTag({ children = 'Provisional' }) {
  return <span className="tag warn"><FlaskConical size={12} aria-hidden="true" />{children}</span>;
}

/* Farmer-facing status words for the Home and Pond screens (the stored labels stay as they are). */
const PLAIN_HEALTH = {
  Normal: { label: 'Healthy', tone: 'good', Icon: ShieldCheck },
  Watch: { label: 'Watch', tone: 'moderate', Icon: Eye },
  [NEEDS_ACTION]: { label: 'Needs care', tone: 'critical', Icon: OctagonAlert },
  'Count only': { label: 'Count only', tone: 'aqua', Icon: Hash },
};
export const plainHealth = (s) => PLAIN_HEALTH[normalizeHealth(s)] || { label: 'Not checked yet', tone: 'unknown', Icon: CircleDashed };

/** Big plain status pill: Healthy, Watch, Needs care, Count only. */
export function StatusPill({ health }) {
  const { label, tone, Icon } = plainHealth(health);
  return (
    <span className={`status-pill tone-${tone}`}>
      <Icon size={16} aria-hidden="true" /><span className="sr-only">Status: </span>{label}
    </span>
  );
}

export const healthTone = (s) => (HEALTH[normalizeHealth(s)] || HEALTH['Insufficient data']).tone;
export const readinessTone = (s) => (READINESS[s] || READINESS['Insufficient data']).tone;
