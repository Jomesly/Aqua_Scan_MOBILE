import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Camera, CloudSun, Images, Printer, ScanLine, Sun, Trees } from 'lucide-react';
import { Button, Disclosure, Empty, Field, LoadError, Loading, Notice, Segmented } from '../components/ui';
import { ApiLink } from '../components/ApiMedia';
import { DemoTag } from '../components/Status';
import { api, useResource } from '../lib/api';
import { fmtDate, fmtNum, todayIso } from '../lib/format';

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
    fish_count_n: '', board_mode: 'board', capture_condition: 'open sunlight', notes: '',
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const pond = useMemo(() => ponds?.find((p) => p.id === form.pond_id), [ponds, form.pond_id]);

  useEffect(() => {
    if (ponds?.length === 1 && !form.pond_id) setForm((f) => ({ ...f, pond_id: ponds[0].id }));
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
    if (!form.pond_id) { setErr('Choose the pond you are sampling.'); return; }
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post('/api/rounds', {
        pond_id: form.pond_id, sampled_at: form.sampled_at,
        days_of_culture: form.days_of_culture === '' ? null : Number(form.days_of_culture),
        fish_count_n: form.fish_count_n === '' ? null : Number(form.fish_count_n),
        board_mode: form.board_mode === 'board', capture_condition: form.capture_condition, notes: form.notes || null,
      });
      navigate(`/rounds/${r.id}`);
    } catch (ex) { setErr(ex.message); setBusy(false); }
  };

  const docSet = form.days_of_culture !== '' && form.days_of_culture != null;
  const nSet = form.fish_count_n !== '' && form.fish_count_n != null;
  const detailsMeta = (
    <>
      <span>{form.sampled_at === todayIso() ? 'Today' : fmtDate(form.sampled_at)}</span>
      {docSet ? <span>Day {form.days_of_culture}</span> : <span className="not-set">Days of culture not set</span>}
      {nSet ? <span>{fmtNum(Number(form.fish_count_n), 0)} fish</span> : <span className="not-set">Fish count not set</span>}
    </>
  );

  return (
    <form className="stack narrow scan-setup" onSubmit={submit}>
      <div className="page-head">
        <span className="eyebrow">New sampling round</span>
        <h1>Which pond are you sampling?</h1>
      </div>

      <div className="pond-pick" role="radiogroup" aria-label="Pond">
        {ponds.map((p) => (
          <label key={p.id}>
            <input type="radio" name="pond" checked={form.pond_id === p.id} onChange={() => setForm({ ...form, pond_id: p.id })} />
            <span><strong>{p.name}</strong>{p.source === 'demo' && <DemoTag />}
              <small>{p.stocked_at ? `Stocked ${fmtDate(p.stocked_at)}` : 'Stocking date not set'}</small></span>
          </label>
        ))}
      </div>

      <Disclosure summary="Round details (optional)" meta={detailsMeta} className="round-details">
        <div className="form-grid two">
          <Field label="Sampling date" htmlFor="date">
            <input id="date" type="date" className="input" value={form.sampled_at} max={todayIso()}
              onChange={(e) => setForm({ ...form, sampled_at: e.target.value,
                days_of_culture: pond ? daysBetween(pond.stocked_at, e.target.value) : form.days_of_culture })} />
          </Field>
          <Field label="Days of culture" htmlFor="doc" help={pond?.stocked_at ? 'Counted from the stocking date. Edit if needed.' : 'Days since stocking.'}>
            <input id="doc" type="number" min="0" inputMode="numeric" className="input" value={form.days_of_culture} onChange={set('days_of_culture')} />
          </Field>
          <Field label="Stocked or counted fish (N)" htmlFor="n" help="Used for the biomass estimate: average weight × N.">
            <input id="n" type="number" min="0" inputMode="numeric" className="input" value={form.fish_count_n} onChange={set('fish_count_n')} />
          </Field>
        </div>
        <div className="field">
          <span className="label-text" id="cond-label">Capture condition</span>
          <Segmented name="cond" label="Capture condition" value={form.capture_condition}
            onChange={(v) => setForm({ ...form, capture_condition: v })}
            options={[{ value: 'open sunlight', label: 'Sunlight', icon: Sun },
              { value: 'shade', label: 'Shade', icon: Trees }, { value: 'overcast', label: 'Overcast', icon: CloudSun }]} />
        </div>
        <Field label="Notes (optional)" htmlFor="notes">
          <textarea id="notes" className="textarea" rows={2} value={form.notes} onChange={set('notes')} />
        </Field>
        <p className="subtle">
          With the board, all four corner markers must be visible: they give every photo its scale.{' '}
          <ApiLink className="inline-link" href="/api/board.pdf" download="tilapiers-sampling-board.pdf" target="_blank" rel="noreferrer">
            <Printer size={14} aria-hidden="true" style={{ verticalAlign: '-2px' }} /> Print the board</ApiLink>
        </p>
      </Disclosure>

      <div className="scan-go">
        <Segmented name="mode" label="Photo source" value={form.board_mode} onChange={(v) => setForm({ ...form, board_mode: v })}
          options={[{ value: 'board', label: 'Sampling board', icon: ScanLine },
            { value: 'public', label: 'No board', icon: Images }]} />
        {form.board_mode !== 'board' && (
          <Notice kind="warn">No board, no scale: fish are <strong>screened only</strong>. Length, weight and harvest readiness are not measured.</Notice>
        )}
        {err && <Notice kind="error">{err}</Notice>}
        <div className="row">
          <Button type="submit" className="primary scan-start" busy={busy} icon={Camera}>Start round</Button>
          <Link to="/" className="btn ghost">Cancel</Link>
        </div>
      </div>
    </form>
  );
}
