import { useEffect, useState, useSyncExternalStore } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ChevronRight, Database, Download, FileText, FlaskConical, RefreshCw, RotateCcw, Save, Scale,
  SlidersHorizontal, SunMoon, Upload, UserRound, Volume2, VolumeX,
} from 'lucide-react';
import { BackLink, Button, Card, Disclosure, Field, LoadError, Loading, Notice, Segmented, Toggle, useToast } from '../components/ui';
import { useConfirm } from '../components/Motion';
import { AppThemeToggle } from '../components/Shell';
import { ApiLink } from '../components/ApiMedia';
import { ProvisionalTag } from '../components/Status';
import { useAppUpdates } from '../components/UpdatePrompt';
import { api, useResource } from '../lib/api';
import { getSoundOn, playError, setSoundOn, subscribeSound } from '../lib/soundFx';
import { fmtDateTime, fmtNum } from '../lib/format';

const SECTIONS = [
  { key: 'updates', group: 'general', label: 'App updates', hint: 'Installed version and check for updates', icon: RefreshCw },
  { key: 'backup', group: 'general', label: 'Backup & restore', hint: 'Save or bring back all records and photos', icon: Database },
  { key: 'content', group: 'general', label: 'Help pages', hint: 'Edit the FAQs and About Us pages', icon: FileText },
  { key: 'cutoffs', group: 'advanced', label: 'Detection cutoffs', hint: 'Health and harvest-readiness thresholds', icon: SlidersHorizontal },
  { key: 'weight', group: 'advanced', label: 'Weight model', hint: 'Length–weight curve and fitting', icon: Scale },
];

function SettingsRow({ to, icon: Icon, label, hint }) {
  return (
    <li>
      <Link to={to} className="settings-row">
        <Icon size={22} aria-hidden="true" />
        <span><strong>{label}</strong><small>{hint}</small></span>
        <ChevronRight size={20} aria-hidden="true" className="row-chev" />
      </Link>
    </li>
  );
}

/** The switch itself plays the preview tick, once sounds are on. */
function SoundRow() {
  const on = useSyncExternalStore(subscribeSound, getSoundOn, () => true);
  const toast = useToast();
  const change = (next) => {
    setSoundOn(next);
    toast(next ? 'Sound effects on' : 'Sound effects off', { key: 'setting', icon: next ? Volume2 : VolumeX });
  };
  const Icon = on ? Volume2 : VolumeX;
  return (
    <li>
      <div className="settings-row settings-row-static">
        <Icon size={20} aria-hidden="true" />
        <Toggle checked={on} onChange={change}><strong>Sound effects</strong><small>Soft taps and a chime when a check is done</small></Toggle>
      </div>
    </li>
  );
}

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
    } catch (e) { setError(e.message); playError(); return undefined; } finally { setBusy(null); }
  };
  return { busy, error, run, setError };
}

// ---------------------------------------------------------------- cutoffs
const GROUP_TITLES = {
  health: 'Disease screening and Health status',
  harvest: 'Harvest readiness',
  weight: 'Weight estimation',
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
          ? 'These cutoffs are marked as confirmed with BFAR.'
          : <>These cutoffs are <strong>provisional</strong>. The study sets them with BFAR from the first scans.</>}
        {' '}Changes apply to unfinished scans right away. Finished scans keep the cutoffs they were checked with.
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
      <Toggle checked={confirmed} onChange={setConfirmed}>These values were confirmed with BFAR</Toggle>
      {/* Floats only once there is something to save, so it never covers a form that is just being read. */}
      <div className={`sticky-actions ${changed ? '' : 'is-resting'}`}>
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
                    <td className="small wrap-cell">{Object.entries(h.changes).filter(([k]) => data.labels[k]) /* drops retired cutoffs such as the board size */
                      .map(([k, [a, b]]) => `${data.labels[k]}: ${a} → ${b}`).join('; ') || '—'}</td>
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
  const confirm = useConfirm();
  if (loading && !data) return <Loading />;
  if (error) return <LoadError error={error} onRetry={reload} />;
  const fit = async () => { if (await act.run('fit', () => api.post('/api/weight-model/fit', { include_demo: demo }), 'Weight model fitted')) reload(); };
  const reset = async () => {
    if (!(await confirm({
      title: 'Reset the weight model?', message: 'Go back to the provisional length–weight curve?', confirmLabel: 'Reset', tone: 'danger',
    }))) return;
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
        <Toggle checked={demo} onChange={setDemo}>Include demo data</Toggle>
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

// ---------------------------------------------------------------- backup
function Backup() {
  const act = useAction();
  const confirm = useConfirm();
  const [file, setFile] = useState(null);
  const restore = async () => {
    if (!file || !(await confirm({
      title: 'Restore this backup?',
      message: 'Restoring replaces ALL current records and photos with the backup. Continue?',
      confirmLabel: 'Restore backup',
      tone: 'danger',
    }))) return;
    const fd = new FormData();
    fd.append('file', file);
    if (await act.run('restore', () => api.form('/api/restore', fd), 'Backup restored')) window.location.assign('/');
  };
  return (
    <div className="grid-2">
      <Card title="Back up" icon={Download}>
        <p>Downloads one .zip with the database (ponds, scans, fish, cutoffs, models) and all photos.</p>
        <ApiLink className="btn primary" href="/api/backup" download="tilapiers-backup.zip" doneMessage="Backup exported" style={{ marginTop: 12 }}><Download size={18} aria-hidden="true" />Download backup</ApiLink>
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

// ---------------------------------------------------------------- app updates
const UPDATE_MESSAGES = {
  none: { kind: 'success', text: 'You’re up to date.' },
  ota: { kind: 'info', text: 'An update is available.' },
  native: { kind: 'info', text: 'A new app version is available.' },
  offline: { kind: 'warn', text: 'You’re offline. Connect to the internet and try again. Everything else keeps working offline.' },
  error: { kind: 'warn', text: 'Couldn’t check for updates right now. Try again later.' },
  unsupported: { kind: 'info', text: 'Updates are delivered to the Android app. This web version is always current.' },
};

function AppUpdates() {
  const updates = useAppUpdates();
  const [installed, setInstalled] = useState(null);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState(null);
  useEffect(() => {
    let live = true;
    updates?.installedInfo().then((info) => { if (live) setInstalled(info); });
    return () => { live = false; };
  }, [updates]);
  const check = async () => {
    setChecking(true);
    setMessage(null);
    try {
      const result = await updates.checkNow();
      setMessage(UPDATE_MESSAGES[result.status] || UPDATE_MESSAGES.error);
    } finally {
      setChecking(false);
    }
  };
  return (
    <Card title="App updates" icon={RefreshCw} className="stack-card">
      <p>
        Installed version: <strong className="mono">{installed ? `v${installed.version}` : '…'}</strong>
        {installed?.build ? ` (build ${installed.build})` : ''}
      </p>
      <p className="subtle">Updates come from the Aqua Scan releases on GitHub. Checking needs an internet connection; screening and records work offline.</p>
      <div><Button className="primary" icon={RefreshCw} busy={checking} disabled={!updates} onClick={check}>Check for updates</Button></div>
      {message && <Notice kind={message.kind} role="status">{message.text}</Notice>}
    </Card>
  );
}

const PANELS = { cutoffs: Cutoffs, weight: WeightModel, backup: Backup, content: ContentEditor, updates: AppUpdates };

export default function Maintenance() {
  const [params] = useSearchParams();
  const tab = params.get('tab');
  const section = SECTIONS.find((x) => x.key === tab && PANELS[x.key]);

  if (section) {
    const Panel = PANELS[section.key];
    return (
      <div className="stack">
        <BackLink to="/settings">Settings</BackLink>
        <div className="page-head is-detail">
          <h1>{section.label}</h1>
        </div>
        <Panel />
      </div>
    );
  }

  return (
    <div className="stack narrow">
      <div className="page-head">
        <h1>Settings</h1>
      </div>
      <nav aria-label="Settings sections" className="settings-groups">
        <h2 className="group-head" id="settings-general">General</h2>
        <ul className="settings-index card flush" aria-labelledby="settings-general">
          {SECTIONS.filter((s) => s.group === 'general').map(({ key, label, hint, icon }) => (
            <SettingsRow key={key} to={`/settings?tab=${key}`} icon={icon} label={label} hint={hint} />
          ))}
          <SettingsRow to="/profile" icon={UserRound} label="Profile" hint="Your name and password" />
          <li>
            <div className="settings-row settings-row-static">
              <SunMoon size={20} aria-hidden="true" />
              <span><strong>Light or dark screen</strong><small>Dark is easier on the eyes at night</small></span>
              <AppThemeToggle />
            </div>
          </li>
          <SoundRow />
        </ul>

        <h2 className="group-head" id="settings-advanced">Advanced</h2>
        <ul className="settings-index card flush" aria-labelledby="settings-advanced">
          <SettingsRow to="/evaluation" icon={FlaskConical} label="Results & accuracy" hint="Benchmarks, agreement with your checks, CSV exports" />
          {SECTIONS.filter((s) => s.group === 'advanced').map(({ key, label, hint, icon }) => (
            <SettingsRow key={key} to={`/settings?tab=${key}`} icon={icon} label={label} hint={hint} />
          ))}
        </ul>
      </nav>
    </div>
  );
}
