# Remove the Sampling Board + "Needs action" Implementation Plan

> **For agentic workers:** Lead (Claude Opus) builds production code natively; Codex (`gpt-6.2-sol`, high) writes TEST FILES ONLY and does a read-only review. `antigravity` is OFFLINE — not used. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Every scan is direct fish screening (no ArUco board, no homography, never "Board marker missing"), and the severe status reads **"Needs action"** everywhere, while old databases and backups keep loading unchanged.

**Architecture:** The board branch is deleted from all three pipelines (FastAPI `vision/pipeline.py`, Android `VisionPipeline.kt`, offline `localApi.js` → AquaVision). Length / weight / K come only from the manual ruler and scale fields. Legacy data is handled by idempotent migrations (backend `db.py`, offline `schema.js`) that run on open and after a restore, plus a display fallback in `Status.jsx`.

**Tech Stack:** FastAPI + SQLite + OpenCV (backend); React 18 + Vite + sql.js/Capacitor SQLite (offline); Kotlin + OpenCV 4.13 + ONNX Runtime (Android); node:test, Playwright + axe, pytest.

**Spec:** the user's task message of 2026-12-14 (Sampling Board removal + "Needs action" addendum).

**Branch:** `feat/remove-sampling-board`, created from `55a0a16` (the `feat/ui-declutter` commit, which was not pushed).

## Global Constraints

- `rounds.board_mode` column stays. New schema has `DEFAULT 0`, and every insert writes `0`. Existing rows are never rewritten. Existing tables keep their old DEFAULT, because SQLite cannot alter a default without rebuilding the table.
- Legacy `board_width_cm` / `board_height_cm` in the thresholds settings JSON and in backups are tolerated and ignored. `Thresholds.from_dict` already drops unknown keys, and so does the offline `normalizeThresholds`; tests pin both.
- `GET /api/board.pdf` and `GET /api/board.png` are removed and return 404.
- "Needs action" is the new label, verbatim. The word "technician" must not appear in any visible UI text. Internal identifiers stay unchanged: `tech_health`, `tech_signs`, `LEGACY_DEMO_USERNAMES`.
- Old `"Refer to technician"` values map to `"Needs action"` through an idempotent migration plus a display fallback.
- `Landing.jsx`, `Login.jsx` and the `.lp-*` / `.login-*` styles stay frozen unless D1 says otherwise.
- Preserve each file's line endings. `styles.css`, `Round.jsx`, `Dashboard.jsx` and `Evaluation.jsx` are CRLF.
- No push. Ask before committing this branch.

## Decisions for you (please answer before the build)

**D1: `Landing.jsx` / `Login.jsx` copy.** Landing mentions "measuring board" (×5), "four corner markers", "Refer to technician" and "Built with BFAR technicians". Login has one line: "Estimates weight from a photo on the measuring board".
- **(a) Keep frozen.** The public pages then still describe the board and the technician, which contradicts the in-app "no technician anywhere" rule.
- **(b) Recommended: text-only edits.** Only string literals change, about 8 lines; JSX structure, class names and styles stay untouched. The frozen-CSS guard still passes. The `/welcome` and `/login` pixel guards would be re-pointed to `55a0a16` + the copy diff: they become a DOM-structure check plus a CSS-block equality check, since the pixels must change.

**D2: `board.py`, `board_sheet.py`, `outline.py` (and Kotlin `detectBoard` / `measureOutline`).**
- **Recommended: delete.** Git history is the archive; nothing else imports them once the pipeline is board-free.
- **Alternative: move them to `backend/tilapiers/vision/_archive/`.** They would be unimported and untested, which is dead code that rots.

**D3: Where weight, length and K come from without the board.**
- **Recommended:**
  - **Weight** shown = scale weight. It is also used for the round's average weight, biomass and harvest readiness.
  - **Length** = ruler length.
  - **K** = 100·W/L³, only when both are entered.
  - With no manual values, nothing is shown: no "Board off" text.
- **Alternative:** also estimate weight from the ruler length alone with the provisional curve W = a·Lᵇ, labelled "estimated".

**D4: Dead photo-measurement features.** These need photo length and area, so they can never get data again: the Settings → "Weight model" regression fit, and the Evaluation cards "Length vs ruler" and "Weight vs scale".
- **Recommended:** leave them in this branch and only hide the two Evaluation cards when they have no data.
- **Alternative:** remove the Weight-model section now. That is a larger diff, best left to its own branch.

---

## File map

| Layer | File | Change |
|---|---|---|
| Backend vision | `backend/tilapiers/vision/pipeline.py` | `process_photo(img, t, screener, annotated_path)`: quality issues become notes, then screen the whole photo, annotate. The `board_mode` and `seg_model` params go. `merge_sides` is unchanged. |
| | `vision/board.py`, `board_sheet.py`, `outline.py` | Deleted (per D2). |
| | `vision/quality.py:42,44` | "the board" → "the fish" in two messages. |
| | `vision/screening.py` | Remove the unused seg-model loader. |
| Backend app | `api.py` | Drop the `board_sheet` import, `/board.png` and `/board.pdf`, the `board_mode` fields on the round models (an extra field sent by an old client is ignored), and the `segmentation` key in `/api/health`. |
| | `config.py` | Drop `seg_weights` / `TILAPIERS_SEG_WEIGHTS`. |
| | `.env.example` | Remove lines 14–15. |
| | `services.py` | <ul><li>`create_round` writes `board_mode: 0`.</li><li>`update_round` ignores `board_mode`.</li><li>`upload_photo` calls the new `process_photo`.</li><li>`_derive` uses the manual values (D3).</li><li>`round_assessment` weights = `scale_weight_g`.</li><li>`check_thresholds` drops the board-size check.</li><li>`restore_zip` calls `db.migrate_legacy()` after copying.</li></ul> |
| | `db.py` | <ul><li>Schema `board_mode INTEGER NOT NULL DEFAULT 0`.</li><li>New idempotent `_rename_refer_label()`.</li><li>Public `migrate_legacy()` wraps both rename passes.</li></ul> |
| | `rules/health.py` | `REFER = "Needs action"`; docstring and reason copy without "technician". |
| | `rules/thresholds.py` | Remove the board fields, the POSITIVE entries, `GROUPS["board"]` and the labels. |
| | `rules/evaluation.py`, `rules/harvest.py` | Default label and copy. |
| | `seed.py` | New `FAQS` / `ABOUT` (no board, no technician); demo rounds `board_mode: False`; content migration (see Task 2). |
| Offline | `offline/schema.js` | DEFAULT 0, plus an idempotent `"Refer to technician"` rename and content migration in `migrateSchema`. |
| | `offline/rules/health.js`, `evaluation.js`, `harvest.js`, `thresholds.js` | Same as the backend. |
| | `offline/localApi.js` | Create writes 0; `processPhoto` without board args; `_derive` per D3; assessment weights; restore → migrate. |
| | `offline/seed.js` | Same copy as the backend `seed.py`. |
| | `lib/aquaVision.js`, `lib/visionPostProcess.js` | Drop the `boardMode` / `boardWidthCm` / `boardHeightCm` options and the `*_BOARD_*` constants. |
| Android | `vision/VisionPipeline.kt` | Remove `detectBoard`, `measureOutline`, `borderMedianLab`, `medianFromHist`, the `ArucoDetector` import and the `BoardDetection` class. Quality issues become notes. Annotate the whole image. |
| | `vision/AquaVisionPlugin.kt` | Ignore `boardMode` / `board*Cm` when sent. |
| | `vision/VisionModels.kt` | Remove the board constants, `BoardInfo` and `OutlineMeasurement`. `PipelineResult` keeps `board: null` / `outline: null` in its JSON so the shape is unchanged. |
| UI | `pages/NewRound.jsx` | Remove the Segmented toggle, the print link and the warning; never send `board_mode`. Start round stays above the fold. |
| | `pages/Round.jsx` | <ul><li>Remove the "Board off…" text, the "Board on/No board" meta and the "No board: screening only" tag.</li><li>One photo-tips text.</li><li>`Measure` is rendered when the fish has any of `ruler_length_cm` / `scale_weight_g` / `length_cm` / `est_weight_g`; historical board rounds keep their values.</li><li>Status options use `HEALTH_LABELS`.</li></ul> |
| | `pages/Maintenance.jsx` | Remove the `board` section, the `Board()` panel and its PANELS entry; "BFAR technician" → "BFAR". |
| | `pages/Pond.jsx` | Remove both "No board" tags. |
| | `pages/Dashboard.jsx` | Compare `normalizeHealth(x) === NEEDS_ACTION` (from `lib/labels.js`); copy "Watch or Needs action", "confirmed with BFAR". |
| | `components/Status.jsx` | `'Needs action'` entry, plus `normalizeHealth(v)` mapping `'Refer to technician'` → `'Needs action'`, used by `HealthBadge`. |
| | `lib/labels.js` (new) | `export const NEEDS_ACTION = 'Needs action'; export const HEALTH_LABELS = ['Normal','Watch',NEEDS_ACTION]; export function normalizeHealth(v)`. Imported by `Status.jsx`, `Round.jsx` and `Dashboard.jsx`, so the literal lives in one place. |
| | `styles.css` | Remove `.board-preview`; update the comment at line 1334. |
| Docs | `README.md` | Remove the board sections. |

## Review Focus (Codex pins each in a test)

1. **Old DB opened by the new build:**
   - fish with `status='Refer to technician'`, `rounds.tech_health` with that value, `snapshot_json` that contains it, and `board_mode=1` rounds.
   - Expected: it loads, the label becomes "Needs action", running the migration twice is a no-op, and the completed board round still shows its stored length and weight.
2. **Old backup restored:**
   - legacy thresholds JSON with `board_width_cm`, and legacy statuses.
   - Expected: the restore succeeds, the thresholds load, and the labels are migrated.
3. **Legacy draft round with `board_mode=1`:** a new photo upload is screened directly and is never rejected with "Board marker missing".
4. **Poor-quality photo** (dark or blurry): it is screened anyway, and the quality issue is shown as a "Quality note:" reason rather than a rejection.
5. **Old client** sends `board_mode: true` to `POST /api/rounds` or to the offline `createRound`: the request is accepted, the round is stored with `board_mode = 0`, and the response has `board_mode: false`.

---

### Task 0: Checkpoint — DONE
- [x] `feat/ui-declutter` committed as `55a0a16` (no push); branched `feat/remove-sampling-board`.
- [x] Removed `%TEMP%\tilapiers-shots-data` and `%TEMP%\tilapiers-before`. The `node_modules` junction was unlinked with `rmdir` first; the real `node_modules` still has 194 directories.

### Task 1: Backend pipeline is board-free

**Files:** `vision/pipeline.py`, `vision/quality.py`, `vision/screening.py`, `api.py`, `config.py`, `services.py` (upload, create/update round, `check_thresholds`), `rules/thresholds.py`, `.env.example`; delete `board.py`, `board_sheet.py`, `outline.py`.

**Interfaces:**
- Produces `pipeline.process_photo(img, t, screener, annotated_path) -> dict`, with the same keys as today: `board` and `outline` are always `None`, `length_cm` / `area_cm2` are always `None`.

- [ ] Run `pytest -q`. Expected: FAIL in the board tests that Codex will rewrite in Task 6. Note the list.
- [ ] Implement as in the file map.
- [ ] `git grep -n -i "aruco\|homograph\|board_sheet\|Board marker" backend/tilapiers` → empty.

### Task 2: "Needs action" plus legacy migration (backend)

**Files:** `rules/health.py`, `rules/evaluation.py`, `rules/harvest.py`, `db.py`, `services.py` (`restore_zip`, `_derive`, `round_assessment`), `seed.py`.

**Interfaces:**
- Produces `Database.migrate_legacy()`. It is idempotent. It runs `_rename_disease_labels()` and then `_rename_refer_label()`, which:
  - updates `fish.status` and `rounds.tech_health`;
  - REPLACEs `"Refer to technician"` with `"Needs action"` in `fish.reasons_json`, `rounds.snapshot_json` and `content.body_md`;
  - resets a `content` row to the new seed copy when its body still contains `"sampling board"`. That marks it as unedited legacy seed copy; a user-edited body has the substitutions applied instead.
- Produces `Services._derive`, which per D3 sets `est_weight_g = None`, uses `k = condition_factor(scale_weight_g, ruler_length_cm)`, and keeps the status rule unchanged.

- [ ] Implement.
- [ ] Call `migrate_legacy()` from `Database.__init__` (replacing the direct call) and at the end of `restore_zip`.

### Task 3: Offline engine mirrors Tasks 1–2

**Files:** `offline/schema.js`, `offline/localApi.js`, `offline/rules/{health,evaluation,harvest,thresholds}.js`, `offline/seed.js`, `lib/aquaVision.js`, `lib/visionPostProcess.js`.

**Interfaces:**
- Produces `migrateLegacy(db)` in `schema.js`, with the same semantics as the backend `migrate_legacy`. `migrateSchema` calls it, and so does the restore path in `localApi.js`.
- Produces `normalizeProcessPhotoOptions({ photoPath, annotatedPath, detConf })`. Unknown `board*` keys are ignored, not rejected.

- [ ] Implement.
- [ ] Run `npm test`. Expected: only the board-specific tests that Codex rewrites in Task 6 fail.

### Task 4: Android `AquaVision`

**Files:** `VisionPipeline.kt`, `AquaVisionPlugin.kt`, `VisionModels.kt`.

- [ ] Implement as in the file map. The JSON result shape is unchanged (`board` / `outline` are null).
- [ ] Run `npm run build && npx cap sync android && cd android && .\gradlew assembleDebug`. Expected: exit 0, and no `ArucoDetector` left in the sources.

### Task 5: UI and copy

**Files:** `NewRound.jsx`, `Round.jsx`, `Maintenance.jsx`, `Pond.jsx`, `Dashboard.jsx`, `Status.jsx`, new `lib/labels.js`, `styles.css`, `README.md`; plus `Landing.jsx` / `Login.jsx` only if D1 = (b).

- [ ] Implement.
- [ ] Check visible copy: `git grep -n -i "technician\|sampling board\|corner marker\|measuring board" frontend/src/pages frontend/src/components frontend/src/offline/seed.js backend/tilapiers/seed.py`. Expected: empty. If D1 = (a), Landing and Login are the exceptions.
- [ ] Run `npm run lint && npm run typecheck`. Expected: clean.

### Task 6: Codex QA (test files only) and read-only review

Codex updates these test files:
- `backend/tests/test_pipeline.py`, `test_vision.py`, `test_api.py`, `test_services.py`, `test_seed.py`, `test_rules_*.py`, `synth.py`;
- `frontend/src/lib/aquaVision.test.js`, `offline/localApi.test.js`, `offline/rules/rules.test.js`, `components/presentation.test.js`;
- `frontend/e2e/scenarios.spec.js`, `routes.spec.js`, plus `frozen-pages.spec.js` per D1.

Required assertions:
- **Board-free photo:** a synthetic fish photo with no markers returns `ok: true`, gets a top class, and has an annotated image. No reason contains "Board".
- **Removed endpoints:** `GET /api/board.pdf` and `/api/board.png` return 404.
- **New round:** `POST /api/rounds` with `board_mode: true` stores `board_mode = 0`.
- **The five Review Focus cases**, on both the backend and the offline engine.
- **"Needs action" end to end:** `health.fish_status` returns "Needs action" at or above `referral_conf`, and the old-DB fixture migrates. The migration is idempotent: running it twice gives identical row counts and values.
- **e2e (390 and 1280, light and dark):**
  - Scan setup has no "Sampling board" or "No board" control and no `a[href*="board.pdf"]`. Start round is above the fold at 390×844.
  - **A real screened-result panel:** create a round, upload `e2e` fixture photos for Side A and Side B, then assert that `.fish-result` shows the class badge with its %, the health badge and the annotated `<img>`. The manual measurement fields are empty, so there is no weight or K. After entering a scale weight and a ruler length, weight, length and K appear.
  - Settings has no "Sampling board" row.
  - `document.body.innerText` contains no `/technician/i` on every in-app route. On `/welcome` and `/login` too if D1 = (b).
  - axe still reports zero serious or critical issues.
- **Read-only review** of `git diff 55a0a16...HEAD -- ':!**/tests/**' ':!**/*.test.js' ':!frontend/e2e/**'`. It checks backward DB and backup compatibility, dead code (leftover imports, unused CSS, unused Kotlin helpers) and regressions, and reports findings by `file:line`.

### Task 7: Final verification (lead, `verification-before-completion`)

- [ ] Fix every Codex finding and audit Codex's tests: no `skip`, no tautological asserts, no weakened guards.
- [ ] Run each command and record its exit code:
  - `npm test`
  - `npm run lint`
  - `npm run typecheck`
  - `npm run build`
  - `npm run e2e`
  - backend `pytest -q`
  - `npx cap sync android`
  - `.\gradlew assembleDebug`
- [ ] Report to you, then ask before committing `feat/remove-sampling-board` or pushing anything.
