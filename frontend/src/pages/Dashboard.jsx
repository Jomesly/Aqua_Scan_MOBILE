import { Link } from 'react-router-dom';
import { Camera, CheckCircle2, ChevronRight, Fish, PencilLine, TriangleAlert, Weight } from 'lucide-react';
import { Empty, LoadError, Loading, Notice, Stat } from '../components/ui';
import { DemoTag, HealthBadge, ReadinessBadge } from '../components/Status';
import { useResource } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate, fmtNum } from '../lib/format';

function PondCard({ item }) {
  const { pond, latest, drafts } = item;
  const tone = latest?.health === 'Refer to technician' ? 'crit' : latest?.health === 'Watch' ? 'attn' : '';
  return (
    <article className={`card pond-card ${tone}`}>
      <div className="pond-card-head">
        <div>
          <h2><Link to={`/ponds/${pond.id}`} className="stretched">{pond.name}</Link></h2>
          <p className="subtle">{pond.setup || 'Pond'}{pond.stocked_count ? ` · ${pond.stocked_count.toLocaleString()} fish stocked` : ''}</p>
        </div>
        {pond.source === 'demo' && <DemoTag />}
      </div>
      {latest ? (
        <>
          <div className="status-pair">
            <div><span className="k">Health</span><HealthBadge value={latest.health} /></div>
            <div><span className="k">Harvest readiness</span><ReadinessBadge value={latest.readiness} /></div>
          </div>
          <div className="stats three">
            <Stat label="Avg weight" value={fmtNum(latest.avg_weight_g, 0)} unit="g" />
            <Stat label="Biomass" value={fmtNum(latest.biomass_kg, 0)} unit="kg" />
            <Stat label="Days of culture" value={fmtNum(latest.days_of_culture, 0)} />
          </div>
          <p className="subtle">Last round {fmtDate(latest.sampled_at)}{latest.refer ? ` · ${latest.refer} fish referred` : ''}</p>
        </>
      ) : (
        <p className="muted small">No completed sampling round yet.</p>
      )}
      {drafts.length > 0 && (
        <Link className="btn sm draft-link" to={`/rounds/${drafts[0]}`}>
          <PencilLine size={16} aria-hidden="true" /> Continue draft round
        </Link>
      )}
      <ChevronRight className="pond-card-chev" size={20} aria-hidden="true" />
    </article>
  );
}

function Overview({ data }) {
  const latest = data.ponds.map((p) => p.latest).filter(Boolean);
  const biomass = latest.reduce((sum, l) => sum + (l.biomass_kg || 0), 0);
  const ready = latest.filter((l) => l.readiness === 'Ready').length;
  const flagged = latest.filter((l) => l.health === 'Watch' || l.health === 'Refer to technician').length;
  const tiles = [
    { icon: Fish, label: 'Ponds monitored', value: data.ponds.length, foot: `${latest.length} with a completed round` },
    { icon: Weight, label: 'Standing biomass', value: fmtNum(biomass, 0), unit: 'kg', foot: 'Sum of latest estimates' },
    { icon: CheckCircle2, label: 'Ready to harvest', value: ready, unit: `of ${data.ponds.length}`, foot: 'All readiness indicators met', tone: ready ? 'good' : '' },
    { icon: TriangleAlert, label: 'Ponds needing attention', value: flagged, foot: flagged ? 'Watch or Refer to technician' : 'All monitored ponds normal', tone: flagged ? 'crit' : '' },
  ];
  return (
    <section className="kpis" aria-label="Farm overview">
      {tiles.map(({ icon: Icon, label, value, unit, foot, tone }) => (
        <div key={label} className={`kpi ${tone || ''}`}>
          <div className="kpi-top"><span>{label}</span><Icon size={18} aria-hidden="true" /></div>
          <div className="kpi-value">{value}{unit && <small>{unit}</small>}</div>
          <div className="kpi-foot">{foot}</div>
        </div>
      ))}
    </section>
  );
}

export default function Dashboard() {
  const { user } = useAuth();
  const { data, error, loading, reload } = useResource('/api/dashboard', { interval: 30000 });
  if (loading && !data) return <Loading />;
  if (error && !data) return <LoadError error={error} onRetry={reload} />;
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

  return (
    <div className="stack">
      <div className="page-head row-between wrap">
        <div>
          <span className="eyebrow">Dashboard</span>
          <h1>{greet}, {user.full_name.split(' ')[0]}</h1>
          <p>Latest Health and Harvest readiness status of each pond, from its most recent completed sampling round.</p>
        </div>
        {data.ponds.length > 0 && (
          <div className="page-actions">
            <Link className="btn primary" to="/sample"><Camera size={18} aria-hidden="true" />Start scan</Link>
          </div>
        )}
      </div>

      {data.ponds.length > 0 && <Overview data={data} />}

      {!data.screener?.available && (
        <Notice kind="error"><strong>Screening model unavailable.</strong> {data.screener?.error} Fish will be marked “Not screened”.</Notice>
      )}
      {(!data.thresholds_confirmed || data.weight_model?.provisional) && (
        <Notice kind="warn">
          {!data.thresholds_confirmed && <>Status cutoffs are <strong>provisional</strong> until confirmed with the BFAR technician. </>}
          {data.weight_model?.provisional && <>Weights use the <strong>provisional length–weight curve</strong> until the regression is fitted. </>}
          <Link to="/settings">Open Settings</Link>
        </Notice>
      )}

      {data.ponds.length === 0 ? (
        <Empty
          icon={Fish}
          title="No ponds yet"
          action={<Link className="btn primary" to="/ponds">Add your first pond</Link>}
        >
          Add a pond with its stocking details to start scanning fish.
        </Empty>
      ) : (
        <>
        <h2 className="section-label">Ponds</h2>
        <div className="pond-grid">
          {data.ponds.map((p) => <PondCard key={p.pond.id} item={p} />)}
        </div>
        </>
      )}
    </div>
  );
}
