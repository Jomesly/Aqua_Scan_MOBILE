import { useState } from 'react';
import { Download, Scale, Stethoscope, Target } from 'lucide-react';
import { Card, Disclosure, LoadError, Loading, Notice, Stat } from '../components/ui';
import { ApiImage, ApiLink } from '../components/ApiMedia';
import { LineChart } from '../components/charts';
import { useResource } from '../lib/api';
import { fmtNum, fmtPct } from '../lib/format';

/** A sideways-scrolling table region with a visible hint; the label column stays pinned. */
function ScrollTable({ label, children }) {
  return (
    <div className="scroll-region">
      <p className="scroll-hint" aria-hidden="true">Scroll sideways for more columns →</p>
      <div className="table-wrap pin-first" role="region" aria-label={label} tabIndex={0}>{children}</div>
    </div>
  );
}

function Confusion({ m, rowLabel = 'System', colLabel = 'Your check' }) {
  if (!m?.n) return <p className="muted small">No paired assessments yet.</p>;
  return (
    <div className="table-wrap" role="region" aria-label={`${rowLabel} vs ${colLabel}`} tabIndex={0}>
      <table className="confusion">
        <caption className="sr-only">Rows: {rowLabel}. Columns: {colLabel}.</caption>
        <thead>
          <tr><th scope="col">{rowLabel} ↓ / {colLabel} →</th>{m.labels.map((l) => <th key={l} scope="col">{l}</th>)}</tr>
        </thead>
        <tbody>
          {m.matrix.map((row, i) => (
            <tr key={m.labels[i]}>
              <th scope="row">{m.labels[i]}</th>
              {row.map((v, j) => <td key={j} className={i === j ? 'diag' : ''}>{v}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Table10({ t }) {
  return (
    <ScrollTable label="Detector benchmark, paper Table 10">
      <table className="data">
        <thead><tr><th>Metric</th>{t.models.map((m) => <th key={m} className="num">{m}{m === 'YOLOv8s' && <span className="tag">deployed</span>}</th>)}</tr></thead>
        <tbody>
          {t.rows.map(([label, vals, better]) => {
            const best = better === 'min' ? Math.min(...vals) : Math.max(...vals);
            return (
              <tr key={label}>
                <td>{label}</td>
                {vals.map((v, i) => <td key={i} className={`num ${v === best ? 'best' : ''}`}>{v}</td>)}
              </tr>
            );
          })}
        </tbody>
      </table>
    </ScrollTable>
  );
}

function ErrorStat({ label, e, unit }) {
  return (
    <div className="stats three">
      <Stat label={`${label} MAE`} value={fmtNum(e?.mae, 2)} unit={unit} />
      <Stat label="RMSE" value={fmtNum(e?.rmse, 2)} unit={unit} />
      <Stat label="MARE" value={e?.mare != null ? fmtNum(e.mare, 1) : '—'} unit="%" title={`${e?.n ?? 0} fish`} />
    </div>
  );
}

function WeightModelTable({ fit }) {
  if (!fit) return <p className="muted small">No fitted model yet. Fitting needs fish with photo length and area, which only older rounds have.</p>;
  const rows = ['linear', 'poly'].map((k) => ({ key: k, ...fit[k] }));
  return (
    <>
    <ScrollTable label="Weight model cross-validation">
      <table className="data">
        <thead><tr><th>Model</th><th>Terms kept</th><th className="num">R²</th><th className="num">RMSE g</th><th className="num">MAE g</th>
          <th className="num">MARE %</th><th className="num">MXAE g</th><th className="num">MXRE %</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>{r.label}{fit.selected === r.key && <span className="tag good">selected</span>}</td>
              <td className="mono xs">{r.terms.join(', ')}</td>
              <td className="num">{fmtNum(r.cv.r2, 3)}</td><td className="num">{fmtNum(r.cv.rmse, 1)}</td>
              <td className="num">{fmtNum(r.cv.mae, 1)}</td><td className="num">{fmtNum(r.cv.mare, 1)}</td>
              <td className="num">{fmtNum(r.cv.mxae, 1)}</td><td className="num">{fmtNum(r.cv.mxre, 1)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollTable>
    <p className="subtle">Cross-validated ({fit.cv_scheme}) on {fit.n} fish. The degree-2 model is kept only if it lowers the validation RMSE by at least 5 %.</p>
    </>
  );
}

export default function Evaluation() {
  const [demo, setDemo] = useState(true);
  const { data, error, loading, reload } = useResource(`/api/evaluation?include_demo=${demo}`, { deps: [demo] });
  if (loading && !data) return <Loading />;
  if (error && !data) return <LoadError error={error} onRetry={reload} />;
  const b = data.benchmarks;
  const measured = [
    ['Length vs ruler:', data.length_error, 'cm'],
    ['Weight vs scale:', data.weight_error, 'g'],
    ['Average weight per round:', data.avg_weight_error, 'g'],
  ].filter(([, e]) => e?.n > 0);

  return (
    <div className="stack">
      <div className="page-head">
        <span className="eyebrow">Results &amp; accuracy</span>
        <h1>How well does Tilapiers agree with your checks?</h1>
      </div>
      <div className="row-between wrap eval-bar">
        <label className="toggle">
          <input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} />
          Include demo data ({data.demo_rounds} of {data.rounds_used} rounds)
        </label>
        <div className="row export-row" role="group" aria-label="Export">
          <span className="subtle">Export</span>
          <ApiLink className="btn" href="/api/export/fish.csv" download="tilapiers-fish.csv"><Download size={18} aria-hidden="true" />Fish CSV</ApiLink>
          <ApiLink className="btn" href="/api/export/rounds.csv" download="tilapiers-rounds.csv"><Download size={18} aria-hidden="true" />Rounds CSV</ApiLink>
        </div>
      </div>

      <p className="small muted">Batch photos count tilapia only: batch-counted fish and count-only rounds are left out of the health and screening
        agreement below. Visual lesion screening runs automatically on single-fish photos.</p>

      <Card title="Screening vs your checks" icon={Stethoscope} hint={`${data.screening.n_reviewed} fish checked. Only checked fish count. Record optional checks for a sample of Normal fish as well as flagged fish on each round's page to measure missed defects.`}>
        <div className="stats three">
          <Stat label="Accuracy (3 classes)" value={fmtPct(data.screening.accuracy, 1)} />
          <Stat label="Needs-action recall (fish)" value={fmtPct(data.screening.fish_refer_recall, 1)} title="Share of fish where your check recorded a defect that the system marked Needs action" />
          <Stat label="Other / not screened" value={data.screening.other_or_unscreened} />
        </div>
        <Confusion m={data.screening} rowLabel="Screening" />
      </Card>

      <div className="grid-2">
        <Card title="Health status agreement" icon={Target} hint="Pond Health status vs your independent pond check">
          <div className="stats three">
            <Stat label="Exact agreement" value={fmtPct(data.health.accuracy, 1)} />
            <Stat label="Weighted κ" value={fmtNum(data.health.kappa_w, 3)} />
            <Stat label="Needs-action recall" value={fmtPct(data.health.refer_recall, 1)} />
          </div>
          <Confusion m={data.health} />
        </Card>
        <Card title="Harvest readiness agreement" icon={Target} hint="“Size reached, health review” is compared as Approaching">
          <div className="stats three">
            <Stat label="Exact agreement" value={fmtPct(data.readiness.accuracy, 1)} />
            <Stat label="Weighted κ" value={fmtNum(data.readiness.kappa_w, 3)} />
            <Stat label="Rounds" value={data.readiness.n} />
          </div>
          <Confusion m={data.readiness} />
        </Card>
      </div>

      {/* Photo length and weight estimates came from the sampling board; rounds without it have nothing to compare. */}
      {measured.length > 0 && (
        <Card title="Measurement error" icon={Scale} hint="Image length and estimated weight against the ruler and the facility scale">
          <div className="stack">
            {measured.map(([label, e, unit]) => <ErrorStat key={label} label={label} e={e} unit={unit} />)}
          </div>
        </Card>
      )}

      <Card title="Image-quality retake rate" hint="Share of uploaded photographs that failed the check and had to be retaken">
        <div className="stats three">
          <Stat label="Retake rate" value={fmtPct(data.retakes.rate, 1)} />
          <Stat label="Failed" value={data.retakes.failed} />
          <Stat label="Uploaded" value={data.retakes.total} />
        </div>
      </Card>

      <Disclosure summary="Weight model fit (paper Table 12)">
        <WeightModelTable fit={data.weight_model.last_fit} />
      </Disclosure>

      <Disclosure summary="Detector benchmarks (paper Tables 10–11)" meta="YOLO versions">
        <p className="subtle">Three YOLO versions, small scale, same deduplicated split of the public dataset. {b.table10.note} Best value in each row is highlighted.</p>
        <Table10 t={b.table10} />
        <h3 className="sub">Weighted scores (paper Table 11)</h3>
        <ScrollTable label="Weighted scores, paper Table 11">
          <table className="data">
            <thead><tr><th>Weighting (P / R / mAP50 / CPU)</th>{b.table11.models.map((m) => <th key={m} className="num">{m}</th>)}</tr></thead>
            <tbody>
              {b.table11.rows.map(([label, vals]) => (
                <tr key={label}><td>{label}</td>{vals.map((v, i) => <td key={i} className={`num ${v === Math.max(...vals) ? 'best' : ''}`}>{v}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
        <Notice kind="info">Deployed screening model: <strong>{b.deployed?.name}</strong>
          {b.deployed?.available ? ` (${b.deployed.classes.join(', ')})` : `, unavailable: ${b.deployed?.error}`}.
          Red sores is the weakest flag (AP50 0.30, trained as Aeromonas). More checked red-sore photos are the first improvement.</Notice>
      </Disclosure>

      {b.curve && (
        <Disclosure summary="YOLOv8s training run" meta="100 epochs">
          <p className="subtle">Final epoch: precision {fmtNum(b.final_epoch.precision, 3)}, recall {fmtNum(b.final_epoch.recall, 3)}, mAP50 {fmtNum(b.final_epoch.map50, 3)}, mAP50-95 {fmtNum(b.final_epoch.map50_95, 3)} (validation split).</p>
          <LineChart rows={b.curve} x="epoch" xLabel="epoch"
            series={[{ key: 'precision', label: 'Precision' }, { key: 'recall', label: 'Recall' },
              { key: 'map50', label: 'mAP50' }, { key: 'map50_95', label: 'mAP50-95' }]} />
          <div className="bench-images">
            {b.images.map((n) => (
              <ApiLink key={n} href={`/api/benchmarks/${n}`} target="_blank" rel="noreferrer">
                <ApiImage src={`/api/benchmarks/${n}`} alt={n.replace(/[_.]/g, ' ')} loading="lazy" />
                <span className="xs">{n.replace(/\.(png|jpg)$/, '').replace(/_/g, ' ')}</span>
              </ApiLink>
            ))}
          </div>
        </Disclosure>
      )}
    </div>
  );
}
