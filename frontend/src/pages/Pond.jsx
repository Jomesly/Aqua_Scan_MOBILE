import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Archive, ArchiveRestore, Camera, ChevronRight, ListChecks, Pencil, X } from 'lucide-react';
import { ActionMenu, BackLink, Card, Disclosure, Empty, LoadError, Loading, Notice, ResponsiveList, Stat, useToast } from '../components/ui';
import { DemoTag, HealthBadge, ReadinessBadge, StatusPill, plainHealth } from '../components/Status';
import { CountAnswer } from '../components/BatchCapture';
import { AmbientWash, MotionLink, SPRING_PRESS, TAP } from '../components/Motion';
import { GrowthChart } from '../components/charts';
import { CriteriaList } from '../components/Assessment';
import { cleanPondPayload, PondForm } from './Ponds';
import { api, useResource } from '../lib/api';
import { fmtDate, fmtNum, fmtPct } from '../lib/format';
import { normalizeHealth } from '../lib/labels';
import { isCountOnly, lastHealthCheck, moodOf } from '../lib/pondStatus';
import { playError } from '../lib/soundFx';
import { BATCH_SCREENING_NOTE, formatBatchAnswer } from '../lib/batchPostProcess';

/**
 * How the pond is doing: one health answer, then harvest and weight. A count-only photo says nothing about
 * health, so the last real health check is shown with its date instead of being hidden by the count.
 */
function CurrentStatus({ latest, a, rounds }) {
  const countOnly = a.health.status === 'Count only' || a.capture_mode === 'batch';
  const tilapia = a.summary?.tilapia_count ?? (countOnly ? a.summary?.n_fish : 0);
  const needCare = a.health.refer_count || 0;
  const earlier = countOnly ? lastHealthCheck(rounds) : null;
  const weight = a.summary?.avg_weight_g ?? earlier?.avg_weight_g;
  return (
    <section className="card pond-status" data-mood={moodOf(earlier?.health || a.health.status) || undefined} aria-labelledby="pond-status-h">
      <h2 id="pond-status-h" className="sr-only">Current pond status</h2>
      <StatusPill health={earlier?.health || a.health.status} />
      <p className="pond-status-line">
        {countOnly
          ? (earlier ? `From the health check on ${fmtDate(earlier.sampled_at)}` : BATCH_SCREENING_NOTE)
          : `${needCare ? `${needCare} of ${a.health.n} fish ${needCare === 1 ? 'needs' : 'need'} care` : `${a.health.n} fish checked, none need care`}, ${fmtDate(latest.sampled_at)}`}
      </p>
      <dl className="kv">
        {(countOnly || tilapia > 0) && <div><dt>Latest count</dt><dd><CountAnswer count={tilapia} className="count-answer" /></dd></div>}
        <div><dt>Harvest</dt><dd><ReadinessBadge value={earlier?.readiness || a.readiness.status} /></dd></div>
        {weight != null && <div><dt>Average weight</dt><dd>{fmtNum(weight, 0)} g</dd></div>}
      </dl>
    </section>
  );
}

export default function Pond() {
  const { pondId } = useParams();
  const { data, error, loading, reload } = useResource(`/api/ponds/${pondId}`, { deps: [pondId] });
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(null);
  const [actError, setActError] = useState(null);
  const toast = useToast();

  if (loading && !data) return <Loading />;
  if (error && !data) return <LoadError error={error} onRetry={reload} />;
  const { pond, latest, rounds, growth, points } = data;
  const a = latest?.assessment;
  const t = a?.thresholds;
  const status = a?.health?.status;
  const mood = moodOf((isCountOnly({ health: status }) && lastHealthCheck(rounds)?.health) || status);

  const savePond = async (p) => {
    setBusy('save');
    setActError(null);
    try {
      await api.patch(`/api/ponds/${pond.id}`, cleanPondPayload(p));
      toast('Pond saved');
      setEditing(false);
      reload();
    } catch (e) {
      setActError(e.message);
      playError();
    } finally {
      setBusy(null);
    }
  };

  const toggleArchive = async () => {
    setBusy('archive');
    setActError(null);
    try {
      await api.patch(`/api/ponds/${pond.id}`, { archived: !pond.archived });
      toast(pond.archived ? 'Pond restored' : 'Pond archived');
      reload();
    } catch (e) {
      setActError(e.message);
      playError();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="stack has-dock">
      <AmbientWash mood={mood} />
      <BackLink to="/ponds">Ponds</BackLink>
      <div className="page-head is-detail has-menu">
        <div>
          <h1>{pond.name}</h1>
          <p>{[pond.setup, pond.location, pond.stocked_at && `stocked ${fmtDate(pond.stocked_at)}`,
            pond.stocked_count && `${pond.stocked_count.toLocaleString()} fish`].filter(Boolean).join(', ')}
            {pond.source === 'demo' && <DemoTag />}{pond.archived && <span className="tag">Archived</span>}</p>
        </div>
        <ActionMenu label={`More for ${pond.name}`} items={[
          { label: editing ? 'Close editor' : 'Edit pond', icon: editing ? X : Pencil, onClick: () => setEditing((v) => !v) },
          { label: pond.archived ? 'Restore pond' : 'Archive pond', icon: pond.archived ? ArchiveRestore : Archive,
            disabled: busy === 'archive', onClick: toggleArchive },
        ]} />
      </div>

      {actError && <Notice kind="error">{actError}</Notice>}

      {editing && (
        <Card title={`Edit ${pond.name}`}>
          <PondForm key={pond.id} initial={pond} onSave={savePond} onCancel={() => setEditing(false)} busy={busy === 'save'} />
        </Card>
      )}

      {a ? <CurrentStatus latest={latest} a={a} rounds={rounds} /> : (
        <Empty icon={ListChecks} title="No checks yet">The pond status appears after your first scan is saved.</Empty>
      )}

      {!pond.archived && !editing && (
        <div className="thumb-dock">
          <MotionLink className="btn primary cta" to={`/sample?pond=${pond.id}`} whileTap={TAP} transition={SPRING_PRESS}>
            <Camera size={22} aria-hidden="true" />Start scan for this pond
          </MotionLink>
        </div>
      )}

      <section aria-labelledby="past-checks-h">
        <h2 id="past-checks-h" className="group-head">Past checks</h2>
        <div className="card flush past-checks">
        <ResponsiveList
          label="Past checks"
          items={rounds}
          getKey={(r) => r.id}
          empty={<p className="card-pad muted">No checks yet.</p>}
          renderTable={() => (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr><th>Date</th><th className="num">Day</th><th className="num">Fish</th><th className="num">Avg g</th>
                    <th>Health</th><th>Readiness</th><th>Your check</th></tr>
                </thead>
                <tbody>
                  {rounds.map((r) => (
                    <tr key={r.id}>
                      <td><Link to={`/rounds/${r.id}`}>{fmtDate(r.sampled_at)}</Link>
                        {r.status === 'draft' && <span className="tag">In progress</span>}</td>
                      <td className="num">{fmtNum(r.days_of_culture, 0)}</td>
                      <td className="num">{r.n_fish}</td>
                      <td className="num">{fmtNum(r.avg_weight_g, 0)}</td>
                      <td><HealthBadge value={r.health} /></td>
                      <td><ReadinessBadge value={r.readiness} /></td>
                      <td className="small">{r.tech_health || r.tech_readiness
                        ? `${r.tech_health ? plainHealth(r.tech_health).label : '—'} / ${r.tech_readiness || '—'}` : <span className="subtle">not yet</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          renderCard={(r) => (
            <Link to={`/rounds/${r.id}`} className="row-link round-row">
              <span>
                <strong>{fmtDate(r.sampled_at)}</strong>
                <small>{normalizeHealth(r.health) === 'Count only'
                  ? formatBatchAnswer({ fish_count: r.n_fish })
                  : `${r.n_fish} fish${r.avg_weight_g != null ? `, ${fmtNum(r.avg_weight_g, 0)} g average` : ''}`}</small>
              </span>
              {r.status === 'draft' ? <span className="tag">In progress</span> : <HealthBadge value={r.health} />}
              <ChevronRight size={20} aria-hidden="true" className="row-chev" />
            </Link>
          )}
        />
        </div>
      </section>

      <Disclosure summary="Growth & detailed numbers" className="pond-details"
        meta={a ? `${a.readiness.met ?? 0} of 5 harvest checks met` : null}>
        <div className="stack">
          {a && (
            <div className="stats four">
              <Stat label="Average weight" value={fmtNum(a.summary.avg_weight_g, 0)} unit="g" />
              <Stat label="Biomass estimate" value={fmtNum(a.summary.biomass_kg, 0)} unit="kg" title="Average estimated weight × stocked or counted fish" />
              <Stat label="Weight CV" value={fmtPct(a.summary.cv)} />
              <Stat label="Mean K" value={fmtNum(a.summary.mean_k, 2)} />
            </div>
          )}
          {a && a.health.status !== 'Count only' && a.capture_mode !== 'batch' && (
            <div className="stats three">
              <Stat label="Fish screened" value={a.health.n} />
              <Stat label="Watch or Refer" value={fmtPct(a.health.watch_share)} />
              <Stat label="Referred" value={a.health.refer_count} />
            </div>
          )}
          {a && (
            <div>
              <h3 className="sub-h">Harvest readiness criteria</h3>
              <CriteriaList criteria={a.readiness.criteria} />
            </div>
          )}
          <div>
            <h3 className="sub-h">Growth</h3>
            <p className="subtle small">
              {growth.method === 'polynomial'
                ? `Degree-2 curve over ${growth.n_rounds} rounds (R² ${fmtNum(growth.poly.r2, 3)}). Shown over the observed days only; not a forecast.`
                : `Specific growth rate ${growth.latest_sgr != null ? `${fmtNum(growth.latest_sgr, 2)} %/day` : 'needs 2 rounds'}. The curve appears from ${t?.growth_poly_min_rounds ?? 5} rounds.`}
            </p>
            <GrowthChart points={points} poly={growth.poly} target={t?.target_weight_g} />
          </div>
        </div>
      </Disclosure>
    </div>
  );
}
