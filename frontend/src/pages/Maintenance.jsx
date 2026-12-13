import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ChevronLeft, ChevronRight, Database, Download, FileText, FlaskConical, Printer, RotateCcw, Save, Scale, ScanLine,
  SlidersHorizontal, Upload,
} from 'lucide-react';
import { Button, Card, Disclosure, Field, LoadError, Loading, Notice, Segmented, useToast } from '../components/ui';
import { ApiImage, ApiLink } from '../components/ApiMedia';
import { ProvisionalTag } from '../components/Status';
import { api, useResource } from '../lib/api';
import { fmtDateTime, fmtNum } from '../lib/format';

const SECTIONS = [
  { key: 'cutoffs', label: 'Cutoffs', hint: 'Health and harvest-readiness thresholds', icon: SlidersHorizontal },
  { key: 'weight', label: 'Weight model', hint: 'Length–weight curve and fitting', icon: Scale },
  { key: 'board', label: 'Sampling board', hint: 'Printable board with corner markers', icon: ScanLine },
  { key: 'backup', label: 'Backup & restore', hint: 'Download or restore all records and photos', icon: Database },
  { key: 'content', label: 'Help pages', hint: 'Edit the FAQs and About Us pages', icon: FileText },
];

function useAction() {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const toast = useToast();
  const run = async (key, fn, ok) => {
    setBusy(key);
    setError(null);
    try {
      const r = await fn();
      if (ok) toast(ok);
      return r;
    } catch (e) { setError(e.message); return undefined; } finally { setBusy(null); }
  };
  return { busy, error, run, setError };
}

// ---------------------------------------------------------------- cutoffs
const GROUP_TITLES = {
  health: 'Disease screening and Health status',
  harvest: 'Harvest readiness',
  weight: 'Weight estimation',
  board: 'Sampling board',
};
const PERCENT_KEYS = ['det_conf', 'referral_conf', 'pond_watch_share', 'pond_refer_share', 'min_screened_share', 'approaching_share', 'ready_share', 'max_cv'];

function Cutoffs() {
  const { data, error, loading, reload } = useResource('/api/thresholds');
  const [vals, setVals] = useState(null);
  const [confirmed, setConfirmed] = useState(false);
  const act = useAction();
  useEffect(() => { if (data) { setVals(data.values); setConfirmed(data.confirmed); } }, [data]);
  if (loading && !data) return <Loading />;
  if (error) return <LoadError error={error} onRetry={reload} />;
  if (!vals) return null;
  const save = async () => {
    const ok = await act.run('save', () => api.put('/api/thresholds', { values: vals, confirmed }), 'Cutoffs saved');
    if (ok) reload();
  };
  const changed = Object.keys(vals).some((k) => Number(vals[k]) !== data.values[k]) || confirmed !== data.confirmed;
  return (
    <div className="stack">
      <Notice kind={data.confirmed ? 'success' : 'warn'}>
        {data.confirmed
          ? 'These cutoffs are marked as confirmed with the BFAR technician.'
          : <>These cutoffs are <strong>provisional</strong>. The study sets them with the BFAR technician from the first sampling rounds.</>}
        {' '}Changes apply to draft rounds immediately. Completed rounds keep the cutoffs they were assessed with.
      </Notice>
      {act.error && <Notice kind="error">{act.error}</Notice>}
      {Object.entries(data.groups).map(([g, keys]) => (
        <Card key={g} title={GROUP_TITLES[g]}>
          <div className="form-grid two">
            {keys.map((k) => (
              <Field key={k} label={data.labels[k]} htmlFor={`t-${k}`}
                help={`Default ${data.defaults[k]}${PERCENT_KEYS.includes(k) ? ` (${Math.round(data.defaults[k] * 100)} %)` : ''}`}>
                <input id={`t-${k}`} className="input" type="number" step="any" value={vals[k]}
                  onChange={(e) => setVals({ ...vals, [k]: e.target.value })} />
              </Field>
            ))}
          </div>
        </Card>
      ))}
      <label className="toggle">
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
        These values were confirmed with the BFAR technician
      </label>
      <div className="sticky-actions">
        <Button className="primary" icon={Save} busy={act.busy === 'save'} disabled={!changed} onClick={save}>Save cutoffs</Button>
        <button type="button" className="btn ghost" onClick={() => setVals(data.defaults)}><RotateCcw size={16} aria-hidden="true" />Load defaults</button>
      </div>
      <Disclosure summary="Change history" meta={data.history.length ? `${data.history.length} changes` : 'No changes yet'}>
        {data.history.length === 0 ? <p className="muted">No changes yet.</p> : (
          <div className="table-wrap" role="region" aria-label="Change history" tabIndex={0}>
            <table className="data">
              <thead><tr><th>When</th><th>Who</th><th>Changes</th><th>Confirmed</th></tr></thead>
              <tbody>
                {data.history.map((h) => (
                  <tr key={h.id}>
                    <td>{fmtDateTime(h.ts)}</td><td>{h.user}</td>
                    <td className="small wrap-cell">{Object.entries(h.changes).map(([k, [a, b]]) => `${data.labels[k] || k}: ${a} → ${b}`).join('; ') || '—'}</td>
                    <td>{h.confirmed ? 'Yes' : 'No'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Disclosure>
    </div>
  );
}

// ---------------------------------------------------------------- weight model
function WeightModel() {
  const { data, error, loading, reload } = useResource('/api/weight-model');
  const [demo, setDemo] = useState(false);
  const act = useAction();
  if (loading && !data) return <Loading />;
  if (error) return <LoadError error={error} onRetry={reload} />;
  const fit = async () => { if (await act.run('fit', () => api.post('/api/weight-model/fit', { include_demo: demo }), 'Weight model fitted')) reload(); };
  const reset = async () => {
    if (!window.confirm('Go back to the provisional length–weight curve?')) return;
    await act.run('reset', () => api.post('/api/weight-model/reset'), 'Using the provisional curve');
    reload();
  };
  const f = data.last_fit;
  const rows = demo ? data.available_rows.including_demo : data.available_rows.real;
  return (
    <div className="stack">
      <Card title="Active weight model">
        <p><strong>{data.active.label}</strong> {data.active.provisional && <ProvisionalTag />}</p>
        {data.active.terms && <p className="small muted">Terms: <span className="mono">{data.active.terms.join(', ')}</span>
          {data.active.range_L && ` · valid for fish ${data.active.range_L[0]}–${data.active.range_L[1]} cm`}</p>}
        <p className="subtle" style={{ marginTop: 8 }}>The weight regression uses the image length (L) and area (A) of each fish and its facility-scale weight as the
          reference: a linear baseline and a degree-2 model with backward elimination, compared by grouped cross-validation.</p>
      </Card>
      <Card title="Fit from recorded fish">
        <p>{rows} fish have a scale weight together with an image length and area. At least {data.min_rows} are needed.</p>
        <label className="toggle"><input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} />Include demo data</label>
        {act.error && <Notice kind="error">{act.error}</Notice>}
        <div className="row wrap" style={{ marginTop: 12 }}>
          <Button className="primary" icon={Scale} busy={act.busy === 'fit'} disabled={rows < data.min_rows} onClick={fit}>Fit weight model</Button>
          {!data.active.provisional && <Button className="ghost" icon={RotateCcw} busy={act.busy === 'reset'} onClick={reset}>Use provisional curve</Button>}
        </div>
      </Card>
      {f && (
        <Card title="Last fit" hint={`${fmtDateTime(data.last_fit_at)} · ${f.n} fish · ${f.cv_scheme}`} flush>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Model</th><th>Terms</th><th className="num">CV R²</th><th className="num">CV RMSE g</th><th className="num">CV MARE %</th></tr></thead>
              <tbody>
                {['linear', 'poly'].map((k) => (
                  <tr key={k}><td>{f[k].label}{f.selected === k && <span className="tag good">selected</span>}</td>
                    <td className="mono xs">{f[k].terms.join(', ')}</td><td className="num">{fmtNum(f[k].cv.r2, 3)}</td>
                    <td className="num">{fmtNum(f[k].cv.rmse, 1)}</td><td className="num">{fmtNum(f[k].cv.mare, 1)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- board
function Board() {
  const { data } = useResource('/api/thresholds');
  const t = data?.values;
  return (
    <div className="stack">
      <Card title="Printable sampling board" icon={ScanLine}>
        <p>Four ArUco markers (ids 0–3) mark the corners of the measurement rectangle. The inner rectangle is currently
          <strong> {t ? `${t.board_width_cm} × ${t.board_height_cm} cm` : '…'}</strong>. Change it under Cutoffs → Sampling board.</p>
        <ol className="small" style={{ marginTop: 8 }}>
          <li>Download the PDF and print it at <strong>100 % / actual size</strong> (no “fit to page”). A3 landscape fits the default size.</li>
          <li>Glue it to a flat, matte board. Measure the inner rectangle with a ruler, and enter the measured size if it differs.</li>
          <li>Keep all four markers uncovered and dry. Place the whole fish inside the rectangle.</li>
        </ol>
        <div className="row wrap" style={{ marginTop: 12 }}>
          <ApiLink className="btn primary" href="/api/board.pdf" download="tilapiers-sampling-board.pdf"><Printer size={18} aria-hidden="true" />Download PDF</ApiLink>
          <ApiLink className="btn" href="/api/board.png" target="_blank" rel="noreferrer"><Download size={18} aria-hidden="true" />PNG preview</ApiLink>
        </div>
      </Card>
      <ApiImage className="board-preview" src="/api/board.png" alt="Sampling board with four corner markers" />
    </div>
  );
}

// ---------------------------------------------------------------- backup
function Backup() {
  const act = useAction();
  const [file, setFile] = useState(null);
  const restore = async () => {
    if (!file || !window.confirm('Restoring replaces ALL current records and photos with the backup. Continue?')) return;
    const fd = new FormData();
    fd.append('file', file);
    if (await act.run('restore', () => api.form('/api/restore', fd), 'Backup restored')) window.location.assign('/');
  };
  return (
    <div className="grid-2">
      <Card title="Back up" icon={Download}>
        <p>Downloads one .zip with the database (ponds, rounds, fish, cutoffs, models) and all photos.</p>
        <ApiLink className="btn primary" href="/api/backup" download="tilapiers-backup.zip" style={{ marginTop: 12 }}><Download size={18} aria-hidden="true" />Download backup</ApiLink>
      </Card>
      <Card title="Restore" icon={Upload}>
        <p>Replaces everything with the contents of a Tilapiers backup.</p>
        <input type="file" accept=".zip" className="input" style={{ marginTop: 12 }} onChange={(e) => setFile(e.target.files?.[0] || null)} aria-label="Backup file" />
        {act.error && <Notice kind="error">{act.error}</Notice>}
        <Button className="danger" icon={Upload} busy={act.busy === 'restore'} disabled={!file} onClick={restore} style={{ marginTop: 12 }}>Restore backup</Button>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- content
function ContentEditor() {
  const { data, error, loading, reload } = useResource('/api/content');
  const [key, setKey] = useState('faqs');
  const [draft, setDraft] = useState(null);
  const act = useAction();
  useEffect(() => { if (data) setDraft(data.find((c) => c.key === key) || { key, title: '', body_md: '' }); }, [data, key]);
  if (loading && !data) return <Loading />;
  if (error) return <LoadError error={error} onRetry={reload} />;
  if (!draft) return null;
  const save = async () => { if (await act.run('save', () => api.put(`/api/content/${key}`, { title: draft.title, body_md: draft.body_md }), 'Page saved')) reload(); };
  return (
    <Card title="Edit help pages" hint="Simple formatting: ## heading, - list item, **bold**, *italic*." className="stack-card">
      <Segmented name="content-page" label="Page to edit" value={key} onChange={setKey}
        options={[{ value: 'faqs', label: 'FAQs' }, { value: 'about', label: 'About Us' }]} />
      <Field label="Title" htmlFor="ct"><input id="ct" className="input" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></Field>
      <Field label="Content" htmlFor="cb"><textarea id="cb" className="textarea mono" rows={18} value={draft.body_md} onChange={(e) => setDraft({ ...draft, body_md: e.target.value })} /></Field>
      {act.error && <Notice kind="error">{act.error}</Notice>}
      <Button className="primary" icon={Save} busy={act.busy === 'save'} onClick={save}>Save page</Button>
    </Card>
  );
}

const PANELS = { cutoffs: Cutoffs, weight: WeightModel, board: Board, backup: Backup, content: ContentEditor };

export default function Maintenance() {
  const [params] = useSearchParams();
  const tab = params.get('tab');
  const section = SECTIONS.find((x) => x.key === tab && PANELS[x.key]);

  if (section) {
    const Panel = PANELS[section.key];
    return (
      <div className="stack">
        <Link to="/settings" className="back-link"><ChevronLeft size={18} aria-hidden="true" />Settings</Link>
        <div className="page-head">
          <span className="eyebrow">Settings</span>
          <h1>{section.label}</h1>
        </div>
        <Panel />
      </div>
    );
  }

  return (
    <div className="stack narrow">
      <div className="page-head">
        <span className="eyebrow">Settings</span>
        <h1>Settings</h1>
      </div>
      <nav aria-label="Settings sections">
        <ul className="settings-index card flush">
          {SECTIONS.map(({ key, label, hint, icon: Icon }) => (
            <li key={key}>
              <Link to={`/settings?tab=${key}`} className="settings-row">
                <Icon size={20} aria-hidden="true" />
                <span><strong>{label}</strong><small>{hint}</small></span>
                <ChevronRight size={18} aria-hidden="true" className="settings-chev" />
              </Link>
            </li>
          ))}
          <li>
            <Link to="/evaluation" className="settings-row">
              <FlaskConical size={20} aria-hidden="true" />
              <span><strong>Results &amp; accuracy</strong><small>Benchmarks, agreement with your checks, CSV exports</small></span>
              <ChevronRight size={18} aria-hidden="true" className="settings-chev" />
            </Link>
          </li>
        </ul>
      </nav>
    </div>
  );
}
