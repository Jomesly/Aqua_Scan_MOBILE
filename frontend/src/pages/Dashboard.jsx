import { Link } from 'react-router-dom';
import { Camera, ChevronRight, Fish, History, PencilLine, ScanLine } from 'lucide-react';
import { Empty, LoadError, Loading, Notice } from '../components/ui';
import { DemoTag, ProvisionalTag, StatusPill, plainHealth } from '../components/Status';
import { MotionLink, Reveal, SPRING_PRESS, StaggerItem, StaggerList, TAP } from '../components/Motion';
import { useResource } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate, fmtNum } from '../lib/format';
import { NEEDS_ACTION, normalizeHealth } from '../lib/labels';
import { formatBatchAnswer } from '../lib/batchPostProcess';

/** One plain sentence about the pond's last check, with no jargon. */
function pondSummary(latest) {
  if (!latest) return 'No checks yet. Scan a fish to start.';
  if (normalizeHealth(latest.health) === 'Count only') return formatBatchAnswer({ fish_count: latest.n_fish });
  return `Last health check: ${plainHealth(latest.health).label}`;
}

function PondCard({ item, heroDraftId }) {
  const { pond, latest, drafts } = item;
  const health = normalizeHealth(latest?.health);
  const tone = health === NEEDS_ACTION ? 'crit' : health === 'Watch' ? 'attn' : '';
  return (
    // The stagger moves a wrapper cell, so the card keeps its own CSS hover lift.
    <StaggerItem className="stagger-cell">
      <article className={`card pond-card ${tone}`}>
      <div className="pond-card-head">
        <div>
          <h2><Link to={`/ponds/${pond.id}`} className="stretched">{pond.name}</Link></h2>
          <p className="subtle">{latest ? `Checked ${fmtDate(latest.sampled_at)}` : 'Not checked yet'}</p>
        </div>
        {pond.source === 'demo' && <DemoTag />}
      </div>
      <div className="pond-card-status">
        <StatusPill health={latest?.health} />
        <p className="pond-card-line">{pondSummary(latest)}</p>
      </div>
      {drafts.length > 0 && drafts[0] !== heroDraftId && (
        <Link className="btn sm draft-link" to={`/rounds/${drafts[0]}`}>
          <PencilLine size={16} aria-hidden="true" /> Resume unfinished scan
        </Link>
      )}
      <ChevronRight className="pond-card-chev" size={20} aria-hidden="true" />
      </article>
    </StaggerItem>
  );
}

/** The one big thing to do on Home: scan. Offers to resume an unfinished scan when there is one. */
function ScanHero({ draft }) {
  return (
    <section className="scan-hero" aria-labelledby="scan-hero-h">
      <span className="scan-hero-icon" aria-hidden="true"><ScanLine size={26} /></span>
      <div className="scan-hero-text">
        <h2 id="scan-hero-h">Scan your fish</h2>
        <p>Snap 1 fish for a health check, or a group to count tilapia.</p>
      </div>
      <div className="scan-hero-actions">
        <MotionLink className="btn primary hero-cta" to="/sample" whileTap={TAP} transition={SPRING_PRESS}>
          <Camera size={20} aria-hidden="true" />Start scan
        </MotionLink>
        {draft && (
          <Link className="resume-pill" to={`/rounds/${draft.id}`}>
            <History size={16} aria-hidden="true" />Continue unfinished scan · {draft.pond}
          </Link>
        )}
      </div>
    </section>
  );
}

/** One line ("2 ponds · 1 needs a look") that opens to the whole-farm figures. */
function FarmOverview({ data }) {
  const latest = data.ponds.map((p) => p.latest).filter(Boolean);
  const biomass = latest.reduce((sum, l) => sum + (l.biomass_kg || 0), 0);
  const ready = latest.filter((l) => l.readiness === 'Ready').length;
  const flagged = latest.filter((l) => ['Watch', NEEDS_ACTION].includes(normalizeHealth(l.health))).length;
  const n = data.ponds.length;
  const parts = [
    `${n} ${n === 1 ? 'pond' : 'ponds'}`,
    flagged ? `${flagged} ${flagged === 1 ? 'needs' : 'need'} a look` : 'all looking fine',
  ];
  return (
    <details className={`farm-summary ${flagged ? 'attn' : ''}`}>
      <summary>
        <ChevronRight size={18} aria-hidden="true" />
        <span className="farm-summary-title">Farm overview</span>
        <span className="farm-summary-line">{parts.join(' · ')}</span>
      </summary>
      <dl className="farm-figs">
        <div><dt>Ponds</dt><dd>{n}</dd><dd className="foot">{latest.length} checked at least once</dd></div>
        <div><dt>Fish weight in ponds</dt><dd>{fmtNum(biomass, 0)}<small>kg</small></dd><dd className="foot">From the latest weighed checks</dd></div>
        <div className={ready ? 'good' : ''}><dt>Ready to harvest</dt><dd>{ready}<small>of {n}</small></dd><dd className="foot">Size and health both met</dd></div>
        <div className={flagged ? 'crit' : ''}><dt>Need a look</dt><dd>{flagged}</dd><dd className="foot">{flagged ? 'Watch or Needs care' : 'All ponds look fine'}</dd></div>
      </dl>
      {!data.thresholds_confirmed && (
        <p className="subtle farm-prov">
          <ProvisionalTag>Starting cutoffs</ProvisionalTag> The status cutoffs have not been confirmed yet.{' '}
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
  const withDraft = data.ponds.find((p) => p.drafts.length > 0);
  const draft = withDraft ? { id: withDraft.drafts[0], pond: withDraft.pond.name } : null;

  return (
    <div className="stack">
      <div className="page-head home-head">
        <h1>{greet}, {user.full_name.split(' ')[0]}</h1>
        <p className="home-sub">{hasPonds ? 'Here is how your ponds are doing today.' : 'Welcome to Tilapiers.'}</p>
      </div>

      {hasPonds && <ScanHero draft={draft} />}

      {!data.screener?.available && (
        <Notice kind="error"><strong>Fish health check is unavailable.</strong> {data.screener?.error} Photos will be saved as “Not screened”.</Notice>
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
        <>
          <section aria-labelledby="ponds-h" className="stack">
            <h2 className="section-label" id="ponds-h">Your ponds</h2>
            <StaggerList className="pond-grid">
              {data.ponds.map((p) => <PondCard key={p.pond.id} item={p} heroDraftId={draft?.id} />)}
            </StaggerList>
          </section>
          <Reveal><FarmOverview data={data} /></Reveal>
        </>
      )}
    </div>
  );
}
