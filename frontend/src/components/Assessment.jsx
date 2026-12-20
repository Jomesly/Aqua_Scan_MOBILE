import { CheckCircle2, Circle, XCircle } from 'lucide-react';
import { HealthBadge, ProvisionalTag, ReadinessBadge, healthTone } from './Status';
import { Disclosure } from './ui';
import { fmtNum, fmtPct } from '../lib/format';

// The API writes comparisons as ASCII; show the proper math signs.
const mathSigns = (s) => (typeof s === 'string' ? s.replace(/>=/g, '≥').replace(/<=/g, '≤') : s);

const CRITERION_STATE = {
  true: { Icon: CheckCircle2, cls: 'ok', sr: 'met' },
  false: { Icon: XCircle, cls: 'no', sr: 'not met' },
  null: { Icon: Circle, cls: 'na', sr: 'not available' },
};

export function CriteriaList({ criteria }) {
  if (!criteria?.length) return null;
  return (
    <ul className="checklist">
      {criteria.map((c) => {
        const state = CRITERION_STATE[c.passed === true ? 'true' : c.passed === false ? 'false' : 'null'];
        const { Icon } = state;
        return (
          <li key={c.key}>
            <Icon size={18} className={state.cls} aria-hidden="true" />
            <span>
              {c.label}
              <span className="sr-only">{`: ${state.sr}`}</span>
            </span>
            <span className="val">{mathSigns(c.value)}<small>{mathSigns(c.target)}</small></span>
          </li>
        );
      })}
    </ul>
  );
}

/** The round-level answer first (Health, Harvest readiness, weight, biomass); the working one tap deeper. */
export function RoundAssessment({ a, live }) {
  const s = a.summary;
  const screenTotal = s.single_fish_count ?? s.n_fish;
  const provisional = !a.thresholds_confirmed || a.weight_model?.provisional;
  return (
    <div className="stack">
      <section className="card answer" aria-label={live ? 'Live round status' : 'Round result'}>
        {live && <p className="subtle answer-note">Live preview: updates as photos are processed, saved when the round is completed.</p>}
        <div className="answer-badges">
          <div><span className="k">Health</span><HealthBadge value={a.health.status} size="lg" /></div>
          <div><span className="k">Harvest readiness</span><ReadinessBadge value={a.readiness.status} size="lg" /></div>
        </div>
        <dl className="answer-figs">
          <div><dt>Average weight</dt><dd>{fmtNum(s.avg_weight_g, 0)}{s.avg_weight_g != null && <small>g</small>}</dd></div>
          <div title={s.count_used ? `Average weight × ${s.count_used} fish` : 'Needs the stocked or counted number of fish'}>
            <dt>Biomass</dt><dd>{fmtNum(s.biomass_kg, 0)}{s.biomass_kg != null && <small>kg</small>}</dd>
          </div>
          <div><dt>Fish</dt><dd>{screenTotal}<small>{s.n_screened} screened</small></dd></div>
          <div><dt>Mean K</dt><dd>{fmtNum(s.mean_k, 2)}</dd></div>
        </dl>
        {provisional && <p className="subtle"><ProvisionalTag>Provisional</ProvisionalTag> Uses provisional cutoffs or weight model. See “How this was calculated”.</p>}
      </section>

      <Disclosure summary="Readiness criteria" meta={`${a.readiness.met ?? 0} of 5 met`}>
        <CriteriaList criteria={a.readiness.criteria} />
        {a.readiness.notes?.length > 0 && <ul className="reasons">{a.readiness.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
      </Disclosure>

      <Disclosure summary="How this was calculated">
        <div className="row wrap gap-s">
          {!a.thresholds_confirmed && <ProvisionalTag>Provisional cutoffs</ProvisionalTag>}
          {a.weight_model?.provisional
            ? <ProvisionalTag>Provisional weight model (not fitted)</ProvisionalTag>
            : <span className="tag">Weight model: {a.weight_model?.label}</span>}
          <span className="tag">Screening: {a.screener}</span>
        </div>
        <div className="bar-list">
          {Object.entries(s.status_counts).map(([k, v]) => (
            <div key={k} className="bar-row">
              <HealthBadge value={k} />
              <span className="bar-track"><span className={`bar-fill tone-${healthTone(k)}`} style={{ width: `${screenTotal ? (v / screenTotal) * 100 : 0}%` }} /></span>
              <span className="num">{v}</span>
            </div>
          ))}
        </div>
        <p className="subtle">
          {s.n_screened} of {screenTotal} fish screened, {s.n_measured} measured.
          {s.tilapia_count > 0 ? ` ${s.tilapia_count} tilapia counted in batch photos (excluded from health screening).` : ''} Pond is Watch at {fmtPct(a.thresholds.pond_watch_share)} of
          fish Watch or Refer, and Refer at {fmtPct(a.thresholds.pond_refer_share)} or any referred fish. At least
          {' '}{fmtPct(a.thresholds.min_screened_share)} of sampled fish must be screened; otherwise “No data”.
          {s.count_used ? ` Biomass is average weight × ${s.count_used} fish.` : ''}
        </p>
      </Disclosure>
    </div>
  );
}
