import { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeftRight, Camera, CheckCheck, ChevronRight, Download, Droplet, Eraser, ImageOff, Loader2, Plus, RotateCcw,
  Ruler, Scale, ShieldCheck, Trash2, TriangleAlert,
} from 'lucide-react';
import {
  ActionMenu, BackLink, Button, Card, Disclosure, DrawnCheck, LoadError, Loading, ResponsiveList, useIsNarrow, useToast,
} from '../components/ui';
import { AmbientWash, useConfirm } from '../components/Motion';
import { ApiImage, ApiLink } from '../components/ApiMedia';
import { ClassBadge, DemoTag, HealthBadge, plainHealth } from '../components/Status';
import { RoundAssessment } from '../components/Assessment';
import AutoCapture from '../components/AutoCapture';
import BatchCapture, { BatchResults } from '../components/BatchCapture';
import { BATCH_SCREENING_NOTE, formatBatchAnswer } from '../lib/batchPostProcess';
import { batchTotal } from '../lib/batchTotals';
import { countsSaved } from '../lib/countSaver';
import { slideBelow, toggleDetails } from '../lib/slide';
import { api, useResource } from '../lib/api';
import { fishCamera } from '../lib/camera';
import { fmtDate, fmtNum, SIGNS_LABEL } from '../lib/format';
import { HEALTH_LABELS, NEEDS_ACTION, VERDICT_TITLES, normalizeHealth } from '../lib/labels';
import { moodOf, scanMood } from '../lib/pondStatus';
import { playComplete, playError, playScanSuccess, playShutter } from '../lib/soundFx';

/** One photo of a fish. `slim`: side B of an automatic scan, a quiet row until it has a photo. */
function PhotoSlot({ fish, side, onDone, onBusyChange, onAnnounce, disabled, slim = false, plain = false }) {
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
      if (ph?.ok && ph.top) playScanSuccess(ph.top.cls === 'Healthy' ? 'good' : 'alert');
      else playError();
    } catch (ex) {
      setErr(ex.message);
      onAnnounce?.(`Fish ${fish.code} side ${side}: upload failed. ${ex.message}`);
      playError();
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
    playShutter();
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
        <span className="ph-inner"><Camera size={26} aria-hidden="true" /><span>{slim ? 'Add the other side' : `Side ${side}`}</span><small>{slim ? 'Optional' : 'Tap to take photo'}</small></span>
      )}
      {busy && <span className="photo-busy"><span className="photo-busy-beam" aria-hidden="true" /><Loader2 size={22} className="spin" aria-hidden="true" />Checking photo…</span>}
    </>
  );

  return (
    <div className={`photo-slot ${photo ? (photo.ok ? 'ok' : 'bad') : ''} ${slim && !photo ? 'is-slim' : ''}`}>
      {useNativeCamera ? (
        <button type="button" className="photo-drop" onClick={captureNative} disabled={busy || capturing || disabled}
          aria-label={photo ? `Retake Fish ${fish.code} side ${side} photo` : `Take Fish ${fish.code} side ${side} photo`}>
          {previewBody}
        </button>
      ) : (
        <label htmlFor={id} className="photo-drop">
          <input id={id} type="file" accept="image/*" capture="environment" onClick={() => playShutter()} onChange={uploadFromInput} disabled={busy || disabled} />
          {previewBody}
        </label>
      )}
      {photo && (
        <div className="photo-meta">
          <span className="xs"><strong>Side {side}</strong>{photo.length_cm != null && ` · L ${fmtNum(photo.length_cm)} cm`}
            {!plain && photo.top && ` · ${photo.top.cls} ${Math.round(photo.top.conf * 100)}%`}</span>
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
    title: VERDICT_TITLES.Healthy, tone: 'good', Icon: ShieldCheck,
    guide: 'No skin problems were seen. Keep up your usual pond care.',
  },
  'Skin erosion': {
    title: VERDICT_TITLES['Skin erosion'], tone: 'critical', Icon: Eraser,
    guide: 'Look closely at this fish and its pond mates, and ask a fish health officer if more fish show it.',
  },
  'Red sores': {
    title: VERDICT_TITLES['Red sores'], tone: 'critical', Icon: Droplet,
    guide: 'Separate this fish if you can, check the water, and ask a fish health officer for advice.',
  },
};

/** The single-fish answer in plain words: what it is, how sure, what to do. */
function Verdict({ cls, conf }) {
  const v = VERDICTS[cls];
  if (!v) return null;
  return (
    <div className={`verdict tone-${v.tone}`}>
      <h3 className="verdict-title"><v.Icon size={28} aria-hidden="true" />{v.title}</h3>
      {conf != null && <p className="verdict-sure">{Math.round(conf * 100)}% sure</p>}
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
  const hasSideB = fish.photos.some((p) => p.side === 'B');
  const slot = (side) => (
    <PhotoSlot key={side} fish={fish} side={side} slim={plain && side === 'B'} plain={plain} onDone={(r) => onChange(r.fish)}
      onBusyChange={(b) => setSideBusy(side, b)} onAnnounce={onAnnounce} disabled={switchingToBatch} />
  );
  return (
    <Card id={`fish-${fish.id}`} mood={plain && highlight ? moodOf(fish.status) : null} className={`fish-card ${plain ? 'is-plain' : ''} ${highlight ? 'is-latest' : ''}`} title={`Fish ${fish.code}`}
      actions={<ActionMenu label={`More for fish ${fish.code}`} items={[{ label: 'Remove fish', icon: Trash2, danger: true, onClick: onDelete }]} />}>
      <div className="photo-pair">
        {slot('A')}
        {(!plain || hasSideB) && slot('B')}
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
      {plain && !hasSideB && slot('B')}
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

function Capture({ round, reload, setRound, onSaved }) {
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
  const batches = round.batches || [];
  const hasBatchFish = round.fish.length > singleFish.length;
  const batchFishCount = batchTotal(round);
  const hasAnyCaptured = round.fish.length > 0 || batches.length > 0;

  const complete = async () => {
    let counted = batchFishCount;
    if (batches.length) {
      // A − / + tap may still be on its way. Ask about, and save, the number the farmer sees.
      if (!(await countsSaved())) return;
      counted = batchTotal(await api.get(`/api/rounds/${round.id}`).catch(() => round));
    }
    const missing = singleFish.filter((f) => !f.photos.some((p) => p.ok)).length;
    let msg;
    if (batchMode || (autoMode && singleFish.length === 0 && hasBatchFish)) {
      msg = `${formatBatchAnswer({ fish_count: counted })}. You cannot edit the scan after saving.`;
    } else if (missing) {
      msg = `${missing} fish have no accepted photo and will count as not checked. You cannot edit the scan after saving.`;
    } else if (autoMode && hasBatchFish) {
      msg = `This saves the health results (${singleFish.length} single fish) and batch count (${formatBatchAnswer({ fish_count: counted })}). You cannot edit the scan after saving.`;
    } else {
      msg = 'You cannot edit the scan after saving.';
    }
    if (!(await confirm({ title: 'Save & finish this scan?', message: msg, confirmLabel: 'Save & finish', cancelLabel: 'Keep scanning' }))) return;
    setBusy('done');
    try {
      await api.post(`/api/rounds/${round.id}/complete`);
    } catch (ex) {
      toast(`Not saved. ${ex.message}`, { tone: 'alert' });
      playError();
      setBusy(null);
      return;
    }
    toast('Scan saved');
    playComplete();
    onSaved();
    try {
      await reload();
      window.scrollTo({ top: 0 }); // the result starts at the top
    } finally { setBusy(null); }
  };
  const discard = async () => {
    if (!(await confirm({
      title: 'Discard this scan?', message: 'This deletes the scan and all its photos.', confirmLabel: 'Discard scan', tone: 'danger',
    }))) return;
    await api.del(`/api/rounds/${round.id}`);
    navigate(`/ponds/${round.pond_id}`);
  };
  // One job on this screen: the tab bar steps aside until the scan is saved (phones only, app-ios.css).
  useLayoutEffect(() => {
    document.body.classList.add('is-scanning');
    return () => document.body.classList.remove('is-scanning');
  }, []);
  const okCount = round.fish.filter((f) => f.photos.some((p) => p.ok)).length;

  return (
    <div className="stack capture">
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
          <p className="batch-answer">Scan total: {formatBatchAnswer({ fish_count: batchFishCount })}</p>
          <p className="small muted">{BATCH_SCREENING_NOTE}</p>
        </section>
      ) : autoMode ? (
        <>
          {hasBatchFish && (
            // With one batch photo the card above already says it.
            <section className={`card batch-summary ${batches.length > 1 ? '' : 'sr-only'}`} aria-label="Round tilapia count">
              <p className="batch-answer">Batch total: {formatBatchAnswer({ fish_count: batchFishCount })}</p>
              <p className="small muted">{BATCH_SCREENING_NOTE}</p>
            </section>
          )}
          {singleFish.length > 1 && (
            <Disclosure summary="Pond result so far">
              <RoundAssessment a={round.assessment} live />
            </Disclosure>
          )}
        </>
      ) : (
        <Disclosure summary="Pond result so far">
          <RoundAssessment a={round.assessment} live />
        </Disclosure>
      )}
      <div className={`sticky-actions capture-bar ${autoMode && !hasAnyCaptured ? 'is-idle' : ''}`}>
        {(batchMode || autoMode) ? null : <Button className="primary" icon={Plus} busy={busy === 'add'} onClick={addFish}>Add fish</Button>}
        <Button className={`finish-btn ${autoMode ? 'primary' : ''}`} icon={CheckCheck} busy={busy === 'done'} onClick={complete} disabled={!hasAnyCaptured}>
          <span>Save &amp; finish</span>
          {round.fish.length > 0 && <span className="count">{autoMode || batchMode ? singleFish.length + batchFishCount : `${okCount}/${round.fish.length}`}</span>}
        </Button>
        <ActionMenu label="More round actions" placement="up"
          items={[{ label: 'Discard this scan', icon: Trash2, danger: true, onClick: discard }]} />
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
    } catch (ex) {
      toast(`Not saved. ${ex.message}`, { tone: 'alert' });
      playError();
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
            {HEALTH_LABELS.map((x) => <option key={x} value={x}>{plainHealth(x).label}</option>)}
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

const has = (v) => v !== null && v !== undefined;

function FishRow({ f, reload }) {
  const figures = [
    ['Length', has(f.length_cm) && `${fmtNum(f.length_cm)} cm`],
    ['Estimated weight', has(f.est_weight_g) && `${fmtNum(f.est_weight_g, 0)} g`],
    ['Scale weight', has(f.scale_weight_g) && `${fmtNum(f.scale_weight_g, 0)} g`],
    ['Ruler length', has(f.ruler_length_cm) && `${fmtNum(f.ruler_length_cm)} cm`],
    ['K', has(f.k) && fmtNum(f.k, 2)],
  ].filter(([, v]) => v);
  return (
    <details className="fish-row">
      <summary onClick={toggleDetails}>
        <strong>{f.code}</strong>
        <HealthBadge value={f.status} />
        <ChevronRight size={20} className="row-chev" aria-hidden="true" />
      </summary>
      <div className="fish-row-body">
        {f.photos.length > 0 && <FishPhotos f={f} />}
        <dl className="kv">
          {f.cls && <div><dt>Photo check</dt><dd><ClassBadge cls={f.cls} conf={f.conf} /></dd></div>}
          {figures.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          <div><dt>Your check</dt><dd><TechSigns fish={f} onSaved={reload} /></dd></div>
        </dl>
      </div>
    </details>
  );
}

const FEW = 4;

/** Phones: fish that need a look first, the rest behind one button. Wider screens: the full table. */
function SampledFish({ fish, reload, empty }) {
  const narrow = useIsNarrow();
  const [all, setAll] = useState(false);
  const flagged = fish.filter((f) => ['Watch', NEEDS_ACTION].includes(normalizeHealth(f.status)));
  const short = narrow && !all && fish.length > FEW;
  const shown = short ? flagged : fish;
  const listRef = useRef(null);
  const toggleAll = () => {
    const rows = () => [...(listRef.current?.querySelectorAll('.rlist-item') || [])];
    const before = new Set(rows());
    slideBelow(listRef.current, () => flushSync(() => setAll((v) => !v)), () => rows().filter((el) => !before.has(el)));
  };
  return (
    <>
      <Card title="Sampled fish" flush>
        <div id="sampled-fish" ref={listRef}>
          {short && flagged.length === 0 && <p className="card-pad muted">No fish need care.</p>}
          <ResponsiveList
            label="Sampled fish"
            items={shown}
            getKey={(f) => f.id}
            renderTable={() => <FishTable fish={fish} reload={reload} />}
            renderCard={(f) => <FishRow f={f} reload={reload} />}
            empty={fish.length ? null : <p className="card-pad muted">{empty}</p>}
          />
        </div>
        {narrow && fish.length > FEW && (
          <button type="button" className="row-button" aria-expanded={all} aria-controls="sampled-fish" onClick={toggleAll}>
            {all ? 'Show fewer' : `See all ${fish.length} fish`}
          </button>
        )}
      </Card>
      <p className="group-foot">The photo check finds visible skin problems only. It is not a diagnosis.</p>
    </>
  );
}

function Results({ round, reload }) {
  const hasBatches = (round.batches || []).length > 0;
  const fish = round.fish.filter((f) => !isBatchFish(f, round.capture_mode));
  // Count-only scans show the tilapia count and photos, never a health verdict (v1.1.0 batch rounds included).
  if (round.capture_mode === 'batch' || (round.capture_mode === 'auto' && fish.length === 0 && hasBatches)) {
    return <BatchResults round={round} />;
  }
  return (
    <>
      <RoundAssessment a={round.assessment} />
      {hasBatches && <BatchResults round={round} />}
      <SampledFish fish={fish} reload={reload} empty={round.capture_mode === 'auto' ? 'No single-fish photos in this scan.' : 'No fish in this scan.'} />
      {(fish.length > 0 || round.capture_mode !== 'auto') && <TechAssessment round={round} onSaved={reload} />}
    </>
  );
}

export default function Round() {
  const { roundId } = useParams();
  const { data, error, loading, reload } = useResource(`/api/rounds/${roundId}`, { deps: [roundId] });
  const [local, setLocal] = useState(null);
  const [justSaved, setJustSaved] = useState(false);
  const asked = useRef(0);
  if (loading && !data) return <Loading />;
  if (error && !data) return <LoadError error={error} onRetry={reload} />;
  const round = local && local.id === data.id && local.status === data.status ? local : data;
  const doReload = async () => { asked.current += 1; setLocal(null); await reload(); };
  // Show the answer at once, then re-read the round. Only the newest read counts: after quick taps an older one can land late.
  const setRound = (r) => {
    asked.current += 1;
    const mine = asked.current;
    setLocal(r);
    api.get(`/api/rounds/${r.id}`).then((fresh) => { if (mine === asked.current) setLocal(fresh); }, () => {});
  };
  const editing = round.status === 'draft';

  const singles = round.fish.filter((f) => !isBatchFish(f, round.capture_mode));
  const singleCount = singles.length;
  const batchCount = batchTotal(round);
  const hasBatchFish = round.fish.length > singleCount;
  let countSummary;
  if (round.capture_mode === 'batch') {
    countSummary = formatBatchAnswer({ fish_count: batchCount });
  } else if (round.capture_mode === 'auto' && hasBatchFish && singleCount > 0) {
    countSummary = `${singleCount} checked, ${formatBatchAnswer({ fish_count: batchCount })}`;
  } else if (round.capture_mode === 'auto' && hasBatchFish) {
    countSummary = formatBatchAnswer({ fish_count: batchCount });
  } else {
    countSummary = `${round.fish.length} fish`;
  }

  return (
    <div className="stack">
      <AmbientWash mood={scanMood(round, singles)} />
      <BackLink to={`/ponds/${round.pond_id}`}>{round.pond_name}</BackLink>
      <div className="page-head is-detail">
        <h1>{editing ? 'New scan' : 'Scan result'}{!editing && justSaved && <DrawnCheck size={26} className="head-check" />}</h1>
        <p>{round.pond_name}, {fmtDate(round.sampled_at)}{round.source === 'demo' && <DemoTag />}</p>
      </div>
      {editing
        ? <Capture round={round} reload={doReload} setRound={setRound} onSaved={() => setJustSaved(true)} />
        : <Results round={round} reload={doReload} />}
      {!editing && (
        <dl className="kv group round-facts">
          <div><dt>Fish</dt><dd>{countSummary}</dd></div>
          {round.days_of_culture != null && <div><dt>Days since stocking</dt><dd>{fmtNum(round.days_of_culture, 0)}</dd></div>}
          {round.capture_condition && <div><dt>Lighting</dt><dd className="sentence">{round.capture_condition}</dd></div>}
          {round.created_by && <div><dt>Saved by</dt><dd>{round.created_by}</dd></div>}
        </dl>
      )}
      {!editing && (
        <ApiLink className="btn cta" href={`/api/export/fish.csv?round_id=${round.id}`} download={`tilapiers-round-${round.id}.csv`}
          doneMessage="Scan exported">
          <Download size={20} aria-hidden="true" />Export this scan (CSV)
        </ApiLink>
      )}
    </div>
  );
}
