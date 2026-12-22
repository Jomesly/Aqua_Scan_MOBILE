import { CheckCircle2, Circle, XCircle } from 'lucide-react';
import { HealthBadge, ProvisionalTag, ReadinessBadge, healthTone } from './Status';
import { Disclosure } from './ui';
import { fmtNum, fmtPct } from '../lib/format';
import { NEEDS_ACTION } from '../lib/labels';
import { moodOf } from '../lib/pondStatus';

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

/** "2 of 20 fish need care", from the stored counts. */
function healthLine(s, total) {
  const care = s.status_counts?.[NEEDS_ACTION] ?? 0;
  const watch = s.status_counts?.Watch ?? 0;
  const fish = `${total} fish checked`;
  if (!s.n_screened) return total ? `${fish}, none with a usable photo yet` : 'No fish checked yet';
  if (care) return `${care} of ${total} fish ${care === 1 ? 'needs' : 'need'} care`;
  if (watch) return `${watch} of ${total} fish to watch`;
  return `${fish}, no problems seen`;
}

/** The answer first (health, harvest, weight); the working one tap deeper. */
export function RoundAssessment({ a, live }) {
  const s = a.summary;
  const screenTotal = s.single_fish_count ?? s.n_fish;
  const provisional = !a.thresholds_confirmed || a.weight_model?.provisional;
  return (
    <div className="stack">
      <section className="card answer" data-mood={(!live && moodOf(a.health.status)) || undefined} aria-label={live ? 'Live round status' : 'Round result'}>
        {live && <p className="subtle answer-note">Live preview: updates as photos are processed, saved when you finish the scan.</p>}
        <HealthBadge value={a.health.status} size="lg" />
        <p className="answer-line">{healthLine(s, screenTotal)}</p>
        <dl className="kv">
          <div><dt>Harvest</dt><dd><ReadinessBadge value={a.readiness.status} /></dd></div>
          {s.avg_weight_g != null && <div><dt>Average weight</dt><dd>{fmtNum(s.avg_weight_g, 0)} g</dd></div>}
          {s.biomass_kg != null && (
            <div title={s.count_used ? `Average weight × ${s.count_used} fish` : undefined}>
              <dt>Fish weight in pond</dt><dd>{fmtNum(s.biomass_kg, 0)} kg</dd>
            </div>
          )}
        </dl>
      </section>
      {provisional && <p className="group-foot">Uses provisional cutoffs or weight model. See “How this was calculated”.</p>}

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
          {s.tilapia_count > 0 ? ` ${s.tilapia_count} tilapia counted in batch photos${s.ai_tilapia_count != null && s.ai_tilapia_count !== s.tilapia_count ? `, corrected by hand from the AI count of ${s.ai_tilapia_count}` : ''} (excluded from health screening).` : ''} Pond is Watch at {fmtPct(a.thresholds.pond_watch_share)} of
          fish Watch or Refer, and Refer at {fmtPct(a.thresholds.pond_refer_share)} or any referred fish. At least
          {' '}{fmtPct(a.thresholds.min_screened_share)} of sampled fish must be screened; otherwise “No data”.
          {s.count_used ? ` Biomass is average weight × ${s.count_used} fish.` : ''}
          {s.mean_k != null ? ` Mean K (body condition) is ${fmtNum(s.mean_k, 2)}.` : ''}
        </p>
      </Disclosure>
    </div>
  );
}
