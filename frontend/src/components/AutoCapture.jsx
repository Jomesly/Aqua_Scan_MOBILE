import { useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { Camera, Fish, Loader2, Users } from 'lucide-react';
import { Button, Card, Notice } from './ui';
import { BatchResult } from './BatchCapture';
import { ScanningOverlay, useConfirm, useObjectUrl } from './Motion';
import { api } from '../lib/api';
import { fishCamera } from '../lib/camera';
import { formatBatchAnswer } from '../lib/batchPostProcess';

const INPUT_ID = 'auto-photo-input';

function singleAnnouncement(fish) {
  const sideA = fish?.photos?.find((p) => p.side === 'A');
  const top = sideA?.top || (fish?.cls && fish?.conf != null ? { cls: fish.cls, conf: fish.conf } : null);
  if (top) {
    return `Detected single fish: ${top.cls} ${Math.round(top.conf * 100)}%`;
  }
  return `Detected single fish (${fish?.code || 'new fish'})`;
}

/** Four aqua corners that breathe gently: "aim here". Decorative only. */
function Viewfinder() {
  const reduce = useReducedMotion();
  return (
    <div className="viewfinder" aria-hidden="true">
      {['tl', 'tr', 'bl', 'br'].map((c) => (
        <motion.span
          key={c}
          className={`vf-corner vf-${c}`}
          initial={reduce ? false : { scale: 1.25, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ type: 'spring', stiffness: 260, damping: 18, delay: 0.1 }}
        />
      ))}
      <span className="vf-center"><Camera size={30} /></span>
    </div>
  );
}

/**
 * Automatic Single-Fish vs. Batch-Photo capture UI for `capture_mode === 'auto'` draft rounds.
 * One primary button handles both single-fish lesion screening and multi-fish tilapia counting,
 * with 1-tap switching on any captured result without retaking the photo.
 */
export default function AutoCapture({
  round,
  singleFish,
  onRound,
  onAnnounce,
  renderSingleFish,
}) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(null);
  const [deletingBatchId, setDeletingBatchId] = useState(null);
  const [switchingId, setSwitchingId] = useState(null);
  const [latestKey, setLatestKey] = useState(null);
  const [detectedMsg, setDetectedMsg] = useState(null);
  const [err, setErr] = useState(null);
  const previewUrl = useObjectUrl(pending);
  const useNativeCamera = fishCamera.isAvailable();
  const batches = [...(round.batches || [])].reverse();

  const upload = async (file) => {
    if (!file) return;
    setBusy(true);
    setPending(typeof Blob !== 'undefined' && file instanceof Blob ? file : null);
    setErr(null);
    onAnnounce?.('Checking your photo…');
    const fd = new FormData();
    fd.append('file', file);
    try {
      const r = await api.form(`/api/rounds/${round.id}/auto-photo`, fd);
      onRound(r.round);
      if (r.mode === 'batch') {
        const msg = r.batch?.fish_count
          ? `Detected batch photo: ${formatBatchAnswer(r.batch)}`
          : (r.batch?.reasons?.[0] || 'No tilapia found in that photo.');
        setDetectedMsg(msg);
        onAnnounce?.(msg);
        if (r.batch?.id) {
          setLatestKey(`batch-${r.batch.id}`);
          setTimeout(() => document.getElementById(`batch-${r.batch.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50);
        }
        if (!r.batch?.fish_count) setErr(r.batch?.reasons?.join(' ') || 'No tilapia found in that photo.');
      } else {
        const msg = singleAnnouncement(r.fish);
        setDetectedMsg(msg);
        onAnnounce?.(msg);
        if (r.fish?.id) {
          setLatestKey(`fish-${r.fish.id}`);
          setTimeout(() => document.getElementById(`fish-${r.fish.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50);
        }
      }
    } catch (ex) {
      setErr(ex.message);
      onAnnounce?.(`Photo check failed. ${ex.message}`);
    } finally {
      setBusy(false);
      setPending(null);
    }
  };

  const captureNative = async () => {
    if (busy) return;
    setErr(null);
    let file = null;
    try {
      file = await fishCamera.captureFishPhoto({ side: 'A', quality: 90, header: 'Take photo' });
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

  const removeBatch = async (batch) => {
    const ok = await confirm({
      title: `Delete batch ${batch.n}?`,
      message: `Delete batch ${batch.n} and its ${batch.fish_count} fish?`,
      confirmLabel: 'Delete batch',
      tone: 'danger',
    });
    if (!ok) return;
    setDeletingBatchId(batch.id);
    setErr(null);
    try {
      onRound(await api.del(`/api/rounds/${round.id}/batches/${batch.id}`));
      onAnnounce?.(`Deleted batch ${batch.n}.`);
    } catch (ex) {
      setErr(ex.message);
    } finally {
      setDeletingBatchId(null);
    }
  };

  const switchBatchToSingle = async (batch) => {
    setSwitchingId(`batch-${batch.id}`);
    setErr(null);
    onAnnounce?.('Re-checking photo as a single fish…');
    try {
      const r = await api.post(`/api/rounds/${round.id}/batches/${batch.id}/switch-to-single`, {});
      onRound(r.round);
      const msg = `Switched to single fish: ${singleAnnouncement(r.fish).replace(/^Detected single fish:?\s*/i, '') || r.fish.code}`;
      setDetectedMsg(msg);
      onAnnounce?.(msg);
      if (r.fish?.id) setLatestKey(`fish-${r.fish.id}`);
    } catch (ex) {
      setErr(ex.message);
      onAnnounce?.(`Could not switch to single fish. ${ex.message}`);
    } finally {
      setSwitchingId(null);
    }
  };

  const switchFishToBatch = async (fish) => {
    const hasExtraData = (fish.sides ?? 0) > 1 || fish.scale_weight_g != null || fish.ruler_length_cm != null;
    if (hasExtraData && !(await confirm({
      title: 'Count this photo as a batch?',
      message: `Switch fish ${fish.code} to a batch photo? Its Side B photo and manual measurements will be removed.`,
      confirmLabel: 'Count as batch',
      tone: 'danger',
    }))) {
      return;
    }
    setSwitchingId(`fish-${fish.id}`);
    setErr(null);
    onAnnounce?.('Re-checking photo as a batch…');
    try {
      const r = await api.post(`/api/fish/${fish.id}/switch-to-batch`, {});
      onRound(r.round);
      const msg = `Switched to batch photo: ${formatBatchAnswer(r.batch)}`;
      setDetectedMsg(msg);
      onAnnounce?.(msg);
      if (r.batch?.id) setLatestKey(`batch-${r.batch.id}`);
    } catch (ex) {
      setErr(ex.message);
      onAnnounce?.(`Could not switch to batch. ${ex.message}`);
    } finally {
      setSwitchingId(null);
    }
  };

  const hasItems = batches.length > 0 || singleFish.length > 0;
  const takeLabel = hasItems ? 'Take or choose another photo' : 'Take or choose photo';

  return (
    <div className="stack auto-capture">
      <section className="card batch-capture capture-hero" aria-labelledby="auto-capture-title">
        <h2 id="auto-capture-title">Take or choose photo</h2>
        <p className="small muted auto-hint">Point the camera at one fish, or at a group of fish side by side.</p>
        {busy ? <ScanningOverlay src={previewUrl} /> : <Viewfinder />}
        <ul className="capture-chips" aria-label="What happens to your photo">
          <li><Fish size={16} aria-hidden="true" />1 fish → Health check</li>
          <li><Users size={16} aria-hidden="true" />2+ fish → Count tilapia</li>
        </ul>
        {useNativeCamera ? (
          <Button className={`${hasItems ? '' : 'primary'} batch-take`} icon={Camera} busy={busy} onClick={captureNative}>
            {takeLabel}
          </Button>
        ) : (
          <label htmlFor={INPUT_ID} className={`btn ${hasItems ? '' : 'primary'} batch-take ${busy ? 'is-busy' : ''}`} aria-disabled={busy || undefined}>
            <input
              id={INPUT_ID}
              className="sr-only"
              type="file"
              accept="image/*"
              capture="environment"
              onChange={fromInput}
              disabled={busy}
            />
            {busy ? <Loader2 size={20} className="spin" aria-hidden="true" /> : <Camera size={20} aria-hidden="true" />}
            {takeLabel}
          </label>
        )}
        {!busy && detectedMsg ? <p className="small auto-detected" role="status">{detectedMsg}</p> : null}
        {err ? <Notice kind="error">{err}</Notice> : null}
      </section>

      {batches.length > 0 && (
        <Card title={`Batch photos (${batches.length})`} className="auto-batches">
          <div className="stack">
            {batches.map((b, i) => (
              <BatchResult
                key={b.id}
                round={round}
                batch={b}
                latest={i === 0}
                highlight={latestKey === `batch-${b.id}`}
                onDelete={removeBatch}
                deleting={deletingBatchId === b.id}
                onSwitchToSingle={switchBatchToSingle}
                switching={switchingId === `batch-${b.id}`}
              />
            ))}
          </div>
        </Card>
      )}

      {singleFish.length > 0 && (
        <div className="stack">
          <div className="fish-list">
            {[...singleFish].reverse().map((f) => renderSingleFish(f, {
              highlight: latestKey === `fish-${f.id}`,
              onSwitchToBatch: f.photos.some((p) => p.side === 'A') ? () => switchFishToBatch(f) : null,
              switchingToBatch: switchingId === `fish-${f.id}`,
            }))}
          </div>
        </div>
      )}
    </div>
  );
}
