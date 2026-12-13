# Inside-App Mobile UI De-clutter Implementation Plan

> **For agentic workers:** Phase 2 runs via T3 `delegate_task`: a bake-off (Neon vs Claude Opus, separate worktrees), then Neon builds, Codex writes TEST FILES ONLY, and there is a cross-family critique. Steps use checkbox (`- [ ]`) syntax. **Nothing in Phase 2 starts before the user approves this plan.**

**Goal:** Make every logged-in screen calm and mobile-first: one primary action per screen, the answer before the detail, and no sideways scrolling at 390 px. The look stays the existing Tilapiers teal `#0B5F59` / gold `#F2B84B`.

**Architecture:** Presentation-only refactor of the inside-app React pages, shared `ui.jsx` primitives and the inside-app rules in `styles.css`. No API, route, schema, offline-engine or native-plugin change. Progressive disclosure (`<details>` / expandable rows) replaces always-visible secondary content, and mobile card lists replace wide tables below 640 px (tables stay on desktop).

**Tech Stack:** React 18 + Vite, plain CSS tokens in `styles.css`, lucide-react icons, Capacitor Android (safe-area insets, native camera/share). Phase 2 adds dev-only `@playwright/test` + `@axe-core/playwright`.

**Spec:** the user's Phase 1 task message of 2026-12-13 (inside-app UI audit). Inputs: the Codex read-only audit and the Neon 390×844 / 1280×800 screenshots (paths in §8).

## Global Constraints

- **Frozen:** `frontend/src/pages/Landing.jsx`, `frontend/src/pages/Login.jsx`, and every `.lp-*` / `.login-*` rule in `styles.css` stay byte-identical. Phase 2 verifies this: `git diff --stat` on those files is empty, and `/welcome` + `/login` get a screenshot diff.
- **No contract change:** no edits to `backend/`, `frontend/src/offline/`, `frontend/src/lib/api.js`, `lib/camera.js`, `lib/nativeShare.js`, `lib/mobile.js` or `frontend/android/`. Same routes, same API calls, same response handling.
- **Brand:** keep the existing tokens (`--brand` teal family, gold accent, Geist / Geist Mono, both themes). No new colours, except fixing the light `--subtle` token to ≥ 4.5:1 on `surface-2/3`.
- **Density budget per screen (mobile 390×844, above the fold):** ≤ 1 primary button, ≤ 2 secondary actions, ≤ 1 notice, ≤ 3 status badges, and the screen's main answer visible without scrolling.
- **Touch:** every interactive element ≥ 44×44 px effective (`.btn.sm` becomes 44 px min-height on touch; icon buttons get `min-width: 44px`).
- **No horizontal document scroll** at 390 and 1280. Tables below 640 px render as card lists.
- **Accessibility:** keep the skip link and focus ring. `Field` wires `aria-describedby` for help/error. Settings navigation is keyboard-accessible (see D3). Photo upload status gets a live region.
- **Android:** safe-area insets, bottom nav, native camera, and the share sheet must behave exactly as now.

## 1. Diagnosis (Codex audit + screenshots)

| Screen | What clutters it today (390×844) |
|---|---|
| Shell | Topbar packs brand, Demo pill, theme, profile and logout into 358 px, and the icons can shrink below 44 px. The desktop topbar repeats a "Start scan" CTA that competes on Pond and during an active round (`Shell.jsx:117`). |
| Home | Greeting + paragraph + Start scan + **4 KPI tiles** + up to 2 notices push the pond cards below the fold. Readiness, weight and attention are repeated at farm and pond level (`Dashboard.jsx:24,52,96`). |
| Scan setup | **Start round is below the fold**; the date, days, fish count, photo source and notes are all open at once (`NewRound.jsx:68-101`). Photo instructions are repeated on the round page. |
| Active round | Progress labels + instruction notice + fish card. The sticky bar wraps into 2 rows above the bottom nav and can cover the fish controls (`Round.jsx:208`, `styles.css:1057`). Scale/ruler inputs are always open. |
| Completed round | 2–3 model/cutoff tags + a 4-stat card come before the answer. A **10-column fish table** scrolls sideways and puts "Your check" in column 10. |
| Ponds | The table hides Edit/Archive off-screen to the right. The empty state shows 2 primary "Add pond" buttons. |
| Pond | Start scan + Edit + Archive + (desktop) topbar Start scan is two CTAs to different places. The history table scrolls sideways. |
| Settings | 5 tabs, of which ~3 are visible. Tab scrollbar is hidden. The provisional-cutoff banner repeats what Home says. Tabs have no arrow keys and no linked panels. |
| Evaluation | It opens on a wide paper-benchmark table. The operator's own agreement numbers sit lower. |
| Profile | Two primary Saves; logout is repeated from the header. |
| Cross-cutting | `.btn.sm` 36 px, selects/thumbnails 36 px, segmented 40 px. Light `--subtle` contrast is 4.07–4.40 on tinted surfaces. Input borders are ~1.5:1. `Field` help/error are not bound. `Button` busy-disabled can be overridden by `...props` (`ui.jsx:91`). Native "Add fish" auto-scroll targets a web-only ID (`Round.jsx:173`). |

## 2. Visual direction

The inside of the app should have the same calm, editorial feel as `/welcome` and `/login`: generous 24 px section rhythm, one clear focal block per screen, quiet secondary text, and status shown as badges rather than walls of tiles. Each screen answers the operator's question first ("How are my ponds?", "What did this fish scan say?"); explanation and tuning sit one tap deeper. The teal is used for the single primary action and the active nav item, and gold only for "attention / provisional" accents.

## 3. Screen-by-screen before → after

**Shell (`Shell.jsx`, inside-app `styles.css`)**
- Mobile topbar: brand mark + page title on the left, **one account button** on the right that opens a sheet with Profile, Theme and Log out. The Demo pill becomes a small dot on the account button and a one-line row at the top of that sheet (see D2).
- Remove the global topbar "Start scan". Scan stays in the nav, and context CTAs live on Home and Pond.
- Bottom nav is unchanged (4 items, already ≥ 44 px). The active-round sticky bar sits above it in a single row (see Round).

**Home (`Dashboard.jsx`)** — *bake-off screen*
- Greeting (one line) and a single primary **Start scan** button.
- A **one-line farm summary** ("2 ponds · 1 needs attention · 908 kg standing") replaces the 4 KPI tiles. Tapping it expands the full numbers (see D1).
- Pond cards come right after: name, Health badge, Readiness badge, last round date, and a "Resume draft" link when one exists.
- At most one notice. "Provisional cutoffs" moves into the summary's expanded detail and the Settings › Cutoffs header.

**Scan setup (`NewRound.jsx`)**
- One step: a pond picker (large tappable rows). Directly under it sit the compact **Sampling board / No board** toggle (always visible) and the primary **Start round** button. Both must fit above the fold at 390×844.
- Date (defaults to today), days of culture, fish count, capture condition and notes go into a `<details>` "Round details (optional)". Values that change the assessment (days of culture, fish count) show a small "not set" hint in the summary line.
- Photo-taking tips appear once, on the round page, collapsed after the first fish.

**Active round (`Round.jsx` capture)** — *bake-off screen*
- A focused **Active Scan Card** per fish: two large Side A / Side B photo tiles with the annotated photo inside the tile once screened. Directly below sits the **output panel**: defect class + confidence, Health badge and, with the board on, length / area / est. weight / K in a 2×2 grid. A live region announces "Screening… / Side A screened: Skin erosion 82%".
- Scale weight / ruler length go under a "Manual measurements (optional)" `<details>`. Remove-fish moves into a "⋯" menu on the card.
- Sticky bar: a single row with primary **Add fish** and secondary **Finish round**; Discard moves into a "⋯" menu. It never overlaps the card, because the card gets bottom padding equal to the bar plus nav height.
- Fix the native auto-scroll to the new fish card (target the card ID, not the web input ID).
- Below 640 px, the 3-step stepper becomes a compact "Step 2 of 3 · Photograph and weigh" line, which fixes the squashed circle. Photo-check alerts ("Retake needed") span the card's full width under both photo tiles instead of sitting in a half-width column.

**Completed round (`Round.jsx` results)**
- Lead with an answer block: Health + Readiness badges, average weight, biomass. The model/cutoff tags and threshold explanation go under "How this was calculated" `<details>`; the criteria list goes under "Readiness criteria".
- Below 640 px, the fish table becomes a **fish list**: each row shows code, status badge and "Your check" select. Tapping a row expands its photos, length, weights and K. Desktop keeps the table.
- "Export this round (CSV)" stays as the one secondary action in the header. "Your pond check (optional)" stays collapsed.

**Ponds / Pond (`Ponds.jsx`, `Pond.jsx`)**
- Ponds below 640 px is a card list (name, setup, stocked, fish count) with an "⋯" menu (Edit, Archive). One "Add pond" button; the empty state shows only its own CTA.
- Pond: header with name + badges, one primary **Start scan for this pond**, and Edit/Archive in a "⋯" menu. The growth chart stays. History below 640 px is a list (date, health, readiness) linking to the round.

**Settings (`Maintenance.jsx`)**
- Opens on a **section index** (list rows: Cutoffs, Weight model, Sampling board, Backup & restore, Help pages, Results & accuracy). Each row opens its panel with a back link (deep-linkable `?tab=`), replacing the 5-tab strip (see D3).
- Cutoffs panel keeps its sticky Save. The provisional banner appears only here, and history goes in `<details>`.

**Evaluation (`Evaluation.jsx`)** — the operator's agreement + measurement-error cards come first, exports grouped in one "Export" row, and paper benchmarks and training charts under `<details>`. Benchmark tables become scrollable regions with a visible hint (no document overflow).

**Profile (`Profile.jsx`)** — the name field stays visible. "Change password" is a `<details>` with its own Save. Remove the duplicate logout (the account sheet has it). The FAQ/About links stay.

**Shared (`ui.jsx`, `Status.jsx`, `Assessment.jsx`)**
- `Field`: bind `aria-describedby` to help/error.
- `Button`: busy always disables, so `...props` can't re-enable it.
- New tiny primitives: `Disclosure` (styled `<details>`), `ActionMenu` ("⋯" button with ≥44 px items, Escape and outside-click close, focus return), and `ResponsiveList` (table ≥ 640 px / cards < 640 px). They're reused rather than built per-page.
- `CriteriaList` announces "not available" for null instead of "not met".

## 4. Phase 2 execution (after approval)

> **Routing override (user, 2026-12-13). It supersedes Steps 1–4 below where they conflict.**
> - **No bake-off.** Claude Opus (`claudeAgent/claude-opus-5-5`, effort high) designs and builds ALL inside-app screens. It also adds the `@playwright/test` + `@axe-core/playwright` devDependencies and runs `npm run build`, `npx cap sync android` and `gradlew assembleDebug`.
> - **Codex** (`gpt-6.2-sol`, high) does all QA: TEST FILES ONLY.
> - **Neon** (`gemini-4-neon`, high) is used only for one lightweight cross-family diff + screenshot review at Step 4.
> - **Commits:** Step 0 is done (`8576e60` on `feat/single-operator`, not pushed), and work now runs on `feat/ui-declutter`. Ask before committing or pushing `feat/ui-declutter`.

- [ ] **Step 0: Checkpoint (Lead, ask first).** Commit the uncommitted single-operator refactor on `feat/single-operator` (39 files; tests 85/98 green, APK built). Worktrees branch from the commit, so this is required before Step 1. Then branch `feat/ui-declutter` from it. Do not push.
- [ ] **Step 1: Key-screen bake-off.** Two isolated worktrees from that commit, same brief: Home (`Dashboard.jsx`) + Active Scan Card (`Round.jsx` capture + output) + the minimal shared primitives/CSS they need. Builders: A `antigravity/gemini-4-neon` (high) and B `claudeAgent/claude-opus-5-5` (medium). Each delivers 390×844 + 1280×800 screenshots in dark and light, against the demo server. The lead shows both side by side and **the user picks**. The losing worktree is discarded (ask before deleting).
- [ ] **Step 2: Build the rest (Neon, in the winning style).** Shell, NewRound, completed Round, Ponds, Pond, Settings, Evaluation, Profile, plus the shared primitives. Skills: `vercel-react-best-practices`, `ui-ux-pro-max`. If Claude won the bake-off, Neon ports Claude's components and still builds the rest; Claude then does not review its own Step 1 code (Neon reviews it).
- [ ] **Step 3: QA (Codex, TEST FILES ONLY).** Skills `karpathy-guidelines`, `test-driven-development`. Add dev-deps `@playwright/test` and `@axe-core/playwright` (the `package.json` devDependency edit is done by Neon on Codex's request). Codex writes `frontend/e2e/*.spec.js` running against a built `dist` served by the demo FastAPI (`TILAPIERS_DEMO=1`, isolated `TILAPIERS_DATA_DIR`). For every inside-app route at 390×844 and 1280×800, in dark and light, it checks:
  - `scrollWidth <= clientWidth`;
  - every visible interactive element is ≥ 44×44;
  - ≤ 1 visible `.btn.primary` per screen;
  - an axe scan with 0 serious/critical violations.

  Scenarios cover: active round with fresh, failed and accepted photos; Ponds empty and two ponds; a long pond name; demo on and off. Plus unit tests for `Field` aria wiring, `Button` busy-disabled and `CriteriaList` null. Codex also runs `npm test`, `npm run lint`, `npm run typecheck`, and `pytest -q`. Frozen-file guard: `git diff --quiet -- frontend/src/pages/Landing.jsx frontend/src/pages/Login.jsx` plus a `/welcome` and `/login` screenshot equality check.
- [ ] **Step 4: Critique + build + verify.** A cross-family screenshot critique (`hallmark`, `web-design-guidelines`; max 2 rounds): Claude critiques Neon's screens (Neon critiques any Claude-built screen). Then Neon runs `npm run build && npx cap sync android && .\gradlew assembleDebug`. The Opus lead runs `verification-before-completion`: re-runs every command, reads the full diff, checks 390/1280 previews in both themes, and asks before commit/push.

## 5. Review Focus (failure modes no single screen test covers)

1. **Sticky action bar + bottom nav + Android insets** covering the last fish card or its focused input → Playwright scroll-into-view + bounding-box no-overlap check at 390×844, and an on-device check.
2. **A `<details>` hiding a required value** (days of culture / fish count) → collapsed summary shows "not set"; test asserts the hint.
3. **"⋯" ActionMenu keyboard/escape/focus return** → unit/e2e test that opens it, presses Escape, and focus returns to the trigger.
4. **Theme parity:** a new component styled only for dark → axe + screenshot in light for every route.
5. **Frozen pages regress through shared CSS** (`.btn`, tokens) → screenshot equality on `/welcome` and `/login` before/after.

## 6. Out of scope

Landing/Login; backend/offline/native code; new features; changing labels like "Refer to technician"; chart library changes.

## 7. Decisions — APPROVED 2026-12-13: D1, D2 and D3 as recommended (summary line, account sheet, section index)

- **D1 Home summary:** a one-line farm summary that expands (recommended) vs. 2-up compact KPI tiles.
- **D2 Mobile topbar:** brand + title + single account sheet (Profile / Theme / Log out / Demo info) (recommended) vs. keeping 3 icon buttons with 44 px fixed widths.
- **D3 Settings:** a section index list with deep-linked panels (recommended) vs. keeping tabs, made accessible (arrow keys, linked panels, visible scroll affordance).

## 8. Current screenshots

Neon captured 34 PNGs on 2026-12-13 under `C:\Users\james\AppData\Local\Temp\claude\31ee446c88478f40\d63852d3-5a18-4b75-ba5d-b269e599f46e\scratchpad\ui-audit\`. This folder is temporary, and Phase 2 re-captures the before-shots.

- **How they were taken:** demo server, dark theme. The data has a draft round `/rounds/10` (board on, F01 Side A uploaded, which gives a "Retake needed" alert) and the completed round `/rounds/5`.
- **Names:** `m390-<screen>[-scroll].png` and `d1280-<screen>[-scroll].png`. Screens: `home`, `sample`, `round-active`, `round-completed`, `ponds`, `pond`, `settings`, `evaluation`, `profile`.
- **Tools:** the 1280 shots were taken in headless Chrome, because the T3 preview tab could not be resized to 1280.

**What the screenshots add to §1:**

- **Page width:** no page scrolls sideways (`scrollWidth ≤ innerWidth` on all 9 screens at both sizes). The overflow is inside table wrappers only:
  - Ponds hides Stocked / Fish / Edit / Archive.
  - The round fish table runs to x=1335.
  - Evaluation shows only the `Metric` column, and "Weighted scores" is clipped mid-number.
- **Topbar icons:** theme / profile / logout are only **23 px wide** at 390 px (28 px on Ponds). They fail the 44 px target on every screen.
- **Active round at 390:**
  - The sticky bar wraps to 2 rows (~122 px) above the 66 px nav and covers the F01 photo slots. That is ~22 % of the screen height.
  - Step circle "3" is squashed into an oval.
  - The "Retake needed" alert is squeezed into a ~141 px half-width column (12 lines, 250 px tall).
- **Settings at 390:** the tab strip clips "Boa|rd" with no scroll cue. The sticky Save bar plus the nav add up to ~136 px of bottom chrome.
- **Desktop at 1280:** the topbar "Start scan" gives 2 identical teal Start scan buttons on Pond, and competes with Add pond, Add fish and Save. No sidebar item is highlighted on `/evaluation`. Profile's Help links repeat the sidebar.
- **Above-the-fold counts at 390 (buttons / notices / badges):**
  - Home 4/1/2
  - Active round **7/2/1**
  - Completed round 4/0/6
  - Settings **8/1/1**
  - Pond 6/0/4
