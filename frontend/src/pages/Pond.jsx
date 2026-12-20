import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Archive, ArchiveRestore, Camera, ChevronLeft, ChevronRight, LineChart as LineIcon, ListChecks, Pencil, X } from 'lucide-react';
import { ActionMenu, Card, Disclosure, Empty, LoadError, Loading, Notice, ResponsiveList, Stat, useToast } from '../components/ui';
import { DemoTag, HealthBadge, ReadinessBadge } from '../components/Status';
import { GrowthChart } from '../components/charts';
import { CriteriaList } from '../components/Assessment';
import { cleanPondPayload, PondForm } from './Ponds';
import { api, useResource } from '../lib/api';
import { fmtDate, fmtNum, fmtPct } from '../lib/format';
import { normalizeHealth } from '../lib/labels';
import { BATCH_SCREENING_NOTE, formatBatchAnswer } from '../lib/batchPostProcess';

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

      {a ? (
        <div className="grid-2">
          <Card title="Health status" hint={`Round of ${fmtDate(latest.sampled_at)}`}>
            <HealthBadge value={a.health.status} size="lg" />
            {a.health.status === 'Count only' || a.capture_mode === 'batch' ? (
              <>
                <p className="batch-answer" style={{ marginTop: 12 }}>{formatBatchAnswer({ fish_count: a.summary?.tilapia_count ?? a.summary?.n_fish })}</p>
                <p className="small muted">{BATCH_SCREENING_NOTE}</p>
              </>
            ) : (
              <>
                <div className="stats three" style={{ marginTop: 12 }}>
                  <Stat label="Fish screened" value={a.health.n} />
                  <Stat label="Watch or Refer" value={fmtPct(a.health.watch_share)} />
                  <Stat label="Referred" value={a.health.refer_count} />
                </div>
                {(a.summary?.tilapia_count ?? 0) > 0 && (
                  <p className="small muted" style={{ marginTop: 10 }}>
                    Batch photos: {formatBatchAnswer({ fish_count: a.summary.tilapia_count })}
                  </p>
                )}
              </>
            )}
          </Card>
          <Card title="Harvest readiness" hint={`${a.readiness.met ?? 0} of 5 indicators met`}>
            <ReadinessBadge value={a.readiness.status} size="lg" />
            <Disclosure card={false} summary="Readiness criteria" meta={`${a.readiness.met ?? 0} of 5 met`}>
              <CriteriaList criteria={a.readiness.criteria} />
            </Disclosure>
          </Card>
        </div>
      ) : (
        <Empty icon={ListChecks} title="No completed round yet">Statuses appear after the first sampling round is completed.</Empty>
      )}

      {a && (
        <div className="stats four card">
          <Stat label="Average weight" value={fmtNum(a.summary.avg_weight_g, 0)} unit="g" />
          <Stat label="Biomass estimate" value={fmtNum(a.summary.biomass_kg, 0)} unit="kg" title="Average estimated weight × stocked or counted fish" />
          <Stat label="Weight CV" value={fmtPct(a.summary.cv)} />
          <Stat label="Mean K" value={fmtNum(a.summary.mean_k, 2)} />
        </div>
      )}

      <Card title="Growth" icon={LineIcon}
        hint={growth.method === 'polynomial'
          ? `Degree-2 curve over ${growth.n_rounds} rounds (R² ${fmtNum(growth.poly.r2, 3)}). Shown over the observed days only; not a forecast.`
          : `Specific growth rate ${growth.latest_sgr != null ? `${fmtNum(growth.latest_sgr, 2)} %/day` : 'needs 2 rounds'}. The curve appears from ${t?.growth_poly_min_rounds ?? 5} rounds.`}>
        <GrowthChart points={points} poly={growth.poly} target={t?.target_weight_g} />
      </Card>

      <Card title="Sampling-round history" flush>
        <ResponsiveList
          label="Sampling rounds"
          items={rounds}
          getKey={(r) => r.id}
          empty={<p className="card-pad muted">No rounds yet.</p>}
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
                        {r.status === 'draft' && <span className="tag">Draft</span>}</td>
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
            <Link to={`/rounds/${r.id}`} className="round-row">
              <span className="round-row-top">
                <strong>{fmtDate(r.sampled_at)}</strong>
                <span className="subtle">{r.n_fish} fish{r.avg_weight_g != null ? ` · ${fmtNum(r.avg_weight_g, 0)} g` : ''}</span>
                {r.status === 'draft' && <span className="tag">Draft</span>}
              </span>
              <span className="round-row-badges"><HealthBadge value={r.health} /><ReadinessBadge value={r.readiness} /></span>
              <ChevronRight size={18} aria-hidden="true" className="round-row-chev" />
            </Link>
          )}
        />
      </Card>
    </div>
  );
}
