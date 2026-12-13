import { Link } from 'react-router-dom';
import {
  ArrowRight, Camera, CheckCircle2, ClipboardCheck, Download, Eraser, LineChart, Ruler, Scale, ShieldCheck,
} from 'lucide-react';
import { FishMark, ThemeToggle } from '../components/Shell';
import { useAuth } from '../lib/auth';

const PROOF = [
  { value: '0.90', label: 'detector precision on held-out test photos' },
  { value: '~150 ms', label: 'to screen one photo on a laptop CPU' },
  { value: '5', label: 'harvest indicators checked every round' },
  { value: '20', label: 'fish per sampling round, both sides' },
];

const STEPS = [
  {
    icon: Camera,
    title: 'Photograph each fish on the board',
    body: 'Lay each sampled fish on the printed measuring board and take a photo of both sides with your phone. The four corner markers give every photo its scale.',
  },
  {
    icon: Ruler,
    title: 'Tilapiers screens and measures',
    body: 'A YOLOv8 model flags visible skin erosion and red sores. Length and body area come from the board, and a length–weight regression turns them into grams.',
  },
  {
    icon: CheckCircle2,
    title: 'See immediate results and export',
    body: 'Each fish shows its defect flag, confidence, health status, and estimated weight right away. Complete the round for pond Health, Harvest readiness, and CSV export.',
  },
];

const SCAN_OUTCOMES = [
  'Annotated photo with visible-defect boxes and confidence score',
  'Fish health status (Normal, Watch, or Refer to technician) right below the photo',
  'Length, body area, estimated weight, and condition factor K when board mode is on',
  'One-tap round CSV export plus optional verified checks for accuracy tracking',
];

function HeroPreview() {
  return (
    <div className="lp-preview" aria-hidden="true">
      <div className="lp-window">
        <div className="lp-window-bar"><i /><i /><i /><span>tilapiers · Fish 7 of 20</span></div>
        <div className="lp-shot">
          <img src="/landing/fish-erosion.jpg" alt="" width="452" height="309" />
          <span className="lp-box"><b>Skin erosion · 78%</b></span>
        </div>
        <div className="lp-measure">
          <div><small>Length</small><strong>28.5<em>cm</em></strong></div>
          <div><small>Weight</small><strong>329<em>g</em></strong></div>
          <div><small>Condition K</small><strong>1.42</strong></div>
        </div>
      </div>

      <div className="lp-float lp-float-pond">
        <div className="lp-float-head">
          <strong>Pond 1 · Earthen</strong>
          <span className="badge tone-good"><CheckCircle2 size={14} />Ready</span>
        </div>
        <svg viewBox="0 0 220 64" className="lp-spark">
          <defs>
            <linearGradient id="lpFill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="var(--primary)" stopOpacity="0.28" />
              <stop offset="1" stopColor="var(--primary)" stopOpacity="0" />
            </linearGradient>
          </defs>
          <line x1="0" x2="220" y1="14" y2="14" className="lp-target" />
          <path d="M4 60 L56 55 L110 42 L164 26 L216 9 L216 64 L4 64 Z" fill="url(#lpFill)" />
          <path d="M4 60 L56 55 L110 42 L164 26 L216 9" className="lp-line" />
          <circle cx="216" cy="9" r="4" className="lp-dot" />
        </svg>
        <div className="lp-float-stats">
          <span><b>351 g</b> avg weight</span>
          <span><b>527 kg</b> biomass</span>
        </div>
      </div>

      <div className="lp-float lp-float-queue">
        <ClipboardCheck size={18} />
        <div><strong>Instant fish result</strong><small>Defect flag + weight on capture</small></div>
      </div>
    </div>
  );
}

export default function Landing() {
  const { user } = useAuth();
  const primary = user
    ? { to: '/', label: 'Open your dashboard' }
    : { to: '/login', label: 'Try the live demo' };

  return (
    <div className="lp">
      <a href="#lp-main" className="skip-link">Skip to content</a>
      <header className="lp-nav">
        <div className="lp-container lp-nav-inner">
          <Link to="/welcome" className="brand" aria-label="Tilapiers home">
            <span className="brand-mark"><FishMark /></span>
            <span>Tilapiers</span>
          </Link>
          <nav className="lp-links" aria-label="Product">
            <a href="#how">How it works</a>
            <a href="#features">Features</a>
            <a href="#scan-result">Scan → result</a>
          </nav>
          <div className="lp-nav-actions">
            <ThemeToggle />
            {!user && <Link to="/login" className="btn ghost lp-hide-sm">Log in</Link>}
            <Link to={primary.to} className="btn primary">{user ? 'Dashboard' : 'Try the demo'}</Link>
          </div>
        </div>
      </header>

      <main id="lp-main">
        <section className="lp-hero">
          <div className="lp-container lp-hero-grid">
            <div className="lp-hero-copy">
              <span className="lp-eyebrow"><span className="lp-dot-live" />For Nile tilapia grow-out ponds</span>
              <h1>Know which fish are sick, how heavy they are, and when to harvest.</h1>
              <p className="lp-lede">
                Photograph 20 fish on a measuring board. Tilapiers flags visible skin defects, estimates each
                fish’s weight, and tells you whether the pond is ready to harvest, round after round.
              </p>
              <div className="lp-cta">
                <Link to={primary.to} className="btn primary lp-btn-lg">{primary.label}<ArrowRight size={18} aria-hidden="true" /></Link>
                <a href="#how" className="btn lp-btn-lg">See how it works</a>
              </div>
              <p className="lp-trust">
                <ShieldCheck size={16} aria-hidden="true" />
                Built with BFAR technicians. Runs in the browser of the phone you already carry to the pond.
              </p>
            </div>
            <HeroPreview />
          </div>
        </section>

        <section className="lp-proof" aria-label="Results">
          <div className="lp-container lp-proof-grid">
            {PROOF.map((p) => (
              <div key={p.label}>
                <strong>{p.value}</strong>
                <span>{p.label}</span>
              </div>
            ))}
          </div>
        </section>

        <section id="how" className="lp-section">
          <div className="lp-container">
            <div className="lp-head">
              <span className="lp-kicker">How it works</span>
              <h2>From the pond to a decision in three steps.</h2>
            </div>
            <ol className="lp-steps">
              {STEPS.map(({ icon: Icon, title, body }, i) => (
                <li key={title}>
                  <span className="lp-step-num">{String(i + 1).padStart(2, '0')}</span>
                  <Icon size={22} aria-hidden="true" className="lp-step-icon" />
                  <h3>{title}</h3>
                  <p>{body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section id="features" className="lp-section lp-section-tint">
          <div className="lp-container">
            <div className="lp-head">
              <span className="lp-kicker">Features</span>
              <h2>The numbers a pond manager asks for, from a phone photo.</h2>
            </div>
            <div className="lp-bento">
              <article className="lp-tile lp-tile-photo">
                <div className="lp-tile-copy">
                  <Eraser size={20} aria-hidden="true" />
                  <h3>Skin-defect screening</h3>
                  <p>Each fish is marked Healthy, Skin erosion or Red sores, with the model’s confidence and a clear
                    health status. It screens; it does not diagnose.</p>
                </div>
                <figure className="lp-tile-img">
                  <img src="/landing/fish-healthy.jpg" alt="A healthy Nile tilapia on a white board, screened as Healthy" width="640" height="640" />
                  <figcaption className="badge tone-good"><ShieldCheck size={14} aria-hidden="true" />Healthy · 94%</figcaption>
                </figure>
              </article>

              <article className="lp-tile">
                <Scale size={20} aria-hidden="true" />
                <h3>Weight without a scale</h3>
                <p>Length and body area from the board feed a regression fitted on your own weighed fish.</p>
                <div className="lp-mini-stat"><strong>329 g</strong><span>estimated · 28.5 cm</span></div>
              </article>

              <article className="lp-tile">
                <ClipboardCheck size={20} aria-hidden="true" />
                <h3>Harvest readiness</h3>
                <ul className="lp-checks">
                  <li><CheckCircle2 size={16} aria-hidden="true" />80% of fish at 300 g or more</li>
                  <li><CheckCircle2 size={16} aria-hidden="true" />Weight CV 13%, under 25%</li>
                  <li><CheckCircle2 size={16} aria-hidden="true" />Condition factor K 1.47</li>
                </ul>
              </article>

              <article className="lp-tile lp-tile-wide">
                <div>
                  <LineChart size={20} aria-hidden="true" />
                  <h3>Growth curve per pond</h3>
                  <p>Every completed round adds a point. Tilapiers fits the curve and shows when the pond
                    crosses your target size.</p>
                </div>
                <svg viewBox="0 0 320 120" className="lp-growth" aria-hidden="true">
                  <line x1="0" x2="320" y1="30" y2="30" className="lp-target" />
                  <text x="4" y="24">target 300 g</text>
                  <path d="M10 112 C 80 106, 130 92, 180 70 S 270 26, 312 14" className="lp-line" />
                  {[[10, 112], [80, 104], [150, 84], [230, 46], [312, 14]].map(([x, y]) => (
                    <circle key={x} cx={x} cy={y} r="4.5" className="lp-dot" />
                  ))}
                </svg>
              </article>

              <article className="lp-tile">
                <Download size={20} aria-hidden="true" />
                <h3>Your data, exportable</h3>
                <p>Download fish and round records as CSV for reports, audits or your own analysis.</p>
              </article>
            </div>
          </div>
        </section>

        <section id="scan-result" className="lp-section">
          <div className="lp-container">
            <div className="lp-head">
              <span className="lp-kicker">Scan → result</span>
              <h2>One operator, immediate output at the pond.</h2>
            </div>
            <div className="lp-flow">
              <div className="lp-flow-copy">
                <span className="lp-flow-icon"><Camera size={20} aria-hidden="true" /></span>
                <h3>From camera shutter to fish readout in one screen</h3>
                <p>
                  Log in once, pick a pond, and photograph each fish. Failed photos explain why to retake on the spot;
                  accepted photos display the screening badge, health status, and board measurements right away.
                </p>
              </div>
              <ul className="lp-checks">
                {SCAN_OUTCOMES.map((item) => (
                  <li key={item}><CheckCircle2 size={16} aria-hidden="true" />{item}</li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        <section className="lp-section">
          <div className="lp-container">
            <div className="lp-band">
              <div>
                <h2>See it on a real pond record.</h2>
                <p>The demo has two seeded ponds with five rounds each. Sign in with the demo operator account and
                  upload your own photos.</p>
              </div>
              <Link to={primary.to} className="btn lp-btn-lg lp-btn-light">{primary.label}<ArrowRight size={18} aria-hidden="true" /></Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="lp-footer">
        <div className="lp-container lp-footer-inner">
          <div className="brand">
            <span className="brand-mark"><FishMark /></span>
            <span>Tilapiers<small>Fish health · weight · harvest</small></span>
          </div>
          <p>Screening and decision support only: not a diagnosis, and not a harvest decision.</p>
          <p className="subtle">College of Computer Studies, Technological Institute of the Philippines, in cooperation with BFAR. © 2026</p>
        </div>
      </footer>
    </div>
  );
}
