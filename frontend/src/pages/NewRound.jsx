import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Camera, CheckCircle2, CloudSun, Sun, Trees, Waves } from 'lucide-react';
import {
  Button, Disclosure, Empty, Field, LoadError, Loading, Notice, ScanSteps, Segmented,
} from '../components/ui';
import { DemoTag } from '../components/Status';
import { api, useResource } from '../lib/api';
import { fmtDate, fmtNum, todayIso } from '../lib/format';

const LAST_POND_KEY = 'aquascan.lastPond';
const readLastPond = () => { try { return Number(localStorage.getItem(LAST_POND_KEY)) || null; } catch { return null; } };
const rememberPond = (id) => { try { localStorage.setItem(LAST_POND_KEY, String(id)); } catch { /* private mode */ } };

function daysBetween(a, b) {
  if (!a || !b) return '';
  return Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 86400000));
}

export default function NewRound() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { data: ponds, error, loading, reload } = useResource('/api/ponds');
  const [form, setForm] = useState({
    pond_id: params.get('pond') ? Number(params.get('pond')) : null, sampled_at: todayIso(), days_of_culture: '',
    fish_count_n: '', capture_condition: 'open sunlight', notes: '', capture_mode: 'auto',
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const pond = useMemo(() => ponds?.find((p) => p.id === form.pond_id), [ponds, form.pond_id]);

  // One pond: pick it. Several: start on the pond used last time (if it still exists).
  useEffect(() => {
    if (!ponds?.length || form.pond_id) return;
    const last = readLastPond();
    const pick = ponds.length === 1 ? ponds[0].id : ponds.find((p) => p.id === last)?.id;
    if (pick) setForm((f) => ({ ...f, pond_id: pick }));
  }, [ponds, form.pond_id]);
  useEffect(() => {
    if (!pond) return;
    setForm((f) => ({ ...f, days_of_culture: daysBetween(pond.stocked_at, f.sampled_at),
      fish_count_n: pond.stocked_count ?? '' }));
  }, [pond]);

  if (loading && !ponds) return <Loading />;
  if (error) return <LoadError error={error} onRetry={reload} />;
  if (!ponds.length) {
    return (
      <Empty
        icon={Trees}
        title="No ponds yet"
        action={<Link className="btn primary" to="/ponds">Add your first pond</Link>}
      >
        Add a pond before starting a scan.
      </Empty>
    );
  }

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault();
    if (!form.pond_id) { setErr('Choose the pond you are checking.'); return; }
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post('/api/rounds', {
        pond_id: form.pond_id, sampled_at: form.sampled_at,
        days_of_culture: form.days_of_culture === '' ? null : Number(form.days_of_culture),
        fish_count_n: form.fish_count_n === '' ? null : Number(form.fish_count_n),
        capture_condition: form.capture_condition, notes: form.notes || null, capture_mode: form.capture_mode,
      });
      rememberPond(form.pond_id);
      navigate(`/rounds/${r.id}`);
    } catch (ex) { setErr(ex.message); setBusy(false); }
  };

  const docSet = form.days_of_culture !== '' && form.days_of_culture != null;
  const nSet = form.fish_count_n !== '' && form.fish_count_n != null;
  const detailsMeta = (
    <>
      <span>{form.sampled_at === todayIso() ? 'Today' : fmtDate(form.sampled_at)}</span>
      {docSet ? <span>Day {form.days_of_culture}</span> : <span className="not-set">Days since stocking not set</span>}
      {nSet ? <span>{fmtNum(Number(form.fish_count_n), 0)} fish</span> : <span className="not-set">Fish in pond not set</span>}
    </>
  );

  return (
    <form className="stack narrow scan-setup" onSubmit={submit}>
      <ScanSteps current={0} />
      <div className="page-head">
        <h1>Which pond are you checking?</h1>
      </div>

      <div className="pond-pick pond-pick-lg" role="radiogroup" aria-label="Pond">
        {ponds.map((p) => (
          <label key={p.id} className={form.pond_id === p.id ? 'is-picked' : ''}>
            <input type="radio" name="pond" checked={form.pond_id === p.id} onChange={() => setForm({ ...form, pond_id: p.id })} />
            <span className="pond-pick-icon" aria-hidden="true"><Waves size={20} /></span>
            <span className="pond-pick-text"><strong>{p.name}</strong>{p.source === 'demo' && <DemoTag />}
              <small>{p.stocked_at ? `Stocked ${fmtDate(p.stocked_at)}` : 'Stocking date not set'}</small></span>
            <CheckCircle2 className="pond-pick-check" size={22} aria-hidden="true" />
          </label>
        ))}
      </div>

      <div className="scan-go">
        {err && <Notice kind="error">{err}</Notice>}
        <Button type="submit" className="primary scan-start" busy={busy} icon={Camera}>Start scanning</Button>
        <p className="small muted scan-go-hint">
          Next, take or choose a photo. The app automatically screens a single fish for lesions or counts multiple tilapia.
        </p>
      </div>

      <Disclosure summary="Round details (optional)" meta={detailsMeta} className="round-details">
        <div className="form-grid two">
          <Field label="Date" htmlFor="date">
            <input id="date" type="date" className="input" value={form.sampled_at} max={todayIso()}
              onChange={(e) => setForm({ ...form, sampled_at: e.target.value,
                days_of_culture: pond ? daysBetween(pond.stocked_at, e.target.value) : form.days_of_culture })} />
          </Field>
          <Field label="Days since stocking" htmlFor="doc" help={pond?.stocked_at ? 'Counted from the stocking date. Change it if needed.' : 'How many days the fish have been in the pond.'}>
            <input id="doc" type="number" min="0" inputMode="numeric" className="input" value={form.days_of_culture} onChange={set('days_of_culture')} />
          </Field>
          <Field label="Estimated fish in pond" htmlFor="n" help="Used to estimate the total fish weight in the pond.">
            <input id="n" type="number" min="0" inputMode="numeric" className="input" value={form.fish_count_n} onChange={set('fish_count_n')} />
          </Field>
        </div>
        <div className="field">
          <span className="label-text" id="cond-label">Lighting</span>
          <Segmented name="cond" label="Lighting" value={form.capture_condition}
            onChange={(v) => setForm({ ...form, capture_condition: v })}
            options={[{ value: 'open sunlight', label: 'Sunlight', icon: Sun },
              { value: 'shade', label: 'Shade', icon: Trees }, { value: 'overcast', label: 'Overcast', icon: CloudSun }]} />
        </div>
        <Field label="Notes (optional)" htmlFor="notes">
          <textarea id="notes" className="textarea" rows={2} value={form.notes} onChange={set('notes')} />
        </Field>
      </Disclosure>

      <Link to="/" className="btn ghost scan-cancel">Cancel</Link>
    </form>
  );
}
