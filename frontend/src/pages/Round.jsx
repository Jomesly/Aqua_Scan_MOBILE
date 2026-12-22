import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { motion, useReducedMotion } from 'framer-motion';
import {
  ArrowLeftRight, Camera, CheckCheck, ChevronLeft, Download, Droplet, Eraser, ImageOff, Loader2, Plus, RotateCcw,
  Ruler, Scale, ShieldCheck, Trash2, TriangleAlert,
} from 'lucide-react';
import {
  ActionMenu, Button, Card, Disclosure, LoadError, Loading, ResponsiveList, ScanSteps, useToast,
} from '../components/ui';
import { EASE_OUT, useConfirm } from '../components/Motion';
import { ApiImage, ApiLink } from '../components/ApiMedia';
import { ClassBadge, DemoTag, HealthBadge } from '../components/Status';
import { RoundAssessment } from '../components/Assessment';
import AutoCapture from '../components/AutoCapture';
import BatchCapture, { BatchResults } from '../components/BatchCapture';
import { BATCH_SCREENING_NOTE, formatBatchAnswer } from '../lib/batchPostProcess';
import { api, useResource } from '../lib/api';
import { fishCamera } from '../lib/camera';
import { fmtDate, fmtNum, SIGNS_LABEL } from '../lib/format';
import { HEALTH_LABELS, NEEDS_ACTION, normalizeHealth } from '../lib/labels';

function PhotoSlot({ fish, side, onDone, onBusyChange, onAnnounce, disabled }) {
  const photo = fish.photos.find((p) => p.side === side);
  const [busy, setBusy] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [err, setErr] = useState(null);
  const id = `ph-${fish.id}-${side}`;
  const useNativeCamera = fishCamera.isAvailable();

  const uploadFile = async (file) => {
    if (!file) return;
    setBusy(true);
    onBusyChange?.(true);
    onAnnounce?.(`Screening Fish ${fish.code} side ${side}…`);
    setErr(null);
    const fd = new FormData();
    fd.append('file', file);
    try {
      const r = await api.form(`/api/fish/${fish.id}/photos/${side}`, fd);
      const ph = r?.fish?.photos?.find((x) => x.side === side);
      if (ph && !ph.ok) onAnnounce?.(`Fish ${fish.code} side ${side}: retake needed. ${ph.reasons.join(' ')}`);
      else if (ph?.top) onAnnounce?.(`Fish ${fish.code} side ${side} screened: ${ph.top.cls} ${Math.round(ph.top.conf * 100)}%.`);
      else onAnnounce?.(`Fish ${fish.code} side ${side} screened.`);
      onDone(r);
    } catch (ex) {
      setErr(ex.message);
      onAnnounce?.(`Fish ${fish.code} side ${side}: upload failed. ${ex.message}`);
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
  };

  const uploadFromInput = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    await uploadFile(file);
  };

  const captureNative = async () => {
    if (busy || capturing || disabled) return;
    setCapturing(true);
    setErr(null);
    let file = null;
    try {
      file = await fishCamera.captureFishPhoto({ side, quality: 90 });
    } catch (ex) {
      setErr(ex.message || 'Camera capture failed.');
    } finally {
      setCapturing(false);
    }
    if (file) await uploadFile(file);
  };

  const previewBody = (
    <>
      {photo ? (
        <ApiImage src={photo.annotated_url || photo.url} alt={`Fish ${fish.code} side ${side}`} loading="lazy" />
      ) : (
        <span className="ph-inner"><Camera size={26} aria-hidden="true" /><span>Side {side}</span><small>Tap to take photo</small></span>
      )}
      {busy && <span className="photo-busy"><span className="photo-busy-beam" aria-hidden="true" /><Loader2 size={22} className="spin" aria-hidden="true" />Checking photo…</span>}
    </>
  );

  return (
    <div className={`photo-slot ${photo ? (photo.ok ? 'ok' : 'bad') : ''}`}>
      {useNativeCamera ? (
        <button type="button" className="photo-drop" onClick={captureNative} disabled={busy || capturing || disabled}
          aria-label={photo ? `Retake Fish ${fish.code} side ${side} photo` : `Take Fish ${fish.code} side ${side} photo`}>
          {previewBody}
        </button>
      ) : (
        <label htmlFor={id} className="photo-drop">
          <input id={id} type="file" accept="image/*" capture="environment" onChange={uploadFromInput} disabled={busy || disabled} />
          {previewBody}
        </label>
      )}
      {photo && (
        <div className="photo-meta">
          <span className="xs"><strong>Side {side}</strong>{photo.length_cm != null && ` · L ${fmtNum(photo.length_cm)} cm`}
            {photo.top && ` · ${photo.top.cls} ${Math.round(photo.top.conf * 100)}%`}</span>
          {!disabled && (
            useNativeCamera ? (
              <button type="button" className="btn sm ghost" onClick={captureNative} disabled={busy || capturing}>
                <RotateCcw size={14} aria-hidden="true" />Retake
              </button>
            ) : (
              <label htmlFor={id} className="btn sm ghost"><RotateCcw size={14} aria-hidden="true" />Retake</label>
            )
          )}
        </div>
      )}
      {err && <p className="xs tone-critical">{err}</p>}
    </div>
  );
}

// Failure reasons stored by the retired sampling-board check (legacy draft rounds). The photo just needs a retake now.
const RETIRED_BOARD_REASONS = ['Board marker missing', 'No fish outline found on the board', 'Fish outline too small', 'Fish touches the board edge'];
const photoReasons = (p) => (p.reasons.some((r) => RETIRED_BOARD_REASONS.some((x) => r.startsWith(x)))
  ? 'It was checked with an older version of the app; retake it to screen it.'
  : p.reasons.join(' '));

/** Photo-check results for both sides, spanning the full card width under the photo tiles. */
function PhotoChecks({ fish }) {
  const failed = ['A', 'B'].map((side) => fish.photos.find((p) => p.side === side)).filter((p) => p && !p.ok);
  const notes = fish.photos.filter((p) => p.ok && p.reasons.length > 0);
  if (!failed.length && !notes.length) return null;
  return (
    <div className="photo-checks">
      {failed.map((p) => (
        <div key={p.side} className="photo-fail">
          <TriangleAlert size={16} aria-hidden="true" />
          <div><strong>Side {p.side}: retake needed.</strong> {photoReasons(p)}</div>
        </div>
      ))}
      {notes.map((p) => <p key={p.side} className="xs muted">Side {p.side}: {p.reasons.join(' ')}</p>)}
    </div>
  );
}

/** Size and condition from the manual ruler and scale values (photo values only on rounds from the board era). */
function Measure({ fish }) {
  const length = fish.ruler_length_cm ?? fish.length_cm;
  const weight = fish.scale_weight_g ?? fish.est_weight_g;
  if (length == null && weight == null) return null;
  return (
    <dl className="measure">
      <div><dt>Length</dt><dd>{length != null ? `${fmtNum(length)} cm` : '—'}</dd></div>
      <div><dt>{fish.scale_weight_g == null && weight != null ? 'Est. weight' : 'Weight'}</dt>
        <dd>{weight != null ? `${fmtNum(weight, 0)} g` : '—'}</dd></div>
      <div><dt>K</dt><dd>{fmtNum(fish.k, 2)}</dd></div>
    </dl>
  );
}

const VERDICTS = {
  Healthy: {
    title: 'Healthy tilapia', tone: 'good', Icon: ShieldCheck,
    guide: 'No skin problems were seen. Keep up your usual pond care.',
  },
  'Skin erosion': {
    title: 'Skin erosion found', tone: 'critical', Icon: Eraser,
    guide: 'Look closely at this fish and its pond mates, and ask a fish health officer if more fish show it.',
  },
  'Red sores': {
    title: 'Red sores found', tone: 'critical', Icon: Droplet,
    guide: 'Separate this fish if you can, check the water, and ask a fish health officer for advice.',
  },
};

/** The single-fish answer in plain words, with how sure the check is as a bar that fills in. */
function Verdict({ cls, conf }) {
  const reduce = useReducedMotion();
  const v = VERDICTS[cls];
  if (!v) return null;
  const pct = conf != null ? Math.round(conf * 100) : null;
  return (
    <div className={`verdict tone-${v.tone}`}>
      <div className="verdict-head">
        <span className="verdict-icon" aria-hidden="true"><v.Icon size={22} /></span>
        <h3 className="verdict-title">{v.title}</h3>
      </div>
      {pct != null && (
        <div className="verdict-sure">
          <span className="verdict-sure-label">How sure: <span className="type-metric">{pct}%</span></span>
          <span className="verdict-bar" aria-hidden="true">
            <motion.span
              className="verdict-bar-fill"
              initial={reduce ? false : { scaleX: 0 }}
              animate={{ scaleX: Math.min(1, Math.max(0, conf)) }}
              transition={{ duration: 0.7, ease: EASE_OUT, delay: 0.1 }}
            />
          </span>
        </div>
      )}
      <p className="verdict-guide">{v.guide}</p>
    </div>
  );
}

function isBatchFish(f, captureMode) {
  return captureMode === 'batch' || (f.photos || []).some((p) => Boolean(p.batch));
}

function FishCapture({
  fish, onChange, onDelete, onAnnounce, onSwitchToBatch, switchingToBatch = false, highlight = false, plain = false,
}) {
  const [vals, setVals] = useState({ scale_weight_g: fish.scale_weight_g ?? '', ruler_length_cm: fish.ruler_length_cm ?? '' });
  const [busySides, setBusySides] = useState({ A: false, B: false });
  const uploading = busySides.A || busySides.B;
  const setSideBusy = (side, isBusy) =>
    setBusySides((prev) => (prev[side] === isBusy ? prev : { ...prev, [side]: isBusy }));
  const save = async (k) => {
    const v = vals[k] === '' ? null : Number(vals[k]);
    if (v === (fish[k] ?? null)) return;
    try { onChange(await api.patch(`/api/fish/${fish.id}`, { [k]: v })); } catch { /* shown on next load */ }
  };
  const manualMeta = [
    fish.scale_weight_g != null && `${fmtNum(fish.scale_weight_g, 0)} g`,
    fish.ruler_length_cm != null && `${fmtNum(fish.ruler_length_cm)} cm`,
  ].filter(Boolean).join(' · ') || 'Scale weight, ruler length';
  return (
    <Card id={`fish-${fish.id}`} className={`fish-card ${highlight ? 'is-latest' : ''}`} title={`Fish ${fish.code}`}
      actions={<ActionMenu label={`More for fish ${fish.code}`} items={[{ label: 'Remove fish', icon: Trash2, danger: true, onClick: onDelete }]} />}>
      <div className="photo-pair">
        <PhotoSlot fish={fish} side="A" onDone={(r) => onChange(r.fish)} onBusyChange={(b) => setSideBusy('A', b)} onAnnounce={onAnnounce} disabled={switchingToBatch} />
        <PhotoSlot fish={fish} side="B" onDone={(r) => onChange(r.fish)} onBusyChange={(b) => setSideBusy('B', b)} onAnnounce={onAnnounce} disabled={switchingToBatch} />
      </div>
      <PhotoChecks fish={fish} />
      {!uploading && fish.photos.some((p) => p.ok) && (
        <div className="fish-result">
          <Verdict cls={fish.cls} conf={fish.conf} />
          {/* Automatic rounds show the plain verdict only; the stored labels and reasons stay one tap away. */}
          {(!plain || !VERDICTS[fish.cls]) && (
            <div className="row wrap gap-s">
              <ClassBadge cls={fish.cls} conf={fish.conf} />
              <HealthBadge value={fish.status} />
              {fish.sides < 2 && <span className="tag warn">{fish.sides} of 2 photos</span>}
            </div>
          )}
          <Measure fish={fish} />
          {fish.reasons.length > 0 && (plain ? (
            <Disclosure card={false} className="tech-details" summary="Technical details">
              <div className="row wrap gap-s"><ClassBadge cls={fish.cls} conf={fish.conf} /><HealthBadge value={fish.status} /></div>
              <ul className="reasons">{fish.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
            </Disclosure>
          ) : <ul className="reasons">{fish.reasons.map((r) => <li key={r}>{r}</li>)}</ul>)}
        </div>
      )}
      {onSwitchToBatch && (
        <div className="row wrap gap-s mode-switch-row">
          <Button className="sm switch-pill" icon={ArrowLeftRight} busy={switchingToBatch} disabled={uploading} onClick={onSwitchToBatch}>
            Multiple fish? Count as batch
          </Button>
        </div>
      )}
      <Disclosure card={false} className="manual" summary="Add weight & length (optional)" meta={manualMeta}>
        <div className="form-grid two compact">
          <label className="field">
            <span className="label-text"><Scale size={14} aria-hidden="true" /> Scale weight (g)</span>
            <input className="input" type="number" inputMode="decimal" min="0" step="0.1" value={vals.scale_weight_g}
              onChange={(e) => setVals({ ...vals, scale_weight_g: e.target.value })} onBlur={() => save('scale_weight_g')} />
          </label>
          <label className="field">
            <span className="label-text"><Ruler size={14} aria-hidden="true" /> Ruler total length (cm)</span>
            <input className="input" type="number" inputMode="decimal" min="0" step="0.1" value={vals.ruler_length_cm}
              onChange={(e) => setVals({ ...vals, ruler_length_cm: e.target.value })} onBlur={() => save('ruler_length_cm')} />
          </label>
        </div>
      </Disclosure>
    </Card>
  );
}

function Capture({ round, reload, setRound }) {
  const navigate = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(null);
  const [announcement, setAnnouncement] = useState('');
  const replaceFish = (f) => setRound({ ...round, fish: round.fish.map((x) => (x.id === f.id ? f : x)) });

  const addFish = async () => {
    setBusy('add');
    try {
      const f = await api.post(`/api/rounds/${round.id}/fish`, {});
      setRound({ ...round, fish: [...round.fish, f] });
      setAnnouncement(`Fish ${f.code} added.`);
      // Scroll to the new fish card itself: it exists on web and on the native camera path alike.
      setTimeout(() => document.getElementById(`fish-${f.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    } finally { setBusy(null); }
  };
  const removeFish = async (f) => {
    if (!(await confirm({
      title: `Remove fish ${f.code}?`, message: `Remove fish ${f.code} and its photos?`, confirmLabel: 'Remove fish', tone: 'danger',
    }))) return;
    await api.del(`/api/fish/${f.id}`);
    reload();
  };
  const autoMode = round.capture_mode === 'auto';
  const batchMode = round.capture_mode === 'batch';
  const singleFish = round.fish.filter((f) => !isBatchFish(f, round.capture_mode));
  const batchFishCount = round.fish.length - singleFish.length;
  const batches = round.batches || [];
  const hasAnyCaptured = round.fish.length > 0 || batches.length > 0;

  const complete = async () => {
    const missing = singleFish.filter((f) => !f.photos.some((p) => p.ok)).length;
    let msg;
    if (batchMode || (autoMode && singleFish.length === 0 && batchFishCount > 0)) {
      msg = `Complete this round? The count of ${formatBatchAnswer({ fish_count: round.fish.length })} will be saved and the round can no longer be edited.`;
    } else if (missing) {
      msg = `${missing} fish have no accepted photo and will count as not screened. Complete the round anyway?`;
    } else if (autoMode && batchFishCount > 0) {
      msg = `Complete this round? The screening statuses (${singleFish.length} single fish) and batch count (${formatBatchAnswer({ fish_count: batchFishCount })}) will be saved and the round can no longer be edited.`;
    } else {
      msg = 'Complete this round? The statuses will be saved and the round can no longer be edited.';
    }
    if (!(await confirm({ title: 'Save and finish this scan?', message: msg, confirmLabel: 'Save & finish', cancelLabel: 'Keep scanning' }))) return;
    setBusy('done');
    try {
      await api.post(`/api/rounds/${round.id}/complete`);
      toast('Round completed and saved');
      await reload();
    } finally { setBusy(null); }
  };
  const discard = async () => {
    if (!(await confirm({
      title: 'Discard this scan?', message: 'Delete this draft round and all its photos?', confirmLabel: 'Discard scan', tone: 'danger',
    }))) return;
    await api.del(`/api/rounds/${round.id}`);
    navigate(`/ponds/${round.pond_id}`);
  };
  const okCount = round.fish.filter((f) => f.photos.some((p) => p.ok)).length;

  return (
    <div className="stack capture">
      <ScanSteps current={1} />
      <p className="sr-only" role="status" aria-live="polite">{announcement}</p>

      {autoMode ? (
        <AutoCapture
          round={round}
          singleFish={singleFish}
          onRound={setRound}
          onAnnounce={setAnnouncement}
          renderSingleFish={(f, extra) => (
            <FishCapture
              key={f.id}
              fish={f}
              onChange={replaceFish}
              onDelete={() => removeFish(f)}
              onAnnounce={setAnnouncement}
              highlight={extra.highlight}
              plain
              onSwitchToBatch={extra.onSwitchToBatch}
              switchingToBatch={extra.switchingToBatch}
            />
          )}
        />
      ) : batchMode ? (
        <BatchCapture round={round} onRound={setRound} onAnnounce={setAnnouncement} />
      ) : (
        <>
          <Disclosure summary="Photo tips" defaultOpen={round.fish.length === 0}>
            <p className="small">For each fish: photograph <strong>Side A</strong> and <strong>Side B</strong>, filling most of the frame with the
              whole fish. Each photo is screened for visible skin defects (skin erosion, red sores). Weight, length and K come from the scale
              weight and ruler length you enter under Add weight &amp; length.</p>
          </Disclosure>

          {round.fish.length === 0 && <p className="muted">No fish yet. Add the first sampled fish.</p>}
          <div className="fish-list">
            {round.fish.map((f) => (
              <FishCapture key={f.id} fish={f} onChange={replaceFish} onDelete={() => removeFish(f)}
                onAnnounce={setAnnouncement} />
            ))}
          </div>
        </>
      )}
      {batchMode ? (
        <section className="card batch-summary" aria-label="Round tilapia count">
          <p className="batch-answer">Round total: {formatBatchAnswer({ fish_count: round.fish.length })}</p>
          <p className="small muted">{BATCH_SCREENING_NOTE}</p>
        </section>
      ) : autoMode ? (
        <>
          {batchFishCount > 0 && (
            <section className="card batch-summary" aria-label="Round tilapia count">
              <p className="batch-answer">Batch total: {formatBatchAnswer({ fish_count: batchFishCount })}</p>
              <p className="small muted">{BATCH_SCREENING_NOTE}</p>
            </section>
          )}
          {singleFish.length > 0 && (
            <Disclosure summary="Live preview of the round statuses">
              <RoundAssessment a={round.assessment} live />
            </Disclosure>
          )}
        </>
      ) : (
        <Disclosure summary="Live preview of the round statuses">
          <RoundAssessment a={round.assessment} live />
        </Disclosure>
      )}
      <div className={`sticky-actions capture-bar ${autoMode && !hasAnyCaptured ? 'is-idle' : ''}`}>
        {(batchMode || autoMode) ? null : <Button className="primary" icon={Plus} busy={busy === 'add'} onClick={addFish}>Add fish</Button>}
        <Button className={`finish-btn ${autoMode ? 'primary' : ''}`} icon={CheckCheck} busy={busy === 'done'} onClick={complete} disabled={!hasAnyCaptured}>
          <span>Save &amp; finish</span>
          {round.fish.length > 0 && <span className="count">{autoMode ? round.fish.length : `${okCount}/${round.fish.length}`}</span>}
        </Button>
        <ActionMenu label="More round actions" placement="up"
          items={[{ label: 'Discard draft round', icon: Trash2, danger: true, onClick: discard }]} />
      </div>
    </div>
  );
}

function TechAssessment({ round, onSaved }) {
  const [v, setV] = useState({ tech_health: round.tech_health || '', tech_readiness: round.tech_readiness || '' });
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const save = async () => {
    setBusy(true);
    try {
      await api.post(`/api/rounds/${round.id}/assessment`, v);
      toast('Pond check saved');
      onSaved();
    } finally { setBusy(false); }
  };
  return (
    <Disclosure summary="Your pond check (optional)" meta={round.tech_health || round.tech_readiness ? 'Recorded' : null}>
      <p className="subtle">
        Optional verified label for comparing against the system’s status in Results &amp; accuracy.
      </p>
      <div className="form-grid two">
        <label className="field"><span className="label-text">Pond health</span>
          <select className="select" value={v.tech_health} onChange={(e) => setV({ ...v, tech_health: e.target.value })}>
            <option value="">Not checked</option>
            {HEALTH_LABELS.map((x) => <option key={x}>{x}</option>)}
          </select></label>
        <label className="field"><span className="label-text">Harvest readiness</span>
          <select className="select" value={v.tech_readiness} onChange={(e) => setV({ ...v, tech_readiness: e.target.value })}>
            <option value="">Not checked</option>
            {['Not Ready', 'Approaching', 'Ready'].map((x) => <option key={x}>{x}</option>)}
          </select></label>
      </div>
      <div><Button className="primary" busy={busy} onClick={save}>Save pond check</Button></div>
    </Disclosure>
  );
}

function TechSigns({ fish, onSaved }) {
  const [busy, setBusy] = useState(false);
  const save = async (signs) => {
    if (!signs) return;
    setBusy(true);
    try { await api.post(`/api/fish/${fish.id}/review`, { signs, note: fish.tech_note }); onSaved(); } finally { setBusy(false); }
  };
  return (
    <select className="select sm" aria-label={`Your check of fish ${fish.code}`} disabled={busy}
      value={fish.tech_signs || ''} onChange={(e) => save(e.target.value)}>
      <option value="">Not checked</option>
      {Object.entries(SIGNS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
    </select>
  );
}

function FishPhotos({ f }) {
  return (
    <div className="row gap-s">
      {f.photos.length ? f.photos.map((p) => (
        <ApiLink key={p.id} className="thumb-link" href={p.annotated_url || p.url} target="_blank" rel="noreferrer"
          aria-label={`Open fish ${f.code} side ${p.side} photo`}>
          <ApiImage className="thumb" src={p.annotated_url || p.url} alt="" loading="lazy" />
        </ApiLink>
      )) : <span className="thumb-ph" title="No photos (demo data)"><ImageOff size={16} aria-hidden="true" /></span>}
    </div>
  );
}

function FishTable({ fish, reload }) {
  return (
    <div className="table-wrap">
      <table className="data">
        <thead>
          <tr><th>Fish</th><th>Photos</th><th>Screening</th><th>Status</th><th>Your check</th><th className="num">L cm</th>
            <th className="num">Est. g</th><th className="num">Scale g</th><th className="num">Ruler cm</th><th className="num">K</th></tr>
        </thead>
        <tbody>
          {fish.map((f) => (
            <tr key={f.id} className={normalizeHealth(f.status) === NEEDS_ACTION ? 'flagged' : ''}>
              <td><strong>{f.code}</strong>{f.source === 'demo' && <DemoTag />}</td>
              <td>
                <FishPhotos f={f} />
                {f.photos.length > 0 && <span className="xs subtle">{f.sides} of 2 photos</span>}
              </td>
              <td>{f.cls ? <ClassBadge cls={f.cls} conf={f.conf} /> : <span className="subtle">—</span>}</td>
              <td><HealthBadge value={f.status} /></td>
              <td className="small"><TechSigns fish={f} onSaved={reload} /></td>
              <td className="num">{fmtNum(f.length_cm)}</td>
              <td className="num">{fmtNum(f.est_weight_g, 0)}</td>
              <td className="num">{fmtNum(f.scale_weight_g, 0)}</td>
              <td className="num">{fmtNum(f.ruler_length_cm)}</td>
              <td className="num">{fmtNum(f.k, 2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FishRow({ f, reload }) {
  return (
    <div className={`fish-row ${normalizeHealth(f.status) === NEEDS_ACTION ? 'flagged' : ''}`}>
      <div className="fish-row-head">
        <strong>{f.code}</strong>
        <HealthBadge value={f.status} />
        {f.source === 'demo' && <DemoTag />}
      </div>
      <TechSigns fish={f} onSaved={reload} />
      <details className="fish-row-more">
        <summary>Photos and measurements</summary>
        <div className="fish-row-body">
          <FishPhotos f={f} />
          {f.cls && <ClassBadge cls={f.cls} conf={f.conf} />}
          <dl className="measure">
            <div><dt>Length</dt><dd>{f.length_cm != null ? `${fmtNum(f.length_cm)} cm` : '—'}</dd></div>
            <div><dt>Est. weight</dt><dd>{f.est_weight_g != null ? `${fmtNum(f.est_weight_g, 0)} g` : '—'}</dd></div>
            <div><dt>Scale</dt><dd>{f.scale_weight_g != null ? `${fmtNum(f.scale_weight_g, 0)} g` : '—'}</dd></div>
            <div><dt>Ruler</dt><dd>{f.ruler_length_cm != null ? `${fmtNum(f.ruler_length_cm)} cm` : '—'}</dd></div>
            <div><dt>K</dt><dd>{fmtNum(f.k, 2)}</dd></div>
          </dl>
        </div>
      </details>
    </div>
  );
}

function Results({ round, reload }) {
  if (round.capture_mode === 'batch') {
    // Count-only round: tilapia count and photos, no health verdict (v1.1.0 batch rounds included).
    return (
      <div className="stack">
        <BatchResults round={round} />
      </div>
    );
  }
  const singleFish = round.fish.filter((f) => !isBatchFish(f, round.capture_mode));
  const hasBatches = (round.batches || []).length > 0;
  if (round.capture_mode === 'auto') {
    if (singleFish.length === 0 && hasBatches) {
      return (
        <div className="stack">
          <BatchResults round={round} />
        </div>
      );
    }
    return (
      <div className="stack">
        <RoundAssessment a={round.assessment} />
        {hasBatches && <BatchResults round={round} />}
        <Card
          title="Sampled fish"
          flush
          hint="Screening flags visible defects only. It does not name a disease and is not a diagnosis. Optionally record your check of any fish to compare against the system in Results & accuracy."
        >
          <ResponsiveList
            label="Sampled fish"
            items={singleFish}
            getKey={(f) => f.id}
            renderTable={() => <FishTable fish={singleFish} reload={reload} />}
            renderCard={(f) => <FishRow f={f} reload={reload} />}
            empty={<p className="card-pad muted">No single-fish photos in this round.</p>}
          />
        </Card>
        {singleFish.length > 0 && <TechAssessment round={round} onSaved={reload} />}
      </div>
    );
  }
  return (
    <div className="stack">
      <RoundAssessment a={round.assessment} />
      <Card
        title="Sampled fish"
        flush
        hint="Screening flags visible defects only. It does not name a disease and is not a diagnosis. Optionally record your check of any fish to compare against the system in Results & accuracy."
      >
        <ResponsiveList
          label="Sampled fish"
          items={round.fish}
          getKey={(f) => f.id}
          renderTable={() => <FishTable fish={round.fish} reload={reload} />}
          renderCard={(f) => <FishRow f={f} reload={reload} />}
          empty={<p className="card-pad muted">No fish in this round.</p>}
        />
      </Card>
      <TechAssessment round={round} onSaved={reload} />
    </div>
  );
}

export default function Round() {
  const { roundId } = useParams();
  const { data, error, loading, reload } = useResource(`/api/rounds/${roundId}`, { deps: [roundId] });
  const [local, setLocal] = useState(null);
  if (loading && !data) return <Loading />;
  if (error && !data) return <LoadError error={error} onRetry={reload} />;
  const round = local && local.id === data.id && local.status === data.status ? local : data;
  const doReload = async () => { setLocal(null); await reload(); };
  const setRound = (r) => setLocal(r);
  const editing = round.status === 'draft';

  const singleCount = round.fish.filter((f) => !isBatchFish(f, round.capture_mode)).length;
  const batchCount = round.fish.length - singleCount;
  let countSummary;
  if (round.capture_mode === 'batch') {
    countSummary = `Batch photo · ${formatBatchAnswer({ fish_count: round.fish.length })}`;
  } else if (round.capture_mode === 'auto' && batchCount > 0 && singleCount > 0) {
    countSummary = `${singleCount} single fish · ${formatBatchAnswer({ fish_count: batchCount })}`;
  } else if (round.capture_mode === 'auto' && batchCount > 0) {
    countSummary = formatBatchAnswer({ fish_count: batchCount });
  } else {
    countSummary = `${round.fish.length} fish`;
  }

  return (
    <div className="stack">
      <Link to={`/ponds/${round.pond_id}`} className="back-link"><ChevronLeft size={18} aria-hidden="true" />{round.pond_name}</Link>
      <div className="page-head row-between wrap">
        <div>
          <span className="eyebrow">
            Scan · {round.status === 'draft' ? 'In progress' : 'Saved'}
            {round.source === 'demo' && <DemoTag />}
          </span>
          <h1>{round.pond_name}, {fmtDate(round.sampled_at)}</h1>
          <p>{round.days_of_culture != null ? `Day ${fmtNum(round.days_of_culture, 0)} since stocking · ` : ''}{countSummary}
            {round.capture_condition ? ` · ${round.capture_condition}` : ''}{round.created_by ? ` · by ${round.created_by}` : ''}</p>
        </div>
        {!editing && (
          <div className="page-actions">
            <ApiLink
              className="btn"
              href={`/api/export/fish.csv?round_id=${round.id}`}
              download={`tilapiers-round-${round.id}.csv`}
            >
              <Download size={18} aria-hidden="true" />Export this round (CSV)
            </ApiLink>
          </div>
        )}
      </div>
      {editing
        ? <Capture round={round} reload={doReload} setRound={(r) => { setRound(r); api.get(`/api/rounds/${round.id}`).then(setLocal); }} />
        : <Results round={round} reload={doReload} />}
    </div>
  );
}
