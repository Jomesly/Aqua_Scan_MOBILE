# Single Operator Account (Scan → Immediate Output) Implementation Plan

> **For agentic workers:** Execute with T3 `delegate_task` per the lead's brief: Neon builds (2 builders, disjoint files), Codex writes TEST FILES ONLY, Claude Opus audits. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Replace caretaker/technician/admin RBAC with one authenticated operator account, identically in the FastAPI backend and the offline Android engine, and streamline the UI to Dashboard → Scan → Immediate Output.

**Architecture:** Authorization collapses to "is there a valid session for an active user" (`current_user` / `requireAuth`). The `users.role` column stays (backup compatibility) but loses its CHECK constraint through an idempotent, transactional table rebuild, and nothing reads it. Technician *workflow* (review queue) is removed; technician *data* columns stay as optional "verified label" fields, which the future batching dataset needs as ground truth.

**Tech Stack:** FastAPI + sqlite3 (Python 3.11), React 18 + Vite, `@capacitor-community/sqlite`, `node:test` + `node:sqlite`, pytest.

**Spec:** the user's task message of 2026-12-13 (single-account refactor), DONE WHEN items 1–5.

## Global Constraints

- One account: username `operator`, full name `Operator`. Demo/offline password `operator123` (salted PBKDF2-SHA256, never stored plain). Non-demo backend password from env `TILAPIERS_OPERATOR_PASSWORD`, falling back to legacy `TILAPIERS_ADMIN_PASSWORD`, then `operator123`.
- Unauthenticated → `401` everywhere except `/api/system` and `/api/auth/login`. No endpoint may return `403` for a role reason; the string "Your role cannot do this." must not exist in prod code.
- Sessions unchanged: backend signed cookie/bearer (12 h, deactivated user → 401); offline random token, SHA-256 at rest, 12 h TTL, revoked on logout.
- Every SQL value parameterized (`?`). Migrations idempotent and inside one transaction.
- No new schema tables or columns. `ponds`/`rounds`/`fish`/`photos` unchanged.
- Desktop web against the Python backend must behave the same as offline Android (same routes, same response shapes).
- `upstream` (`Aqua_Scan`) never touched; no push without asking.

## Review Focus

1. **Existing on-device DB from Sprint 3** (has the 3 demo users plus the legacy CHECK): it must open, migrate, and log `operator` in, and old rounds and photos must stay readable. → Task 1/2 test `migrates_legacy_users_table`.
2. **Restoring an old backup zip** (legacy schema, no `operator` user) on the backend: the restore check must accept "≥1 active user" and the migration must run on reopen. → Task 1 test `restore_legacy_backup`.
3. **A logged-out request to a formerly admin-only mutating route** (`PUT /api/thresholds`, `POST /api/restore`, `PUT /api/content/faqs`, `POST /api/ponds`) must still return 401. → Task 1/2 parametrized test.
4. **A deactivated legacy account's old session token** must return 401. → Task 1/2 test.
5. **A scan with a failed/unusable photo** must still show the retake reason inline and must not show stale class/weight output. → Task 4 preview check.

---

### Task 0: Checkpoint (Lead)

- [ ] Sprint 3 is already committed (`7da2b55`) and the tree is clean. Create branch `feat/single-operator` from it. Do not push.

### Task 1: Backend single-account auth + migration (Builder 1)

**Files:** Modify `backend/tilapiers/{auth.py,api.py,services.py,db.py,seed.py,config.py}`. Tests (Codex): `backend/tests/{test_api.py,test_seed.py,test_services.py}`.

**Interfaces — Produces (backend == offline; Task 2 mirrors exactly):**
- `GET /api/system` → `demo_accounts: [{"username":"operator","password":"operator123"}]` in demo mode, else `[]`. No `role` key anywhere in API output (`/auth/me`, login, profile).
- Removed routes: `GET/POST /api/users`, `PATCH /api/users/{id}`, `GET /api/review/queue`.
- Kept, now any logged-in user: ponds CRUD, rounds/fish/photos, `POST /api/fish/{id}/review` (verified label), `POST /api/rounds/{id}/assessment`, thresholds PUT, weight-model fit/reset, backup/restore, content PUT, evaluation, `GET /api/export/{fish|rounds}.csv`.
- New optional query `GET /api/export/fish.csv?round_id=<int>` filters to one round (parameterized; non-int → 400/422).

- [ ] `auth.py`: delete `ROLES`. `api.py`: delete `require`, role constants, user routes and models, and the review queue. Every former `require(...)` becomes `Depends(current_user)`. Update the module docstring.
- [ ] `services.py`: `create_user(data)` ignores role and writes `role='operator'`. Delete `update_user`/`list_users` and the last-admin guard. Restore validation: "The backup has no active user." when `SELECT 1 FROM users WHERE active = 1` is empty. `export_csv(kind, round_id=None)`. Remove `ORDER BY role`.
- [ ] `db.py`: SCHEMA users becomes `role TEXT NOT NULL DEFAULT 'operator'` (no CHECK). Add `Database._drop_role_check()`, called in `__init__` before the commit. If `sqlite_master.sql` for `users` contains `CHECK (role IN`, then in one transaction: create `users_new` (new DDL) → `INSERT INTO users_new SELECT id, username, full_name, 'operator', pw_hash, active, created_at FROM users` → drop `users` → rename. Otherwise no-op. (No FKs reference `users`.)
- [ ] `seed.py`: fresh DB seeds only `operator` (password per Global Constraints). Existing DB without an `operator` user gets one. In demo mode, deactivate the legacy usernames `caretaker`, `technician` and `admin` (their passwords are public). In non-demo mode, leave legacy accounts active and untouched. Demo round seeding uses `"operator"` for `created_by`/`tech_by`/`reviewed_by`.
- [ ] Dashboard: drop `review_count` / the `review_queue()` call (`services.py:~474`).
- [ ] **Server-side session revocation (D4):** the token payload becomes `{"uid", "ep"}`, with `ep` = the integer in settings key `session_epoch:<uid>` (default 0; no schema change). `current_user` rejects a mismatched `ep` → 401. `logout` and `change_password` increment the epoch. Tokens issued before this change (no `ep`) are rejected → users log in once.
- [ ] `backend/.env.example`, `run-demo.ps1` banner: a single operator account and `TILAPIERS_OPERATOR_PASSWORD`.
- [ ] Health/FAQ copy per Decision D1. Replace "administrator" with "you" in the FAQ/About markdown.
- [ ] Verify: `cd backend && python -m pytest -q` exits 0 (after Codex's Task 5 updates). Smoke: `uvicorn` boots on a copy of a legacy DB, then operator login → 200 and `GET /api/dashboard` without a cookie → 401.

### Task 2: Offline engine parity (Builder 1, after Task 1, same agent)

**Files:** Modify `frontend/src/offline/{schema.js,db.js,seed.js,crypto.js,localApi.js}`.

- [ ] `crypto.js`: delete `ROLES`. `schema.js`: users DDL identical to Task 1. Export `migrateSchema(db)`, which does the same CHECK-detect-and-rebuild via `sqlite_master` inside a transaction, run from the existing init path before `seed`.
- [ ] `seed.js`: `DEMO_ACCOUNTS = [{ username: 'operator', password: 'operator123', full_name: 'Operator' }]`. Seed it if missing. Offline is always demo, so deactivate legacy `caretaker`/`technician`/`admin` and delete their session rows.
- [ ] `localApi.js`: delete `CARETAKER/TECH/ADMIN/SAMPLERS/REVIEWERS`, `requireRole`, user CRUD and the review-queue route. Every former `requireRole(...)` becomes `requireAuth()`. `/api/system` matches Task 1's shape. Strip `role` from user output; keep `updateUser` only for `/api/profile`. Drop dashboard `review_count` (`~:964`). Support `round_id` on the fish CSV.
- [ ] Verify: `cd frontend && npm test && npm run lint && npm run typecheck` exit 0.

### Task 3: Navigation, routes, Ponds page (Builder 2, parallel with Tasks 1–2; disjoint files)

**Files:** Modify `frontend/src/{main.jsx,lib/auth.jsx,components/Shell.jsx,pages/Dashboard.jsx,pages/Maintenance.jsx,pages/Login.jsx,pages/Profile.jsx,pages/NewRound.jsx,pages/Evaluation.jsx,pages/Landing.jsx,pages/Pond.jsx,pages/ContentPage.jsx,styles.css}`. Create `frontend/src/pages/Ponds.jsx`. Delete `frontend/src/pages/Review.jsx`.

- [ ] `lib/auth.jsx`: delete `can` and `ROLE_LABEL`. `Shell.jsx`: delete `RoleGate`. Nav is fixed: `Home (/)`, `Scan (/sample)`, `Ponds (/ponds)`, `Settings (/settings)`. FAQs/About go in the header/profile menu. Remove the review badge fetch.
- [ ] `main.jsx`: `/ponds` → `Ponds`, `/settings` → `Maintenance` (UI title "Settings"), `/maintenance` → `<Navigate to="/settings" replace/>`, `/review` → `<Navigate to="/" replace/>`, `/evaluation` ungated. `/ponds/:id` unchanged.
- [ ] `Ponds.jsx`: move `PondForm` + `Ponds` out of `Maintenance.jsx` (list, create, edit, archive/unarchive; same API calls). Delete `UsersTab`. Settings tabs: Cutoffs, Weight model, Board, Backup, Pages, plus a link card to Evaluation ("Results & accuracy").
- [ ] Dashboard: with no ponds, inline "Add your first pond" goes to `/ponds`. With ponds, the primary CTA is "Start scan" → `/sample`. Remove admin/technician copy. NewRound empty state links to `/ponds`.
- [ ] Login: a single "Use demo account" button fills from `demo_accounts[0]`. Profile: drop the role label.
- [ ] `Pond.jsx`: drop the `can.sample` guard, add Edit/Archive (reuses `PondForm` exported from `Ponds.jsx`), and rename the history column "Technician" → "Your check". `ContentPage.jsx`: "Edit this page in Settings." `styles.css`: delete the now-unused `.nav-badge`, `.nav-count`, `.review-*`, `.lp-role*` and `.demo-accounts` rules.
- [ ] Landing: replace the "Three roles" section with one "Scan → result" block. Remove role copy.

### Task 4: Scan → Immediate Output (Builder 2, after Task 3)

**Files:** Modify `frontend/src/pages/Round.jsx`, `frontend/src/components/Assessment.jsx` (copy only), `frontend/src/styles.css`.

- [ ] `FishCapture` result block shows as soon as any OK photo exists. It contains: the annotated photo (already in the slot), `ClassBadge` (`Healthy`/`Skin erosion`/`Red sores` + confidence %), `HealthBadge`, and `Measure` (length/area/est. weight/K) when board mode is on. With board mode off, it shows "Board off: no size or weight". While a photo is uploading, it hides the previous result (no stale output).
- [ ] `Results`: delete the `can.review` gates. `TechSigns` becomes an optional "Your check" column and `TechAssessment` becomes "Your pond check (optional)", collapsed in `<details>`. Same endpoints and columns.
- [ ] Results header has "Export this round (CSV)", which calls `ApiLink href=/api/export/fish.csv?round_id=${id}` (native share sheet via `ApiLink`).
- [ ] Verify: `npm run lint && npm run typecheck && npm run build` exit 0. T3 preview (1280 px + 390 px) against the FastAPI demo: login → add pond → scan → result visible → export.

### Task 5: QA (Codex, TEST FILES ONLY)

- [ ] Backend (`test_api.py`/`test_seed.py`/`test_services.py`): `test_operator_login_and_me_has_no_role`, `test_unauthenticated_mutations_401` (the 4 routes in Review Focus #3), `test_operator_never_gets_403`, `test_user_and_review_queue_routes_gone`, `test_migrates_legacy_users_table` (old DDL + 3 users → no CHECK, `role='operator'`, rows kept, idempotent on second open), `test_restore_legacy_backup`, `test_demo_deactivates_legacy_accounts`, `test_deactivated_user_token_401`, `test_export_fish_csv_round_filter`, `test_operator_creates_pond`.
- [ ] Frontend (`localApi.test.js`, `api.test.js`): the same cases on in-memory `node:sqlite`, plus E2E: seed → login operator → create pond → round → Side A+B with mocked AquaVision → fish has `cls`, `conf`, `est_weight_g` → round CSV contains only that round's fish.
- [ ] Run and report: `npm test`, `npm run lint`, `npm run typecheck`, `python -m pytest -q`. Production defects go back to Neon by file:line.

### Task 6: Build, audit, verify (Lead)

- [ ] Neon: `npm run build && npx cap sync android && cd android && .\gradlew assembleDebug` exits 0.
- [ ] Opus: full prod + test diff review with `security-review`. Re-run every command myself. Desktop + mobile preview. Ask before commit/push.
- [ ] Docs (Builder 2, last): README (role table, admin copy, env var), `docs/ARCHITECTURE.md` diagram, `docs/PRESENTATION-WALKTHROUGH.md` and `docs/presentation-verification.json` → single operator account.

Neon impact map (read-only) confirmed ~27 prod / 5 test / 4 doc files, plus 0 references in Android native code.

## Batching-dataset readiness

No schema change. `ponds → rounds → fish → photos` already forms a batch hierarchy. Later, a batch can be added with a nullable `rounds.batch_id` via `ALTER TABLE ADD COLUMN` (non-breaking in both engines). `fish.tech_signs`/`tech_note` and `rounds.tech_health`/`tech_readiness` stay as the operator's "verified label" ground truth.

## Approved (2026-12-13): D1–D4 all as recommended. User notes:

1. Task 3: KEEP `.demo-accounts` in `styles.css` (still used by `Login.jsx`); style the single "Use demo account" button cleanly.
2. Task 2: the `users` rebuild must work in BOTH `@capacitor-community/sqlite` (own transaction handling: use the adapter's transaction API / `executeSet`/`execute(sql, transaction=true)`, never raw `BEGIN`/`COMMIT` that collides with it) AND `node:sqlite`. Route it through one `db.transaction(fn)`-style adapter method implemented per adapter.
3. Task 5: use `C:\CodingProjects\Aqua_Scan\backend\.venv\Scripts\python.exe -m pytest -q` (run from `C:\CodingProjects\Aqua_Scan_MOBILE\backend`) if global python lacks pytest.

## Decisions for the user

- **D1** Keep the health status label `Refer to technician`? (recommended: keep. It is a domain referral to a BFAR fish-health technician, not an app role, and renaming breaks Python/JS rule parity and stored round snapshots.)
- **D2** Keep optional verified labels ("Your check") and the Evaluation page reachable from Settings? (recommended: yes, as ground truth for the batching dataset.)
- **D4** Add backend server-side session revocation (epoch in `settings`, no schema change) so logout and password change actually kill the cookie, matching offline? (recommended: yes. Today the backend's signed cookie stays valid for 12 h after logout.)
- **D3** Legacy accounts: deactivate `caretaker`/`technician`/`admin` in demo/offline mode, and leave them active on a non-demo server? (recommended: yes.)
