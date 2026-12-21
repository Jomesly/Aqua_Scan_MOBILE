import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Archive, ArchiveRestore, Camera, ChevronLeft, ChevronRight, ListChecks, Pencil, X } from 'lucide-react';
import { ActionMenu, Card, Disclosure, Empty, LoadError, Loading, Notice, ResponsiveList, Stat, useToast } from '../components/ui';
import { DemoTag, HealthBadge, ReadinessBadge, StatusPill } from '../components/Status';
import { CountAnswer } from '../components/BatchCapture';
import { Reveal } from '../components/Motion';
import { GrowthChart } from '../components/charts';
import { CriteriaList } from '../components/Assessment';
import { cleanPondPayload, PondForm } from './Ponds';
import { api, useResource } from '../lib/api';
import { fmtDate, fmtNum, fmtPct } from '../lib/format';
import { normalizeHealth } from '../lib/labels';
import { BATCH_SCREENING_NOTE, formatBatchAnswer } from '../lib/batchPostProcess';

/** Latest check first: one big status, the latest tilapia count, and harvest readiness. */
function CurrentStatus({ latest, a }) {
  const countOnly = a.health.status === 'Count only' || a.capture_mode === 'batch';
  const tilapia = a.summary?.tilapia_count ?? (countOnly ? a.summary?.n_fish : 0);
  const needCare = a.health.refer_count || 0;
  return (
    <section className="card pond-status" aria-labelledby="pond-status-h">
      <div className="pond-status-head">
        <h2 id="pond-status-h">Current pond status</h2>
        <span className="subtle">Checked {fmtDate(latest.sampled_at)}</span>
      </div>
      <StatusPill health={a.health.status} />
      {tilapia > 0 && <CountAnswer count={tilapia} className="batch-answer lg" />}
      {countOnly ? (
        <p className="small muted">{BATCH_SCREENING_NOTE}</p>
      ) : (
        <p className="pond-status-line">
          {a.health.n} fish checked for health · {needCare ? `${needCare} need care` : 'none need care'}
        </p>
      )}
      <div className="pond-status-harvest">
        <span className="k">Harvest</span>
        <ReadinessBadge value={a.readiness.status} />
      </div>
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
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="stack">
      <Link to="/ponds" className="back-link"><ChevronLeft size={18} aria-hidden="true" />Ponds</Link>
      <div className="page-head row-between wrap">
        <div>
          <span className="eyebrow">
            Pond {pond.source === 'demo' && <DemoTag />}
            {pond.archived && <span className="tag">Archived</span>}
          </span>
          <h1>{pond.name}</h1>
          <p>{[pond.setup, pond.location, pond.stocked_at && `stocked ${fmtDate(pond.stocked_at)}`,
            pond.stocked_count && `${pond.stocked_count.toLocaleString()} fish`].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="page-actions">
          {!pond.archived && !editing && (
            <Link className="btn primary" to={`/sample?pond=${pond.id}`}><Camera size={18} aria-hidden="true" />Start scan for this pond</Link>
          )}
          <ActionMenu label={`More for ${pond.name}`} items={[
            { label: editing ? 'Close editor' : 'Edit pond', icon: editing ? X : Pencil, onClick: () => setEditing((v) => !v) },
            { label: pond.archived ? 'Restore pond' : 'Archive pond', icon: pond.archived ? ArchiveRestore : Archive,
              disabled: busy === 'archive', onClick: toggleArchive },
          ]} />
        </div>
      </div>

      {actError && <Notice kind="error">{actError}</Notice>}

      {editing && (
        <Card title={`Edit ${pond.name}`}>
          <PondForm key={pond.id} initial={pond} onSave={savePond} onCancel={() => setEditing(false)} busy={busy === 'save'} />
        </Card>
      )}

      {a ? <CurrentStatus latest={latest} a={a} /> : (
        <Empty icon={ListChecks} title="No checks yet">The pond status appears after your first scan is saved.</Empty>
      )}

      <Reveal as="section" className="card flush past-checks" aria-labelledby="past-checks-h">
        <div className="card-head card-pad" style={{ marginBottom: 0 }}><div><h2 id="past-checks-h">Past checks</h2></div></div>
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
                        ? `${normalizeHealth(r.tech_health) || '—'} / ${r.tech_readiness || '—'}` : <span className="subtle">not yet</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          renderCard={(r) => (
            <Link to={`/rounds/${r.id}`} className="round-row timeline-item">
              <span className="timeline-dot" aria-hidden="true" />
              <span className="round-row-top">
                <strong>{fmtDate(r.sampled_at)}</strong>
                <span className="subtle">{normalizeHealth(r.health) === 'Count only'
                  ? formatBatchAnswer({ fish_count: r.n_fish })
                  : `${r.n_fish} fish${r.avg_weight_g != null ? ` · ${fmtNum(r.avg_weight_g, 0)} g average` : ''}`}</span>
                {r.status === 'draft' && <span className="tag">In progress</span>}
              </span>
              <span className="round-row-badges"><HealthBadge value={r.health} /></span>
              <ChevronRight size={18} aria-hidden="true" className="round-row-chev" />
            </Link>
          )}
        />
      </Reveal>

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
