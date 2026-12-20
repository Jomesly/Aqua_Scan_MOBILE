import { useState } from 'react';
import { ArrowLeftRight, Camera, Loader2, Trash2 } from 'lucide-react';
import { Button, Disclosure, Notice } from './ui';
import { ApiImage } from './ApiMedia';
import { TilapiaBadge } from './Status';
import { api } from '../lib/api';
import { fishCamera } from '../lib/camera';
import { BATCH_SCREENING_NOTE, batchReasons, formatBatchAnswer } from '../lib/batchPostProcess';

const INPUT_ID = 'batch-photo-input';

/** Fish of one batch photo, in photo order (#1, #2, …), from the round as stored. */
function batchFish(round, batchId) {
  return round.fish
    .map((f) => ({ f, b: f.photos.find((p) => p.batch?.id === batchId)?.batch }))
    .filter((x) => x.b)
    .sort((x, y) => x.b.index - y.b.index);
}

const answerOf = (batch) => formatBatchAnswer(batch);

/**
 * One batch photo: "N tilapia counted", the annotated photo and the numbered list (#1 · Tilapia · 87%).
 * `onDelete` and `onSwitchToSingle` are optional: a completed round shows the same view read-only.
 */
export function BatchResult({
  round, batch, latest, highlight = false, onDelete, deleting, onSwitchToSingle, switching,
}) {
  const fish = batchFish(round, batch.id);
  const notes = batchReasons(batch.reasons);
  return (
    <div id={`batch-${batch.id}`} className={`batch-result ${highlight ? 'is-latest' : ''}`}>
      <p className={`batch-answer ${latest ? 'lg' : ''}`}>{answerOf(batch)}</p>
      {batch.annotated_url ? (
        <ApiImage className="batch-photo" src={batch.annotated_url} alt={`Batch photo ${batch.n}: ${answerOf(batch)}`}
          loading="lazy" />
      ) : null}
      {notes.length ? <p className="xs muted">{notes.join(' ')}</p> : null}
      {fish.length ? (
        <Disclosure summary={`Fish list (${fish.length})`} defaultOpen={latest} card={false} className="batch-list">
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
            <Button className="sm ghost" icon={ArrowLeftRight} busy={switching} disabled={deleting}
              onClick={() => onSwitchToSingle(batch)}>
              Only 1 fish? Screen for lesions
            </Button>
          ) : null}
          {onDelete ? (
            <Button className="sm ghost" icon={Trash2} busy={deleting} disabled={switching}
              onClick={() => onDelete(batch)}>
              Delete batch {batch.n}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Every batch photo of a round, newest first, read-only (completed rounds). */
export function BatchResults({ round }) {
  const batches = [...(round.batches || [])].reverse();
  const total = batches.reduce((n, b) => n + (Number(b.fish_count) || 0), 0);
  return (
    <section className="card batch-capture" aria-labelledby="batch-results-title">
      <h2 id="batch-results-title">Batch photos</h2>
      <p className="batch-answer lg">{formatBatchAnswer({ fish_count: total })}</p>
      <p className="small muted">{BATCH_SCREENING_NOTE}</p>
      {batches.length ? batches.map((b, i) => (
        <BatchResult key={b.id} round={round} batch={b} latest={i === 0} />
      )) : <p className="muted">No batch photos in this round.</p>}
    </section>
  );
}

/**
 * Batch photo mode: one photo of many tilapia. Every fish is identified, counted, outlined and numbered.
 * No lesion screening here: that is Single fish mode.
 */
export default function BatchCapture({ round, onRound, onAnnounce }) {
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(null);
  const [err, setErr] = useState(null);
  const useNativeCamera = fishCamera.isAvailable();
  const batches = round.batches || [];
  const latest = batches.at(-1);
  const earlier = batches.slice(0, -1).reverse();

  const upload = async (file) => {
    if (!file) return;
    setBusy(true);
    setErr(null);
    onAnnounce?.('Counting tilapia…');
    const fd = new FormData();
    fd.append('file', file);
    try {
      const r = await api.form(`/api/rounds/${round.id}/batch-photo`, fd);
      onRound(r.round);
      onAnnounce?.(r.batch.fish_count ? answerOf(r.batch) : (r.batch.reasons?.[0] || 'No fish found.'));
      if (!r.batch.fish_count) setErr(r.batch.reasons?.join(' ') || 'No fish found in that photo.');
    } catch (ex) {
      setErr(ex.message);
      onAnnounce?.(`Batch photo failed. ${ex.message}`);
    } finally {
      setBusy(false);
    }
  };

  const captureNative = async () => {
    if (busy) return;
    setErr(null);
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
    if (!window.confirm(`Delete batch ${batch.n} and its ${batch.fish_count} fish?`)) return;
    setDeleting(batch.id);
    try {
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
          <input id={INPUT_ID} className="sr-only" type="file" accept="image/*" capture="environment" onChange={fromInput}
            disabled={busy} />
          {busy ? <Loader2 size={18} className="spin" aria-hidden="true" /> : <Camera size={18} aria-hidden="true" />}
          {label}
        </label>
      )}
      {busy ? <p className="small muted" role="status">Counting tilapia…</p> : null}
      {err ? <Notice kind="error">{err}</Notice> : null}
      {latest ? (
        <BatchResult round={round} batch={latest} latest onDelete={remove} deleting={deleting === latest.id} />
      ) : null}
      {earlier.length ? (
        <Disclosure summary={`Earlier batch photos (${earlier.length})`} card={false}>
          <div className="stack">
            {earlier.map((b) => (
              <BatchResult key={b.id} round={round} batch={b} latest={false} onDelete={remove}
                deleting={deleting === b.id} />
            ))}
          </div>
        </Disclosure>
      ) : null}
    </section>
  );
}
