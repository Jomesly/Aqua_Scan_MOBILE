import { Link } from 'react-router-dom';
import { Camera, ChevronRight, Fish, PencilLine } from 'lucide-react';
import { Empty, LoadError, Loading, Notice } from '../components/ui';
import { DemoTag, HealthBadge, ProvisionalTag, ReadinessBadge } from '../components/Status';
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
          <p className="subtle">
            {latest ? `Last round ${fmtDate(latest.sampled_at)}` : 'No completed round yet'}
            {latest?.avg_weight_g != null ? ` · ${fmtNum(latest.avg_weight_g, 0)}\u00A0g avg` : ''}
          </p>
        </div>
        {pond.source === 'demo' && <DemoTag />}
      </div>
      {latest && (
        <div className="status-pair">
          <div><span className="k">Health</span><HealthBadge value={latest.health} /></div>
          <div><span className="k">Harvest readiness</span><ReadinessBadge value={latest.readiness} /></div>
        </div>
      )}
      {drafts.length > 0 && (
        <Link className="btn sm draft-link" to={`/rounds/${drafts[0]}`}>
          <PencilLine size={16} aria-hidden="true" /> Resume draft round
        </Link>
      )}
      <ChevronRight className="pond-card-chev" size={20} aria-hidden="true" />
    </article>
  );
}

/** One line ("2 ponds · 1 needs attention · 908 kg standing") that opens to the full farm figures. */
function FarmSummary({ data }) {
  const latest = data.ponds.map((p) => p.latest).filter(Boolean);
  const biomass = latest.reduce((sum, l) => sum + (l.biomass_kg || 0), 0);
  const ready = latest.filter((l) => l.readiness === 'Ready').length;
  const flagged = latest.filter((l) => l.health === 'Watch' || l.health === 'Refer to technician').length;
  const n = data.ponds.length;
  const provisional = !data.thresholds_confirmed || data.weight_model?.provisional;
  const parts = [
    `${n} ${n === 1 ? 'pond' : 'ponds'}`,
    flagged ? `${flagged} ${flagged === 1 ? 'needs' : 'need'} attention` : 'all normal',
    latest.length ? `${fmtNum(biomass, 0)} kg standing` : null,
  ].filter(Boolean);
  return (
    <details className={`farm-summary ${flagged ? 'attn' : ''}`}>
      <summary>
        <ChevronRight size={18} aria-hidden="true" />
        <span className="farm-summary-line">{parts.join(' · ')}</span>
        {provisional && <span className="farm-summary-flag"><ProvisionalTag /></span>}
      </summary>
      <dl className="farm-figs">
        <div><dt>Ponds monitored</dt><dd>{n}</dd><dd className="foot">{latest.length} with a completed round</dd></div>
        <div><dt>Standing biomass</dt><dd>{fmtNum(biomass, 0)}<small>kg</small></dd><dd className="foot">Sum of latest estimates</dd></div>
        <div className={ready ? 'good' : ''}><dt>Ready to harvest</dt><dd>{ready}<small>of {n}</small></dd><dd className="foot">All readiness indicators met</dd></div>
        <div className={flagged ? 'crit' : ''}><dt>Needing attention</dt><dd>{flagged}</dd><dd className="foot">{flagged ? 'Watch or Refer to technician' : 'All monitored ponds normal'}</dd></div>
      </dl>
      {provisional && (
        <p className="subtle farm-prov">
          {!data.thresholds_confirmed && <>Status cutoffs are <strong>provisional</strong> until confirmed with the BFAR technician. </>}
          {data.weight_model?.provisional && <>Weights use the <strong>provisional length–weight curve</strong> until the regression is fitted. </>}
          <Link to="/settings?tab=cutoffs" className="inline-link">Review in Settings</Link>
        </p>
      )}
    </details>
  );
}

export default function Dashboard() {
  const { user } = useAuth();
  const { data, error, loading, reload } = useResource('/api/dashboard', { interval: 30000 });
  if (loading && !data) return <Loading />;
  if (error && !data) return <LoadError error={error} onRetry={reload} />;
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const hasPonds = data.ponds.length > 0;

  return (
    <div className="stack">
      <div className="page-head home-head">
        <h1>{greet}, {user.full_name.split(' ')[0]}</h1>
        {hasPonds && (
          <Link className="btn primary" to="/sample"><Camera size={18} aria-hidden="true" />Start scan</Link>
        )}
      </div>

      {hasPonds && <FarmSummary data={data} />}

      {!data.screener?.available && (
        <Notice kind="error"><strong>Screening model unavailable.</strong> {data.screener?.error} Fish will be marked “Not screened”.</Notice>
      )}

      {!hasPonds ? (
        <Empty
          icon={Fish}
          title="No ponds yet"
          action={<Link className="btn primary" to="/ponds">Add your first pond</Link>}
        >
          Add a pond with its stocking details to start scanning fish.
        </Empty>
      ) : (
        <section aria-labelledby="ponds-h" className="stack">
          <h2 className="section-label" id="ponds-h">Ponds</h2>
          <div className="pond-grid">
            {data.ponds.map((p) => <PondCard key={p.pond.id} item={p} />)}
          </div>
        </section>
      )}
    </div>
  );
}
