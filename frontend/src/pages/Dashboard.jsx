import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Camera, ChevronRight, Fish, PencilLine } from 'lucide-react';
import { Empty, LoadError, Loading, Notice } from '../components/ui';
import { DemoTag, ProvisionalTag, StatusPill, plainHealth } from '../components/Status';
import { ApiImage } from '../components/ApiMedia';
import { MotionLink, SPRING_PRESS, TAP } from '../components/Motion';
import { api, useResource } from '../lib/api';
import { toggleDetails } from '../lib/slide';
import { fmtDate, fmtNum } from '../lib/format';
import { NEEDS_ACTION, normalizeHealth } from '../lib/labels';
import { isCountOnly, lastHealthCheck, roundPhoto, urgency } from '../lib/pondStatus';
import { formatBatchAnswer } from '../lib/batchPostProcess';

/**
 * Two things the dashboard answer leaves out, fetched per pond once the list is on screen: a photo of the
 * latest check, and the last health result when the latest check only counted fish.
 */
function usePondExtras(ponds) {
  const [extras, setExtras] = useState({});
  const checked = (ponds || []).filter((p) => p.latest).map((p) => ({
    pond: p.pond.id, round: p.latest.id, countOnly: isCountOnly(p.latest),
  }));
  const key = JSON.stringify(checked);
  useEffect(() => {
    let live = true;
    for (const { pond, round, countOnly } of JSON.parse(key)) {
      Promise.all([
        api.get(`/api/rounds/${round}`).catch(() => null),
        countOnly ? api.get(`/api/ponds/${pond}`).catch(() => null) : null,
      ]).then(([detail, overview]) => {
        if (!live) return;
        setExtras((prev) => ({ ...prev, [pond]: { round, photo: roundPhoto(detail), check: lastHealthCheck(overview?.rounds) } }));
      });
    }
    return () => { live = false; };
  }, [key]);
  return extras;
}

/** The pond's health right now, looking past count-only checks, plus the line under it. */
function readPond({ pond, latest }, extras) {
  const extra = extras[pond.id]?.round === latest?.id ? extras[pond.id] : null;
  if (!latest) return { health: null, line: 'Scan a fish to see how this pond is doing', photo: null };
  if (!isCountOnly(latest)) return { health: latest.health, line: `Checked ${fmtDate(latest.sampled_at)}`, photo: extra?.photo };
  const count = formatBatchAnswer({ fish_count: latest.n_fish });
  const check = extra?.check;
  const counted = check?.sampled_at === latest.sampled_at ? count : `${count}, ${fmtDate(latest.sampled_at)}`;
  return {
    health: check?.health || latest.health,
    line: check ? `Checked ${fmtDate(check.sampled_at)}. ${counted}` : counted,
    photo: extra?.photo,
  };
}

function PondRow({ pond, status }) {
  const { Icon, tone } = plainHealth(status.health);
  return (
    <li>
      <Link to={`/ponds/${pond.id}`} className="pond-item">
        {status.photo
          ? <ApiImage className="pond-item-photo" src={status.photo} alt="" loading="lazy" />
          : <span className={`pond-item-photo is-empty is-${tone}`} aria-hidden="true"><Icon size={26} /></span>}
        <span className="pond-item-text">
          <strong>{pond.name}</strong>
          <StatusPill health={status.health} />
          <small>{status.line}{pond.source === 'demo' && <DemoTag />}</small>
        </span>
        <ChevronRight size={20} className="row-chev" aria-hidden="true" />
      </Link>
    </li>
  );
}

/** Whole-farm figures, closed until asked for. */
function FarmOverview({ data }) {
  const latest = data.ponds.map((p) => p.latest).filter(Boolean);
  const biomass = latest.reduce((sum, l) => sum + (l.biomass_kg || 0), 0);
  const ready = latest.filter((l) => l.readiness === 'Ready').length;
  return (
    <details className="farm-summary">
      <summary onClick={toggleDetails}>
        <span className="farm-summary-title">Farm totals</span>
        <ChevronRight size={20} className="row-chev" aria-hidden="true" />
      </summary>
      <dl className="kv">
        <div><dt>Estimated fish weight</dt><dd>{biomass > 0 ? `${fmtNum(biomass, 0)} kg` : 'Not weighed yet'}</dd></div>
        <div><dt>Ready to harvest</dt><dd>{ready} of {data.ponds.length}</dd></div>
        <div><dt>Ponds checked</dt><dd>{latest.length} of {data.ponds.length}</dd></div>
      </dl>
      {!data.thresholds_confirmed && (
        <p className="group-foot">
          <ProvisionalTag>Starting cutoffs</ProvisionalTag> The status cutoffs have not been confirmed yet.{' '}
          <Link to="/settings?tab=cutoffs">Review in Settings</Link>
        </p>
      )}
    </details>
  );
}

export default function Dashboard() {
  const { data, error, loading, reload } = useResource('/api/dashboard', { interval: 30000 });
  const extras = usePondExtras(data?.ponds);
  if (loading && !data) return <Loading />;
  if (error && !data) return <LoadError error={error} onRetry={reload} />;
  const hasPonds = data.ponds.length > 0;
  const drafts = data.ponds.filter((p) => p.drafts.length > 0).map((p) => ({ id: p.drafts[0], pond: p.pond.name }));
  const ponds = data.ponds
    .map((p) => ({ pond: p.pond, status: readPond(p, extras) }))
    .sort((a, b) => urgency(a.status.health) - urgency(b.status.health));
  const count = (health) => ponds.filter((p) => normalizeHealth(p.status.health) === health).length;
  const care = count(NEEDS_ACTION);
  const watch = count('Watch');
  const summary = care ? `${care} of ${ponds.length} ${ponds.length === 1 ? 'pond' : 'ponds'} ${care === 1 ? 'needs' : 'need'} care`
    : watch ? `${watch} of ${ponds.length} ${ponds.length === 1 ? 'pond' : 'ponds'} to watch`
      : count('Normal') === ponds.length ? 'All ponds look healthy' : `${ponds.length} ${ponds.length === 1 ? 'pond' : 'ponds'}`;

  return (
    <div className="stack home has-dock">
      <div className="page-head">
        <h1>Your farm</h1>
        <p>{hasPonds ? summary : 'Welcome to Tilapiers.'}</p>
      </div>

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
          <ul className="group" aria-label="Your ponds">
            {ponds.map((p) => <PondRow key={p.pond.id} {...p} />)}
          </ul>

          <div className="thumb-dock">
            <MotionLink className="btn primary cta" to="/sample" whileTap={TAP} transition={SPRING_PRESS}>
              <Camera size={22} aria-hidden="true" />Start scan
            </MotionLink>
          </div>

          {drafts.length > 0 && (
            <ul className="group" aria-label="Unfinished scans">
              {drafts.map((d) => (
                <li key={d.id}>
                  <Link to={`/rounds/${d.id}`} className="row-link">
                    <PencilLine size={22} aria-hidden="true" />
                    <span><strong>Continue unfinished scan</strong><small>{d.pond}</small></span>
                    <ChevronRight size={20} className="row-chev" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          )}

          <FarmOverview data={data} />
        </>
      )}
    </div>
  );
}
