# Aqua Scan (Tilapiers) design system: iOS-style app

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

## 0. Two skins

- **Signed-in app** (every route except the two below): iOS-style, defined in `frontend/src/app-ios.css` and scoped to
  `body.app-ios`, which `AppSkin` in `Shell.jsx` sets. Where this section disagrees with sections 1 to 4, this section wins.
- **Landing and Login**: the older "Friendly pond" look described in sections 1 to 4. Frozen, see section 8.

| Part | Signed-in app rule |
|---|---|
| Page | `#f2f2f7` light, black dark. Content sits in white / `#1c1c1e` groups with no border and no shadow |
| Tint | One: teal `#00756b`, dark `#40d0be`. Used for actions, links and the active tab only |
| Status | Coloured icon plus word. No pill, no tinted box |
| Text sizes | Six tokens: large title 34, title 26, title 3 20, body 17, sub 15, foot 14 (px at a 16px base) |
| Type | Allo with `ROND` 0. SF Pro is licensed for Apple platforms only, so it is not bundled |
| Radius | Groups 16, fields 14, small items 10, sheets 28, buttons fully round |
| Rows | Inset 0.5px hairlines, chevron on the right, value in grey |
| Fields | Filled (`--surface-2`), 50px tall, 1px `--input-border` at rest (3:1, findable in sun), teal border plus a 3px soft ring on focus. Selects carry an up-down chevron. On phones, stacked fields are split by inset hairlines |
| Switches | `Toggle` in `ui.jsx`: 51 x 31 track, 27px white knob, teal when on. The control is a real checkbox |
| Segments | One pill slides between options (`layoutId`), in a `--surface-3` track |
| Main action | On phones below 1024px, `.has-dock` + `.thumb-dock` rest the one main button just above the tab bar. 52 to 54px pill |
| Bars | Frosted glass (see Materials). Back link top left; the page title appears in the bar once the large title scrolls away |
| Tab bar | Flat, full width, four equal tabs. Hidden on phones while scanning (`body.is-scanning`); the save bar replaces it |

Materials (v2.6.0; a web approximation of Apple's vibrancy, built from CSS only):

| Material | Rule |
|---|---|
| Ambient wash | `AmbientWash` behind the top of a pond page and a scan. One mood at a time: `--mood-good` teal, `--mood-moderate` harvest gold, `--mood-critical` crimson, 0.10 light and about 0.14 dark. It fades out below the bar and at the sides, never shows an edge, never moves and never takes a tap |
| Mood card | The answer card carries the same mood in its top corner (`data-mood`). The wash repeats the status; the icon and word still say it |
| Glass | `--glass`: `saturate(1.9) blur(24px)` over a translucent tint, with `--specular`, a 0.5px inner top highlight. Only on things that float over content: top bar, tab bar, save bar, sheets, zoom controls, capsules. Never on a card in the page |
| Grain | `--grain`: inline SVG `feTurbulence`, 0.025 light and 0.035 dark, on mood cards, sheets and the viewfinder card. If you can see it at arm's length, it is too strong |
| Fallback | `prefers-reduced-transparency` turns all glass into solid surfaces |

- Contrast is measured with every glow at full strength behind the text: 4.5:1 or it does not ship (`e2e/sensory.spec.js`).
- Teal and status-coloured text does not sit straight on the wash. It goes on a card or in the bar.

Screen rules:
- Answer first: the result, then what to do, then figures. Method and thesis figures stay behind a row.
- No eyebrows, no hero banner, no empty statistics. If a value is missing, leave its row out.
- Home lists the sickest pond first. A count-only scan never hides an earlier health result.
- On phones, a long fish list shows only fish that need a look, with "See all N fish".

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
| Needs action | Needs care (everywhere except Results & accuracy; the stored label is unchanged) |
| Normal | Healthy (same exception) |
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
| `page.fade` | 140ms, opacity only | switching between the four tabs |
| `page.push` | stiffness 380, damping 34; x 16 → 0, opacity | going deeper: a pond, a scan, a settings page. Going back comes from x -16 |
| `slide` | 300ms, ease-out `[0.16, 1, 0.3, 1]` | opening and closing rows (see below) |
| `stagger` | 45ms between children, item y 12 → 0 | pond cards, pond list, results |
| `spring.press` | stiffness 500, damping 30; `whileTap` scale 0.97 | buttons, cards, nav items |
| `spring.sheet` | stiffness 380, damping 36; y 100% → 0 | bottom sheet |
| `spring.pill` | stiffness 420, damping 32, `layoutId` | segmented controls, active item in the desktop sidebar |
| `count` | 0.9s ease-out on first show, at most 0.25s after that | `AnimatedNumber` count-up |
| `scan` | 1.6s, ease-in-out, repeat, mirror | scan beam while the AI runs |
| `spring.pop` | `SPRING_POP`, scale and opacity, once | a new result card (`ResultPop`), the stepper number (`PopNumber`) |
| `capsule` | in: y -20 → 0, scale 0.92 → 1, spring. Out: 160ms | floating notifications |
| `check` | two strokes, 110ms then 200ms, once | `DrawnCheck` in good capsules and beside "Scan result" after saving |
| `finder` | 700ms, once per hover or focus | pulse on the viewfinder corners. Never while idle |
| `reveal` | 0.5s, y 18 → 0, once, 15% in view | landing sections |

Rows that open (`<details>`, "See all N fish") never animate height. The layout changes once, then everything below
slides from its old place to its new one with `transform`, and the new content fades in (`lib/slide.js`). The browser
still owns the open state, so keyboard and screen readers work as usual.

Exit is faster than enter (sheets close in ~180ms). Nothing loops forever except the scan beam and sonar ring,
which exist only while a photo is being analysed.

Hover (only inside `@media (hover: hover)`, so a tap never leaves a stuck state): rows tint and their chevron moves 2px
right; filled and soft buttons lift 1px with a tinted halo; photos zoom to 1.015 inside their rounded frame. Hover uses the
separate `translate` and `scale` properties, so it never fights the spring on `transform`. The halo fades with `opacity`.

Components live in `frontend/src/components/Motion.jsx`: `PageTransition`, `StaggerList`, `StaggerItem`,
`AnimatedNumber`, `ScanningOverlay`, `ConfirmProvider` / `useConfirm` (the `ConfirmSheet`), `PressScale`,
`Reveal`, `AmbientWash`, `ResultPop`, `PopNumber`.

### Sound

`frontend/src/lib/soundFx.js` makes every sound with the Web Audio API. No audio files, no network. Quiet by design:
gain never above 0.12, 20 to 140ms.

| Cue | Sound | When |
|---|---|---|
| `playTap` | 22ms soft tick | − / +, switches, segments, bottom tabs |
| `playShutter` | 45ms camera click | Take or choose photo |
| `playScanSuccess` | 110ms, two notes: a rising fifth, or a calm double tone for `'alert'` | the AI finishes |
| `playComplete` | 140ms rising triad | a scan is saved |
| `playError` | 60ms low thud | a save or check fails |

- Sound only confirms what the screen already says. It never carries news alone, and an alert is never an alarm.
- Settings, General, "Sound effects" turns it off. The choice stays on the phone (`aquascan_sound_fx`, on by default).
- Nothing plays before the first touch. If audio is blocked or missing, the app stays silent and logs nothing.

## 7. Components

- **Tab bar and top bar**: see section 0.
- **Pond row** (Home): latest photo or status icon, pond name, status, one line with the check date.
- **Capture**: one "Take or choose photo" button, with the short guide framed by viewfinder corners. While the AI works the photo preview shows the `ScanningOverlay` with
  "Checking your photo…". After a result it shrinks to "Take or choose another photo" below the result.
- **Single-fish result**: photo, one verdict ("Healthy tilapia", "Skin erosion found", "Red sores found"), how sure, one
  guidance sentence, then rows for technical details, the other side, and weight and length.
- **Batch result**: "12 tilapia counted", the annotated photo (tap for `PhotoZoom`), the − / + count, a closed fish list.
- **Count stepper**: only while the scan is a draft. The big number becomes the person's count ("15 tilapia") and the line
  under it always tells the truth about the AI: "AI counted 11 · Adjusted +4". Reset is one tap. That line is always present,
  so the buttons never move under the thumb. A saved scan shows both numbers, without buttons.
- **PhotoZoom**: the photo grows from where it was tapped, on black in both themes. Tap or the zoom button goes 2.5x closer,
  then drag to look around. Done at the bottom, a tap beside the photo, Escape or Android Back closes it.
- **ConfirmSheet**: bottom sheet on phones, centred dialog on desktop; the sheet is glass over a plain dark scrim; title, one sentence,
  a primary (or danger) confirm and a Cancel, stacked, 52px each. Escape, backdrop tap and, on phones, pulling the sheet down cancel; focus is trapped and returns to the
  trigger. It replaces every `window.confirm()`.
- **Notification capsule** (`useToast`): one glass pill, top centre, below the safe area. Icon plus a few words ("Scan saved",
  "11 tilapia counted", "Count updated to 15"). One at a time: a new one replaces the old, and repeated count changes update
  the same pill. Leaves after 3.2s (alerts 4.6s) or on a tap. Announced politely. A failed save says
  "Not saved." and why, and leaves the screen as it was, so the person can try again.

## 8. Frozen and preserved

- Landing (`/welcome`) and Login (`/login`) keep their layout, copy, palette, tag-and-class tree and every
  `.lp-*` / `.login-*` CSS rule. Their motion is added only through framer-motion props on existing elements
  (no new elements, no edited rules). Their type voice is set in `frontend/src/landing-type.css`, which holds only
  font, tracking, leading, eyebrow size and case; it never touches layout, colour or motion.
- Every route, `?tab=` deep link, CSV export, backup/restore, auto single/batch capture, the 1-tap mode switch,
  Side B capture and offline SQLite behaviour is unchanged. v2.5.0 also adds the batch count
  correction (`adjusted_count`) to the API and the offline store, with no database schema change.
- v2.6.0 is look, sound and motion only: no change to the models, the API, the database or the Android code.
