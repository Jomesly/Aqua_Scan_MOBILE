import { useRef, useState } from 'react';
import { ArrowLeftRight, Camera, Loader2, Maximize2, Minus, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { Button, Disclosure, Notice, useToast } from './ui';
import { ApiImage } from './ApiMedia';
import { TilapiaBadge } from './Status';
import { PhotoZoom } from './PhotoZoom';
import { AnimatedNumber, PopNumber, ResultPop, ScanningOverlay, useConfirm, useObjectUrl } from './Motion';
import { api } from '../lib/api';
import { fishCamera } from '../lib/camera';
import {
  BATCH_SCREENING_NOTE, MAX_ADJUSTED_COUNT, batchReasons, effectiveBatchCount, formatBatchAdjustment, formatBatchAnswer,
} from '../lib/batchPostProcess';
import { batchTotal } from '../lib/batchTotals';
import { countsSaved, saveCount } from '../lib/countSaver';
import { playError, playScanSuccess, playShutter, playTap } from '../lib/soundFx';

const INPUT_ID = 'batch-photo-input';

/** Fish of one batch photo, in photo order (#1, #2, …), from the round as stored. */
function batchFish(round, batchId) {
  return round.fish
    .map((f) => ({ f, b: f.photos.find((p) => p.batch?.id === batchId)?.batch }))
    .filter((x) => x.b)
    .sort((x, y) => x.b.index - y.b.index);
}

const answerOf = (batch) => formatBatchAnswer(batch);

/** "12 tilapia counted" with the number counting up, or "15 tilapia" once a person has corrected the AI's count. */
export function CountAnswer({ count, adjusted = false, className = 'batch-answer' }) {
  const n = Math.max(0, Math.trunc(Number(count) || 0));
  const rest = adjusted ? ' tilapia' : formatBatchAnswer({ fish_count: n }).replace(/^\d+/, '');
  return <p className={className}><AnimatedNumber value={n} />{rest}</p>;
}

/**
 * The farmer's correction of one batch count. The new number shows at once; the AI's own count is never changed.
 * `shown` is the batch as it should look right now.
 */
function useAdjust(roundId, batch, onRound, onAnnounce) {
  const [draft, setDraft] = useState(undefined);
  const [error, setError] = useState(null);
  const listening = useRef(false);
  const latest = useRef(null);
  const toast = useToast();
  const shown = draft === undefined ? batch : { ...batch, adjusted_count: draft };
  const adjust = async (count) => {
    const value = count === batch.fish_count ? null : count;
    latest.current = value;
    setDraft(value);
    setError(null);
    playTap();
    onAnnounce?.(`${count} tilapia`);
    const saved = saveCount(`${roundId}/${batch.id}`, value, (adjusted) => (
      api.patch(`/api/rounds/${roundId}/batches/${batch.id}`, { adjusted_count: adjusted })
    ));
    if (listening.current) return; // the first tap reports for all of them
    listening.current = true;
    try {
      onRound(await saved);
      // One capsule for a run of taps, and only once the number is stored. The page has announced it already.
      const reset = latest.current === null;
      toast(reset ? 'Reset to AI count' : `Count updated to ${latest.current}`, { key: 'count', quiet: true, icon: reset ? RotateCcw : null });
    } catch (ex) {
      const message = `The count was not saved. ${ex.message}`;
      setError(message);
      playError();
      onAnnounce?.(message);
      // An earlier tap may have been saved: show what is stored.
      await api.get(`/api/rounds/${roundId}`).then(onRound, () => {});
    } finally {
      listening.current = false;
      setDraft(undefined);
    }
  };
  return { shown, adjust, error };
}

/** − 15 + for fish the photo hides. Reset goes back to the AI's count. */
function CountStepper({ batch, count, onAdjust, disabled }) {
  const groupRef = useRef(null);
  return (
    <div className="count-row">
      {count !== batch.fish_count ? (
        <button type="button" className="btn ghost sm count-reset" disabled={disabled} aria-label={`Reset to the AI count, ${batch.fish_count}`}
          onClick={() => { onAdjust(batch.fish_count); groupRef.current?.focus({ preventScroll: true }); }}>Reset</button>
      ) : <span className="count-label" aria-hidden="true">Correct the count</span>}
      <div className="stepper" role="group" aria-label={`Correct the count of batch ${batch.n}`} tabIndex={-1} ref={groupRef}>
        <button type="button" aria-label="One fish less" disabled={disabled || count <= 0} onClick={() => onAdjust(count - 1)}>
          <Minus size={22} aria-hidden="true" />
        </button>
        <span className="stepper-count"><PopNumber value={count} /></span>
        <button type="button" aria-label="One fish more" disabled={disabled || count >= MAX_ADJUSTED_COUNT} onClick={() => onAdjust(count + 1)}>
          <Plus size={22} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

/**
 * One batch photo: "N tilapia counted", the annotated photo and the numbered list (#1 · Tilapia · 87%).
 * `onRound`, `onDelete` and `onSwitchToSingle` are optional: a completed round shows the same view read-only.
 */
export function BatchResult({
  round, batch, latest, highlight = false, pop = highlight, onRound, onAnnounce, onDelete, deleting, onSwitchToSingle, switching,
}) {
  const [zoomFrom, setZoomFrom] = useState(null);
  const photoRef = useRef(null);
  const { shown, adjust, error } = useAdjust(round.id, batch, onRound, onAnnounce);
  const count = effectiveBatchCount(shown);
  const adjustment = formatBatchAdjustment(shown);
  const alt = `Batch photo ${batch.n}: ${adjustment ? `${count} tilapia. ${adjustment}` : answerOf(batch)}`;
  const closeZoom = () => {
    setZoomFrom(null);
    photoRef.current?.focus({ preventScroll: true });
  };
  const fish = batchFish(round, batch.id);
  const notes = batchReasons(batch.reasons);
  return (
    <ResultPop when={pop} id={`batch-${batch.id}`} className={`batch-result ${highlight ? 'is-latest' : ''}`}>
      <div className="batch-head">
        <CountAnswer count={count} adjusted={adjustment !== null} className={`batch-answer ${latest ? 'lg' : ''}`} />
        {/* The line is always there while the count can change, so the buttons below stay under the thumb. */}
        {adjustment || onRound ? <p className="batch-sub">{adjustment || 'Some fish hidden? Correct the count below.'}</p> : null}
      </div>
      {batch.annotated_url ? (
        <>
          <button type="button" className="batch-photo-btn" aria-haspopup="dialog" title="Tap to see the photo larger" ref={photoRef}
            onClick={(e) => setZoomFrom(e.currentTarget.getBoundingClientRect())}>
            <ApiImage className="batch-photo" src={batch.annotated_url} alt={alt} loading="lazy" />
            <span className="batch-photo-hint" aria-hidden="true"><Maximize2 size={14} />Larger</span>
          </button>
          <PhotoZoom src={batch.annotated_url} alt={alt} origin={zoomFrom} onClose={closeZoom} />
        </>
      ) : null}
      {onRound ? <CountStepper batch={batch} count={count} onAdjust={adjust} disabled={Boolean(deleting || switching)} /> : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      {notes.length ? <p className="xs muted">{notes.join(' ')}</p> : null}
      {fish.length ? (
        <Disclosure summary={`Fish list (${fish.length})`} card={false} className="batch-list">
          <ol className="batch-fish">
            {fish.map(({ f, b }) => (
              <li key={f.id}>
                <span className="batch-num">#{b.index}</span>
                <TilapiaBadge conf={b.seg_conf} />
              </li>
            ))}
          </ol>
        </Disclosure>
      ) : null}
      {(onDelete || onSwitchToSingle) ? (
        <div className="row wrap gap-s mode-switch-row">
          {onSwitchToSingle ? (
            <Button className="sm switch-pill" icon={ArrowLeftRight} busy={switching} disabled={deleting}
              onClick={() => onSwitchToSingle(batch)}>
              Only 1 fish? Check health
            </Button>
          ) : null}
          {onDelete ? (
            <Button className="sm ghost destructive" icon={Trash2} busy={deleting} disabled={switching}
              onClick={() => onDelete(batch)}>
              Delete batch {batch.n}
            </Button>
          ) : null}
        </div>
      ) : null}
    </ResultPop>
  );
}

/** Every batch photo of a round, newest first, read-only (completed rounds). */
export function BatchResults({ round }) {
  const batches = [...(round.batches || [])].reverse();
  const adjusted = batches.some((b) => formatBatchAdjustment(b) !== null);
  return (
    <section className="card batch-capture" data-mood={batchTotal(round) > 0 ? 'good' : undefined} aria-labelledby="batch-results-title">
      <h2 id="batch-results-title">Batch photos</h2>
      {batches.length > 1 && <CountAnswer count={batchTotal(round)} adjusted={adjusted} className="batch-answer lg" />}
      {batches.length ? batches.map((b, i) => (
        <BatchResult key={b.id} round={round} batch={b} latest={batches.length === 1 && i === 0} />
      )) : <p className="muted">No batch photos in this scan.</p>}
      <p className="group-foot">{BATCH_SCREENING_NOTE}</p>
    </section>
  );
}

/**
 * Batch photo mode: one photo of many tilapia. Every fish is identified, counted, outlined and numbered.
 * No lesion screening here: that is Single fish mode.
 */
export default function BatchCapture({ round, onRound, onAnnounce }) {
  const confirm = useConfirm();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(null);
  const previewUrl = useObjectUrl(pending);
  const [deleting, setDeleting] = useState(null);
  const [err, setErr] = useState(null);
  const useNativeCamera = fishCamera.isAvailable();
  const batches = round.batches || [];
  const latest = batches.at(-1);
  const earlier = batches.slice(0, -1).reverse();

  const upload = async (file) => {
    if (!file) return;
    setBusy(true);
    setPending(typeof Blob !== 'undefined' && file instanceof Blob ? file : null);
    setErr(null);
    onAnnounce?.('Counting tilapia…');
    const fd = new FormData();
    fd.append('file', file);
    try {
      const r = await api.form(`/api/rounds/${round.id}/batch-photo`, fd);
      onRound(r.round);
      onAnnounce?.(r.batch.fish_count ? answerOf(r.batch) : (r.batch.reasons?.[0] || 'No fish found.'));
      if (r.batch.fish_count) {
        toast(answerOf(r.batch), { quiet: true });
        playScanSuccess('batch');
      } else {
        setErr(r.batch.reasons?.join(' ') || 'No fish found in that photo.');
        playError();
      }
    } catch (ex) {
      setErr(ex.message);
      onAnnounce?.(`Batch photo failed. ${ex.message}`);
      playError();
    } finally {
      setBusy(false);
      setPending(null);
    }
  };

  const captureNative = async () => {
    if (busy) return;
    setErr(null);
    playShutter();
    let file = null;
    try {
      file = await fishCamera.captureFishPhoto({ side: 'A', quality: 90, header: 'Batch photo' });
    } catch (ex) {
      setErr(ex.message || 'Camera capture failed.');
    }
    await upload(file);
  };

  const fromInput = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    await upload(file);
  };

  const remove = async (batch) => {
    const ok = await confirm({
      title: `Delete batch ${batch.n}?`,
      message: `Delete batch ${batch.n} and its ${effectiveBatchCount(batch)} fish?`,
      confirmLabel: 'Delete batch',
      tone: 'danger',
    });
    if (!ok) return;
    setDeleting(batch.id);
    try {
      await countsSaved();
      onRound(await api.del(`/api/rounds/${round.id}/batches/${batch.id}`));
    } catch (ex) {
      setErr(ex.message);
    } finally {
      setDeleting(null);
    }
  };

  const label = latest ? 'Take another batch photo' : 'Take batch photo';
  return (
    <section className="card batch-capture" aria-labelledby="batch-title">
      <h2 id="batch-title">Batch capture</h2>
      <p className="small muted">Lay the fish side by side on a plain surface, not touching, and photograph them all at once.
        Each tilapia is identified, counted, outlined and numbered. Visual lesion screening runs automatically on single-fish photos in new rounds.</p>
      {useNativeCamera ? (
        <Button className="primary batch-take" icon={Camera} busy={busy} onClick={captureNative}>{label}</Button>
      ) : (
        <label htmlFor={INPUT_ID} className={`btn primary batch-take ${busy ? 'is-busy' : ''}`} aria-disabled={busy || undefined}>
          <input id={INPUT_ID} className="sr-only" type="file" accept="image/*" capture="environment" onClick={() => playShutter()} onChange={fromInput}
            disabled={busy} />
          {busy ? <Loader2 size={18} className="spin" aria-hidden="true" /> : <Camera size={18} aria-hidden="true" />}
          {label}
        </label>
      )}
      {busy ? <ScanningOverlay src={previewUrl} label="Counting tilapia…" /> : null}
      {err ? <Notice kind="error">{err}</Notice> : null}
      {latest ? (
        <BatchResult round={round} batch={latest} latest onRound={onRound} onAnnounce={onAnnounce} onDelete={remove}
          deleting={deleting === latest.id} />
      ) : null}
      {earlier.length ? (
        <Disclosure summary={`Earlier batch photos (${earlier.length})`} card={false}>
          <div className="stack">
            {earlier.map((b) => (
              <BatchResult key={b.id} round={round} batch={b} latest={false} onRound={onRound} onAnnounce={onAnnounce}
                onDelete={remove} deleting={deleting === b.id} />
            ))}
          </div>
        </Disclosure>
      ) : null}
    </section>
  );
}
