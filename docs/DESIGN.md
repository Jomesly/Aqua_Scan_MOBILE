# Aqua Scan (Tilapiers) design system: v2.3.1 "Friendly pond"

This file is the source of truth for how the app looks, reads and moves. Code follows this file; if the two
disagree, fix the code or update this file in the same change.

Audience first: **a tilapia farmer or caretaker at the pond edge**, holding a phone in one hand, often in bright
sun, often not a technical person. Second audience: thesis panelists and BFAR staff, who need every metric to be
reachable but not shouted.

Design read: *warm, calm consumer mobile app for outdoor farm work; one clear action per screen; plain words first,
figures one tap deeper.*
Dials: design variance 4 (gentle asymmetry, no experiments), motion intensity 5 (purposeful springs, no loops except
while the AI is working), visual density 4 (daily app, roomy).

---

## 1. Brand and palette (locked)

The Tilapiers palette is loved by its users. It is **not** up for redesign. Every colour goes through a token in
`frontend/src/styles.css`; no literal colours in components (the fish mark's gold is the single documented
exception, because it is the logo).

| Role | Light | Dark | Use |
|---|---|---|---|
| `--primary` (deep pond teal) | `#0b5f59` | `#4fd1bd` | primary actions, links, active nav, scan beam |
| `--accent` (harvest gold) | `#96600a` | `#f2b84b` | the one warm signal: harvest, "not set", demo badge |
| `--bg` (cool green-tinted neutral) | `#f4f7f6` | `#08110f` | page |
| `--surface` / `-2` / `-3` | `#fff` / `#f0f4f3` / `#e5ecea` | `#0f1b19` / `#14231f` / `#1b2e2a` | cards, wells, tracks |
| `--text` / `-muted` / `-subtle` | `#0c201d` / `#4a5f5b` / `#51635f` (in app) | `#e6f0ed` / `#a2b5b0` / `#879c97` | copy |
| `--good` | `#13703a` | `#5fd38d` | Healthy |
| `--moderate` | `#8a5300` | `#f2b84b` | Watch |
| `--critical` | `#b42318` | `#f7877d` | Needs care, skin erosion, red sores |
| `--unknown` | `#4b5b67` | `#9eadb8` | not checked yet |

Rules:
- Light and dark are designed together; nothing ships light-only. Theme comes from the saved choice, then the
  system setting.
- Contrast: body text 4.5:1 minimum on its own surface, large text and icons 3:1, focus ring 3:1. Status is
  always **icon + word + colour**, never colour alone.
- No pure black, no pure white text on teal (teal buttons use `--on-primary`), no purple-blue gradients, no neon
  glows. Depth comes from tinted shadows (`--shadow`, `--shadow-lg`) and a 1px hairline.

## 2. Typography

One family, five voices. The app is set in **Allo** (Josh Puckett, SIL OFL 1.1), a variable sans whose corners can go
from sharp to fully round. Warm round type greets the farmer; sharp type labels the data. **Geist Mono** stays for
thesis material only.

Axes, read from the font binary: `opsz` 9 to 32, `wght` 100 to 900, `ROND` 0 to 100. There is no slant axis; italics
come from the separate true oblique file.

| Voice | Token | opsz / ROND / weight | Tracking, leading | Used for |
|---|---|---|---|---|
| Display | `--type-display` | 32 / 85 / 760 | -0.028em, 1.12 | landing headline, Home greeting, page and pond titles, verdicts, brand |
| Metric | `--type-metric` | 32 / 78 / 780 (`-sm`: opsz 18) | -0.022em, tabular | "12 tilapia counted", stat values, confidence % |
| UI | `--type-ui` | 16 / 55 / 600 | -0.006em | buttons, nav, badges, card titles, sheet headings, field labels |
| Body | `--type-body` | 14 / 20 / 430 (400 in dark) | 0, 1.55 | paragraphs, tips, FAQs, About, inputs, timeline |
| Label | `--type-label` | 11 / 0 / 600 | +0.04em | eyebrows, table heads, stat labels, check dates |
| Mono | `--font-mono` | Geist Mono | 0, tabular | formulas, model terms, versions, evaluation tables, chart axes |

Rules:
- Pick a voice, never raw axis values. `font-variation-settings` does not merge, so every token sets both axes. The
  voice of each element is decided in one place: the "type voices" section at the end of `styles.css` (Landing and
  Login: `landing-type.css`). New elements can use the `.type-display`, `.type-metric`, `.type-ui`, `.type-body` and
  `.type-label` classes.
- Display and Metric are tracked tight, so they also set `word-spacing: var(--type-display-space)`. Without it, "sick,
  how" closes up.
- Body turns on `ss02`, which keeps I, l, 1 and 0, O apart. The louder voices turn it off.
- Capitals are for short eyebrows only, 12px or larger. Table heads and stat labels stay in sentence case, because
  units (g, cm, R²) have meaningful case.
- Italic is the true oblique, for scientific names (*Oreochromis niloticus*), quotes and asides. Never a slanted fake.
- Base size 16px. Page titles `clamp(1.75rem, …, 2.5rem)`.
- **Offline always.** Fonts are bundled from `frontend/src/assets/fonts/allo/` with their `OFL.txt`. No font CDN, no
  external `<link>` or `@import`.
- New copy never uses the em-dash. (A lone "—" still stands for "no value" inside data tables.)

## 3. Space, shape, elevation

- 4px base: 4, 8, 12, 16, 24, 32, 48.
- Radius rule: page cards 18px, hero cards 24px, controls 10 to 12px, status pills and nav pill fully round.
- Elevation, low to high: flat well (`--surface-2` + hairline) → card (`--shadow`) → hero card / floating nav /
  sticky bar (`--shadow-lg`) → bottom sheet (`--shadow-lg` + backdrop).
- Never a card inside a card for decoration. Wells (`--surface-2`) group figures inside a card.

## 4. Touch and layout (390 × 844 first)

- Primary actions are at least **52px** tall and full width on phones; every other control at least **44 × 44**.
- One primary (teal, filled) button visible per screen. Everything else is secondary, ghost or a pill.
- The thumb zone owns the important actions: floating bottom nav, sticky "Save & finish" bar, bottom-sheet
  confirmations.
- No horizontal scrolling on phones. Wide tables become card lists below 640px (`ResponsiveList`); multi-column
  history becomes a timeline.
- Desktop (≥ 1024px) keeps the sidebar with the same nav, icons and active treatment as the phone nav.

## 5. Words (plain English first)

| Instead of | Say |
|---|---|
| Sampling round | Scan, check |
| Needs action | Needs care (on Home pond cards; the round record keeps the formal label) |
| Count only | Count only, with "12 tilapia counted" beside it |
| Capture condition | Lighting |
| Days of culture | Days since stocking |
| Stocked or counted fish (N) | Estimated fish in pond |
| Standing biomass, Weight CV, Mean K | kept, but inside "Growth & detailed numbers" |
| Provisional | only inside the expanded figures, never on the first view |

Guidance sentences are one line, a verb first, no jargon: "No visible sores spotted. Keep monitoring normally."
Screening is never called a diagnosis.

## 6. Motion grammar (framer-motion)

Motion explains what changed; it never decorates. All motion animates **`transform` and `opacity` only**
(GPU-composited, zero layout shift), and the whole app sits inside `<MotionConfig reducedMotion="user">`.
With *reduce motion* on, content appears in its final state immediately and looping effects stop.

| Token | Value | Used for |
|---|---|---|
| `page` | 220ms, ease-out `[0.16, 1, 0.3, 1]`, y 10 → 0, opacity 0 → 1 | route change |
| `stagger` | 45ms between children, item y 12 → 0 | pond cards, pond list, results |
| `spring.press` | stiffness 500, damping 30; `whileTap` scale 0.97 | buttons, cards, nav items |
| `spring.sheet` | stiffness 380, damping 36; y 100% → 0 | bottom sheet |
| `spring.pill` | stiffness 420, damping 34, `layoutId` | active nav pill |
| `count` | 0.9s ease-out | `AnimatedNumber` count-up |
| `scan` | 1.6s, ease-in-out, repeat, mirror | scan beam while the AI runs |
| `reveal` | 0.5s, y 18 → 0, once, 15% in view | landing sections |

Exit is faster than enter (sheets close in ~180ms). Nothing loops forever except the scan beam and sonar ring,
which exist only while a photo is being analysed.

Components live in `frontend/src/components/Motion.jsx`: `PageTransition`, `StaggerList`, `StaggerItem`,
`AnimatedNumber`, `ScanningOverlay`, `ConfirmProvider` / `useConfirm` (the `ConfirmSheet`), `PressScale`,
`Reveal`.

## 7. Components

- **Floating bottom nav** (phones): Home, Scan, Ponds, Settings; an elevated rounded bar above the safe area. The
  active item sits on a teal-tinted pill that springs between items (`layoutId`). **Scan** is a filled teal circle
  so scanning is always one thumb tap away.
- **Top bar**: brand mark, friendly page title, theme toggle, account menu. A small gold "Demo" badge when demo
  data is loaded (no hover tooltip; the explanation lives in the account menu).
- **Quick scan hero** (Home): "Scan your fish", one line of help, the one primary button, and a "Continue your
  open check" pill when a draft exists.
- **Pond card**: pond name, one big status pill (Healthy / Watch / Needs care / Count only / Not checked yet), last
  check date and one plain sentence. No biomass, CV or "provisional" on the card.
- **Capture hero**: viewfinder corners in teal, the big "Take or choose photo" button, two hint chips
  (1 fish → Health check, 2+ fish → Count tilapia). While the AI works the photo preview shows the
  `ScanningOverlay` with "Checking your photo…".
- **Single-fish verdict card**: colour-coded header ("Healthy tilapia", "Skin erosion found", "Red sores found"),
  an animated confidence bar, one guidance sentence, Side A / Side B photo tiles, collapsible weight & length,
  and a quiet "Multiple fish? Count as batch" pill.
- **Batch result**: an `AnimatedNumber` hero ("12 tilapia counted"), the annotated photo (tap to open full size),
  a collapsible numbered fish list and a quiet "Only 1 fish? Check health" pill.
- **ConfirmSheet**: bottom sheet on phones, centred dialog on desktop; backdrop blur; title, one sentence,
  a primary (or danger) confirm and a Cancel. Escape and backdrop tap cancel; focus is trapped and returns to the
  trigger. It replaces every `window.confirm()`.
- **Progress**: "Pick pond → Scan photos → Save" with the current step highlighted.

## 8. Frozen and preserved

- Landing (`/welcome`) and Login (`/login`) keep their layout, copy, palette, tag-and-class tree and every
  `.lp-*` / `.login-*` CSS rule. Their motion is added only through framer-motion props on existing elements
  (no new elements, no edited rules). Their type voice is set in `frontend/src/landing-type.css`, which holds only
  font, tracking, leading, eyebrow size and case; it never touches layout, colour or motion.
- Every route, `?tab=` deep link, CSV export, backup/restore, auto single/batch capture, the 1-tap mode switch,
  Side B capture and offline SQLite behaviour is unchanged. This release touches `frontend/src/**` UI only.
