/**
 * Offline local API engine implementing the `/api/...` contract of
 * `backend/tilapiers/api.py` and `backend/tilapiers/services.py` on top of
 * on-device SQLite, app-private photo storage, and the `AquaVision` Capacitor plugin.
 */

import { aquaVision } from '../lib/aquaVision.js';
import { buildOfflineBenchmarks } from './benchmarksData.js';
import {
  generateSessionToken,
  hashPassword,
  sha256Hex,
  timingSafeEqualHex,
  verifyPassword,
} from './crypto.js';
import { createCapacitorSqliteAdapter, OfflineDatabase } from './db.js';
import { buildAutoPhotoPaths, buildBatchPhotoPaths, buildPhotoPaths, createCapacitorPhotoStore } from './photoStore.js';
import {
  DEFAULT_SEG_CONF,
  normalizeAutoResult,
  normalizeBatchResult,
  BATCH_CLASS,
  STATUS_COUNTED,
  batchReasons,
  effectiveBatchCount,
} from '../lib/batchPostProcess.js';
import { agreement, errorStats, referRecall } from './rules/evaluation.js';
import {
  APPROACHING,
  growthTrend,
  NOT_READY,
  READY,
  readiness,
  SIZE_REVIEW,
  sizeStats,
} from './rules/harvest.js';
import {
  BATCH_NOTE,
  CLASSES,
  conditionFactor,
  COUNT_ONLY,
  COUNTED,
  countOnlyAssessment,
  EROSION,
  fishStatus,
  HEALTHY,
  INSUFFICIENT,
  mergeSides,
  NORMAL,
  pondStatus,
  RED_SORES,
  REFER,
  UNSCREENED,
  WATCH,
} from './rules/health.js';
import {
  createThresholds,
  DEFAULT_THRESHOLDS,
  GROUPS,
  LABELS,
  validateThresholds,
} from './rules/thresholds.js';
import { fitModels, predictWeight, provisionalModel } from './rules/weight.js';
import { DEMO_ACCOUNTS, seedOfflineDb } from './seed.js';

export const OFFLINE_SESSION_STORAGE_KEY = 'aquascan.offlineSessionToken';
export const OFFLINE_SESSION_SETTING_KEY = 'offline_session';
export const OFFLINE_SESSION_TTL_S = 12 * 3600;
const LEGACY_OFFLINE_USER_KEY = 'aquascan.offlineUserId';

const SIDES = new Set(['A', 'B']);
const CAPTURE_MODES = new Set(['auto', 'single', 'batch']);
const SINGLE_FISH_CODE_RE = /^F(\d+)$/;
const TECH_SIGNS = new Set(['none', 'erosion', 'red_sores', 'other']);
const HEALTH_LABELS = [NORMAL, WATCH, REFER];
const READY_LABELS = [NOT_READY, APPROACHING, READY];
const POND_FIELDS = ['name', 'location', 'setup', 'stocked_at', 'stocked_count', 'archived'];
const MAX_PHOTO_BYTES = 20 * 1024 * 1024;

export class LocalApiError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'LocalApiError';
    this.status = status;
  }
}

function roundTo(value, decimals) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** The first value that is set: a manual measurement wins over a photo estimate. */
function firstSet(...values) {
  return values.find((v) => v !== null && v !== undefined) ?? null;
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function daysBetween(startIso, endIso) {
  if (!startIso || !endIso) return null;
  const a = Date.parse(String(startIso).slice(0, 10));
  const b = Date.parse(String(endIso).slice(0, 10));
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86_400_000);
}

function parseJsonSafe(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

export function csvEscape(value) {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (typeof value !== 'number' && CSV_FORMULA_PREFIX_RE.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

export function rowsToCsv(rows) {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  const lines = [cols.map(csvEscape).join(',')];
  for (const row of rows) {
    lines.push(cols.map((c) => csvEscape(row[c])).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

function getDefaultStorage() {
  try {
    return typeof globalThis !== 'undefined' && globalThis.localStorage ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

function parseRoute(rawPath) {
  const idx = rawPath.indexOf('?');
  const pathname = idx === -1 ? rawPath : rawPath.slice(0, idx);
  const query = new URLSearchParams(idx === -1 ? '' : rawPath.slice(idx + 1));
  return { pathname, query };
}

function parseIntId(str) {
  if (!/^\d+$/.test(str)) return null;
  const n = Number(str);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * Factory creating an isolated offline API instance over a provided SQLite DB,
 * photo store, vision bridge, and key/value session storage.
 */
export function createLocalApi({
  db,
  photoStore,
  vision = aquaVision,
  storage = getDefaultStorage(),
  now = () => Date.now() / 1000,
  passwordIterations,
  sessionTtlSeconds = OFFLINE_SESSION_TTL_S,
} = {}) {
  const hashOpts = passwordIterations ? [passwordIterations] : [];

  function getStoredSessionToken() {
    if (!storage) return null;
    try {
      const raw = storage.getItem(OFFLINE_SESSION_STORAGE_KEY);
      if (!raw || !/^[a-f0-9]{64}$/.test(raw)) return null;
      return raw;
    } catch {
      return null;
    }
  }

  function setStoredSessionToken(token) {
    if (!storage) return;
    try {
      storage.removeItem(LEGACY_OFFLINE_USER_KEY);
      if (token === null || token === undefined) storage.removeItem(OFFLINE_SESSION_STORAGE_KEY);
      else storage.setItem(OFFLINE_SESSION_STORAGE_KEY, String(token));
    } catch {
      /* private/restricted storage */
    }
  }

  async function revokeStoredSession() {
    setStoredSessionToken(null);
    await db.run('DELETE FROM settings WHERE key = ?', [OFFLINE_SESSION_SETTING_KEY]);
  }

  async function revokeSessionForUser(uid) {
    const rec = await db.getSetting(OFFLINE_SESSION_SETTING_KEY, null);
    if (rec && rec.user_id === uid) {
      await revokeStoredSession();
    }
  }

  async function issueSession(uid) {
    const token = generateSessionToken();
    const tokenHash = await sha256Hex(token);
    const expiresAt = now() + sessionTtlSeconds;
    await db.setSetting(OFFLINE_SESSION_SETTING_KEY, {
      token_hash: tokenHash,
      user_id: uid,
      expires_at: expiresAt,
    });
    setStoredSessionToken(token);
  }

  async function getUser(uid) {
    const u = await db.one(
      'SELECT id, username, full_name, active, created_at FROM users WHERE id = ?',
      [uid],
    );
    if (!u) throw new LocalApiError('User not found', 404);
    return { ...u, active: Boolean(u.active) };
  }

  async function requireAuth() {
    const token = getStoredSessionToken();
    if (!token) throw new LocalApiError('Please log in.', 401);
    const rec = await db.getSetting(OFFLINE_SESSION_SETTING_KEY, null);
    if (!rec || typeof rec.token_hash !== 'string' || typeof rec.expires_at !== 'number' || !rec.user_id) {
      await revokeStoredSession();
      throw new LocalApiError('Please log in.', 401);
    }
    if (now() >= rec.expires_at) {
      await revokeStoredSession();
      throw new LocalApiError('Session expired. Please log in again.', 401);
    }
    const tokenHash = await sha256Hex(token);
    if (!timingSafeEqualHex(tokenHash, rec.token_hash)) {
      setStoredSessionToken(null);
      throw new LocalApiError('Please log in.', 401);
    }
    let user;
    try {
      user = await getUser(rec.user_id);
    } catch {
      await revokeStoredSession();
      throw new LocalApiError('Please log in.', 401);
    }
    if (!user.active) {
      await revokeStoredSession();
      throw new LocalApiError('This account is deactivated.', 401);
    }
    return user;
  }

  async function getThresholds() {
    const stored = await db.getSetting('thresholds', {});
    return createThresholds(stored);
  }

  async function activeWeightModel() {
    const row = await db.one('SELECT * FROM weight_models WHERE active = 1 ORDER BY id DESC LIMIT 1');
    if (!row) return provisionalModel(await getThresholds());
    const model = parseJsonSafe(row.model_json, null);
    if (!model) return provisionalModel(await getThresholds());
    model.id = row.id;
    if (row.includes_demo) model.label = `${model.label} (fitted on demo data)`;
    return model;
  }

  async function getScreenerInfo() {
    try {
      return await vision.getModelInfo();
    } catch (err) {
      return {
        name: 'yolov8s_best',
        available: false,
        error: err?.message || 'On-device vision unavailable.',
        classes: [...CLASSES],
      };
    }
  }

  // ------------------------------------------------------------------ users / auth
  async function login(body) {
    const username = String(body?.username || '').trim().toLowerCase();
    const password = String(body?.password || '');
    const row = await db.one('SELECT * FROM users WHERE username = ? AND active = 1', [username]);
    if (!row || !(await verifyPassword(password, row.pw_hash))) {
      throw new LocalApiError('Wrong username or password.', 401);
    }
    await issueSession(row.id);
    return getUser(row.id);
  }

  async function logout() {
    await revokeStoredSession();
    return { ok: true };
  }

  async function updateUser(uid, data) {
    await getUser(uid);
    const values = {};
    if (Object.hasOwn(data || {}, 'full_name') && data.full_name !== null && data.full_name !== undefined) {
      const name = String(data.full_name).trim();
      if (!name || name.length > 80) throw new LocalApiError('Full name must be 1 to 80 characters.', 400);
      values.full_name = name;
    }
    await db.update('users', uid, values);
    return getUser(uid);
  }

  async function changePassword(uid, oldPassword, newPassword) {
    const row = await db.one('SELECT * FROM users WHERE id = ?', [uid]);
    if (!row || !(await verifyPassword(String(oldPassword || ''), row.pw_hash))) {
      throw new LocalApiError('Current password is incorrect.', 400);
    }
    if (String(newPassword || '').length < 6) {
      throw new LocalApiError('The new password needs at least 6 characters.', 400);
    }
    const pwHash = await hashPassword(String(newPassword), ...hashOpts);
    await db.update('users', uid, { pw_hash: pwHash });
    await revokeSessionForUser(uid);
    return { ok: true };
  }

  // ------------------------------------------------------------------ ponds
  async function getPond(pondId) {
    const p = await db.one('SELECT * FROM ponds WHERE id = ?', [pondId]);
    if (!p) throw new LocalApiError('Pond not found', 404);
    return { ...p, archived: Boolean(p.archived) };
  }

  async function listPonds(includeArchived = false) {
    const rows = includeArchived
      ? await db.all('SELECT * FROM ponds ORDER BY name')
      : await db.all('SELECT * FROM ponds WHERE archived = 0 ORDER BY name');
    return rows.map((p) => ({ ...p, archived: Boolean(p.archived) }));
  }

  async function createPond(data, source = 'real') {
    const name = String(data?.name || '').trim();
    if (!name || name.length > 80) throw new LocalApiError('Pond name is required.', 400);
    const values = { source };
    for (const k of POND_FIELDS) {
      if (Object.hasOwn(data || {}, k)) values[k] = data[k];
    }
    values.name = name;
    if (values.stocked_count !== undefined && values.stocked_count !== null && values.stocked_count !== '') {
      const n = Number(values.stocked_count);
      if (!Number.isInteger(n) || n < 0) throw new LocalApiError('Stocked count must be a non-negative integer.', 400);
      values.stocked_count = n;
    } else if (values.stocked_count === '') {
      values.stocked_count = null;
    }
    values.archived = values.archived ? 1 : 0;
    const id = await db.insert('ponds', values);
    return getPond(id);
  }

  async function updatePond(pondId, data) {
    await getPond(pondId);
    const values = {};
    for (const k of POND_FIELDS) {
      if (Object.hasOwn(data || {}, k)) values[k] = data[k];
    }
    if (Object.hasOwn(values, 'name')) {
      const name = String(values.name || '').trim();
      if (!name || name.length > 80) throw new LocalApiError('Pond name is required.', 400);
      values.name = name;
    }
    if (Object.hasOwn(values, 'stocked_count')) {
      if (values.stocked_count === '' || values.stocked_count === null) {
        values.stocked_count = null;
      } else {
        const n = Number(values.stocked_count);
        if (!Number.isInteger(n) || n < 0) throw new LocalApiError('Stocked count must be a non-negative integer.', 400);
        values.stocked_count = n;
      }
    }
    if (Object.hasOwn(values, 'archived')) values.archived = values.archived ? 1 : 0;
    await db.update('ponds', pondId, values);
    return getPond(pondId);
  }

  // ------------------------------------------------------------------ fish & photos
  function photoView(p) {
    const res = parseJsonSafe(p.result_json, {});
    return {
      id: p.id,
      side: p.side,
      ok: Boolean(p.ok),
      reasons: res.reasons || [],
      top: res.top ?? null,
      length_cm: res.length_cm ?? null,
      quality: res.quality ?? null,
      board: res.board ?? null,
      outline_method: res.outline?.method ?? null,
      batch: res.batch ?? null,
      url: `/api/photos/${p.id}/raw`,
      annotated_url: p.annotated_path ? `/api/photos/${p.id}/annotated` : null,
    };
  }

  async function fishView(row) {
    const f = { ...row };
    f.reasons = parseJsonSafe(f.reasons_json, []);
    delete f.reasons_json;
    const photos = await db.all('SELECT * FROM photos WHERE fish_id = ? AND current = 1 ORDER BY side', [f.id]);
    f.photos = photos.map(photoView);
    return f;
  }

  async function getFish(fishId) {
    const row = await db.one('SELECT * FROM fish WHERE id = ?', [fishId]);
    if (!row) throw new LocalApiError('Fish not found', 404);
    return fishView(row);
  }

  async function batchFishIds(roundId) {
    const rows = await batchPhotoRows(roundId);
    return new Set(rows.map(({ p }) => p.fish_id));
  }

  async function fishHasBatchPhoto(fishId) {
    const photos = await db.all('SELECT result_json FROM photos WHERE fish_id = ? AND current = 1', [fishId]);
    return photos.some((p) => Boolean(parseJsonSafe(p.result_json, {})?.batch));
  }

  async function nextSingleFishCode(roundId) {
    const bIds = await batchFishIds(roundId);
    const rows = await db.all('SELECT id, code FROM fish WHERE round_id = ?', [roundId]);
    const nonBatch = rows.filter((f) => !bIds.has(f.id));
    let maxNum = nonBatch.length;
    for (const f of nonBatch) {
      const m = SINGLE_FISH_CODE_RE.exec(f.code || '');
      if (m) maxNum = Math.max(maxNum, Number(m[1]));
    }
    return `F${String(maxNum + 1).padStart(2, '0')}`;
  }

  async function deriveFish(fishId, t = null, model = null) {
    const thresholds = t || (await getThresholds());
    const wModel = model || (await activeWeightModel());
    const f = await db.one(
      'SELECT f.*, r.capture_mode FROM fish f JOIN rounds r ON r.id = f.round_id WHERE f.id = ?',
      [fishId],
    );
    if (!f) return;
    // Photo length/area exist only on rounds from the sampling-board era; new rounds are measured by hand.
    const w = predictWeight(wModel, f.length_cm, f.area_cm2);
    const k = conditionFactor(firstSet(f.scale_weight_g, w), firstSet(f.ruler_length_cm, f.length_cm));
    // Batch fish are counted, never screened.
    const isBatch = f.capture_mode === 'batch' || (await fishHasBatchPhoto(fishId));
    const st = isBatch
      ? { status: COUNTED, reasons: [BATCH_NOTE] }
      : fishStatus(f.cls, f.conf, k, thresholds);
    await db.update('fish', fishId, {
      est_weight_g: w !== null ? roundTo(w, 1) : null,
      k: k !== null ? roundTo(k, 3) : null,
      status: st.status,
      reasons_json: JSON.stringify(st.reasons),
    });
  }

  async function refreshDrafts() {
    const t = await getThresholds();
    const model = await activeWeightModel();
    const rows = await db.all(
      "SELECT f.id FROM fish f JOIN rounds r ON r.id = f.round_id WHERE r.status = 'draft'",
    );
    for (const row of rows) {
      await deriveFish(row.id, t, model);
    }
  }

  async function reprocessFish(fishId) {
    const f = await db.one('SELECT * FROM fish WHERE id = ?', [fishId]);
    if (!f) throw new LocalApiError('Fish not found', 404);
    const photos = await db.all('SELECT * FROM photos WHERE fish_id = ? AND current = 1', [fishId]);
    const results = photos.map((p) => parseJsonSafe(p.result_json, null)).filter(Boolean);
    const merged = mergeSides(results);
    await db.update('fish', fishId, {
      cls: merged.cls,
      conf: merged.conf,
      sides: merged.sides,
      length_cm: merged.length_cm,
      area_cm2: merged.area_cm2,
    });
    if (f.source === 'real') {
      await deriveFish(fishId);
    }
    return getFish(fishId);
  }

  // ------------------------------------------------------------------ rounds & assessment
  async function roundRow(roundId) {
    const r = await db.one(
      'SELECT r.*, p.name AS pond_name FROM rounds r JOIN ponds p ON p.id = r.pond_id WHERE r.id = ?',
      [roundId],
    );
    if (!r) throw new LocalApiError('Sampling round not found', 404);
    return { ...r, board_mode: Boolean(r.board_mode) };
  }

  async function historyPoints(pondId, excludeRoundId = null) {
    const rows = await db.all(
      "SELECT id, days_of_culture, snapshot_json FROM rounds WHERE pond_id = ? AND status = 'completed' ORDER BY days_of_culture",
      [pondId],
    );
    const pts = [];
    for (const row of rows) {
      if (row.id === excludeRoundId || row.days_of_culture === null || row.days_of_culture === undefined) {
        continue;
      }
      const snap = parseJsonSafe(row.snapshot_json, null);
      const avg = snap?.summary?.avg_weight_g;
      if (avg) pts.push({ round_id: row.id, doc: row.days_of_culture, avg });
    }
    return pts;
  }

  async function roundAssessment(roundId) {
    const r = await roundRow(roundId);
    const t = await getThresholds();
    const fishRows = await db.all('SELECT * FROM fish WHERE round_id = ?', [roundId]);
    const pond = await getPond(r.pond_id);
    const mode = r.capture_mode || 'single';
    let batchFish;
    let singleFish;
    if (mode === 'batch') {
      batchFish = fishRows;
      singleFish = [];
    } else {
      const bIds = await batchFishIds(roundId);
      batchFish = fishRows.filter((f) => bIds.has(f.id));
      singleFish = fishRows.filter((f) => !bIds.has(f.id));
    }
    const pureCountOnly = mode === 'batch' || (mode === 'auto' && singleFish.length === 0 && batchFish.length > 0);
    const batchViews = await batchesOf(roundId);
    const aiBatchCount = batchViews.length > 0
      ? batchViews.reduce((sum, batch) => sum + batch.fish_count, 0)
      : batchFish.length;
    let effectiveBatchCountTotal = batchViews.reduce((sum, batch) => sum + batch.effective_count, 0);
    if (mode === 'batch' && batchViews.length === 0) effectiveBatchCountTotal = aiBatchCount;

    const h = pondStatus(singleFish.map((f) => f.status), t);
    const measurePool = mode === 'batch' ? fishRows : singleFish;
    const weights = measurePool.map((f) => firstSet(f.scale_weight_g, f.est_weight_g)).filter((w) => w !== null);
    const ks = measurePool.map((f) => f.k).filter((k) => k !== null && k !== undefined);
    const meanK = ks.length > 0 ? roundTo(ks.reduce((a, b) => a + b, 0) / ks.length, 3) : null;
    const size = sizeStats(weights, t);
    const count = r.fish_count_n || pond.stocked_count || null;
    const biomass = size.mean_weight_g && count ? roundTo((size.mean_weight_g * count) / 1000, 2) : null;

    const hist = await historyPoints(r.pond_id, roundId);
    const points = hist.map((p) => [p.doc, p.avg]);
    if (size.mean_weight_g && r.days_of_culture !== null && r.days_of_culture !== undefined) {
      points.push([r.days_of_culture, size.mean_weight_g]);
    }
    const growth = growthTrend(points, t);
    // Count-only rounds have no health verdict, so readiness sees them as "no health data" (never a health review).
    const ready = readiness(weights, meanK, r.days_of_culture, growth, pureCountOnly ? INSUFFICIENT : h.status, t);

    const classes = {};
    for (const c of CLASSES) classes[c] = singleFish.filter((f) => f.cls === c).length;
    const statusCounts = {};
    for (const s of [...HEALTH_LABELS, UNSCREENED]) {
      statusCounts[s] = singleFish.filter((f) => f.status === s).length;
    }

    const model = await activeWeightModel();
    const screenerInfo = await getScreenerInfo();
    const a = {
      health: h,
      readiness: ready,
      growth,
      summary: {
        n_fish: singleFish.length + effectiveBatchCountTotal,
        n_screened: singleFish.filter((f) => Boolean(f.cls)).length,
        single_fish_count: singleFish.length,
        tilapia_count: effectiveBatchCountTotal,
        ai_tilapia_count: aiBatchCount,
        n_measured: weights.length,
        avg_weight_g: size.mean_weight_g,
        biomass_kg: biomass,
        count_used: count,
        cv: size.cv,
        share_at_target: size.share_at_target,
        mean_k: meanK,
        classes,
        status_counts: statusCounts,
      },
      thresholds: t,
      thresholds_confirmed: Boolean(await db.getSetting('thresholds_confirmed', false)),
      weight_model: {
        id: model.id ?? null,
        label: model.label,
        kind: model.kind,
        provisional: model.kind === 'power',
      },
      screener: screenerInfo.name,
      computed_at: now(),
    };
    return pureCountOnly ? countOnlyAssessment(a, mode) : a;
  }

  /** A stored snapshot, shown count-only for batch rounds or pure-batch auto rounds. */
  function assessmentOf(r, snapshotJson) {
    const a = parseJsonSafe(snapshotJson, null);
    if (!a) return a;
    if (r.capture_mode === 'batch') return countOnlyAssessment(a, 'batch');
    if (r.capture_mode === 'auto') {
      const s = a.summary || {};
      if (a.health?.status === COUNT_ONLY || ((s.single_fish_count ?? 0) === 0
        && ((s.tilapia_count ?? 0) > 0 || (s.ai_tilapia_count ?? 0) > 0))) {
        return countOnlyAssessment(a, 'auto');
      }
    }
    return a;
  }

  async function roundBrief(r) {
    const a = r.snapshot_json ? assessmentOf(r, r.snapshot_json) : await roundAssessment(r.id);
    const isCountOnly = r.capture_mode === 'batch' || a.health.status === COUNT_ONLY;
    return {
      id: r.id,
      sampled_at: r.sampled_at,
      days_of_culture: r.days_of_culture,
      status: r.status,
      source: r.source,
      board_mode: Boolean(r.board_mode),
      capture_mode: r.capture_mode || 'single',
      health: a.health.status,
      readiness: a.readiness.status,
      avg_weight_g: a.summary.avg_weight_g,
      biomass_kg: a.summary.biomass_kg,
      n_fish: a.summary.n_fish,
      refer: a.summary.status_counts?.[REFER] ?? 0,
      ai_tilapia_count: a.summary.ai_tilapia_count ?? a.summary.tilapia_count ?? 0,
      adjusted_tilapia_count: a.summary.tilapia_count ?? 0,
      effective_tilapia_count: a.summary.tilapia_count ?? 0,
      // Count-only rounds carry no health verdict, not even a stored technician one (v1.1.0 rows).
      tech_health: isCountOnly ? null : (r.tech_health ?? null),
      tech_readiness: r.tech_readiness ?? null,
    };
  }

  async function getRound(roundId) {
    const r = await roundRow(roundId);
    const snap = r.snapshot_json;
    delete r.snapshot_json;
    const fishRows = await db.all('SELECT * FROM fish WHERE round_id = ? ORDER BY id', [roundId]);
    r.fish = [];
    for (const f of fishRows) r.fish.push(await fishView(f));
    for (const f of r.fish) {
      if (r.capture_mode === 'batch' || f.photos.some((p) => Boolean(p.batch))) {
        // Batch fish are counted, never screened (legacy v1.1.0 and auto-mode batch rows included).
        f.status = COUNTED;
        f.reasons = [BATCH_NOTE];
      }
    }
    r.batches = await batchesOf(roundId);
    r.assessment = snap ? assessmentOf(r, snap) : await roundAssessment(roundId);
    return r;
  }

  async function createRound(pondId, data, username, source = 'real') {
    const pond = await getPond(pondId);
    const sampledAt = data?.sampled_at || todayIso();
    let doc = data?.days_of_culture;
    if ((doc === null || doc === undefined || doc === '') && pond.stocked_at) {
      doc = daysBetween(pond.stocked_at, sampledAt);
    }
    const parsedDoc = doc !== null && doc !== undefined && doc !== '' ? Number(doc) : null;
    if (parsedDoc !== null && (!Number.isFinite(parsedDoc) || parsedDoc < 0)) {
      throw new LocalApiError('Days of culture must be non-negative.', 400);
    }
    const countRaw = data?.fish_count_n ?? pond.stocked_count ?? null;
    const fishCountN = countRaw !== null && countRaw !== '' ? Number(countRaw) : null;
    if (fishCountN !== null && (!Number.isInteger(fishCountN) || fishCountN < 0)) {
      throw new LocalApiError('Fish count must be a non-negative integer.', 400);
    }
    const captureMode = data?.capture_mode ?? 'auto';
    if (!CAPTURE_MODES.has(captureMode)) {
      throw new LocalApiError('Capture mode must be auto, single, or batch.', 400);
    }
    const rid = await db.insert('rounds', {
      pond_id: pondId,
      capture_mode: captureMode,
      sampled_at: sampledAt,
      days_of_culture: parsedDoc,
      fish_count_n: fishCountN,
      board_mode: 0, // no sampling board: every photo is screened directly
      capture_condition: data?.capture_condition ?? null,
      notes: data?.notes ?? null,
      created_by: username,
      source,
    });
    return getRound(rid);
  }

  async function updateRound(roundId, data) {
    const r = await roundRow(roundId);
    if (r.status !== 'draft') throw new LocalApiError('A completed round cannot be edited.', 400);
    const values = {};
    for (const k of ['sampled_at', 'days_of_culture', 'fish_count_n', 'capture_condition', 'notes']) {
      if (Object.hasOwn(data || {}, k)) values[k] = data[k];
    }
    if (Object.hasOwn(values, 'days_of_culture')) {
      if (values.days_of_culture === '' || values.days_of_culture === null) {
        values.days_of_culture = null;
      } else {
        const doc = Number(values.days_of_culture);
        if (!Number.isFinite(doc) || doc < 0) throw new LocalApiError('Days of culture must be non-negative.', 400);
        values.days_of_culture = doc;
      }
    }
    if (Object.hasOwn(values, 'fish_count_n')) {
      if (values.fish_count_n === '' || values.fish_count_n === null) {
        values.fish_count_n = null;
      } else {
        const cnt = Number(values.fish_count_n);
        if (!Number.isInteger(cnt) || cnt < 0) throw new LocalApiError('Fish count must be a non-negative integer.', 400);
        values.fish_count_n = cnt;
      }
    }
    await db.update('rounds', roundId, values);
    return getRound(roundId);
  }

  async function deleteRound(roundId) {
    const r = await roundRow(roundId);
    if (r.status !== 'draft') throw new LocalApiError('Only a draft round can be deleted.', 400);
    await photoStore.deleteRoundDir(roundId);
    await db.run('DELETE FROM rounds WHERE id = ?', [roundId]);
    return null;
  }

  async function completeRound(roundId) {
    const r = await roundRow(roundId);
    if (r.status !== 'draft') throw new LocalApiError('This round is already completed.', 400);
    const assessment = await roundAssessment(roundId);
    await db.update('rounds', roundId, {
      status: 'completed',
      completed_at: now(),
      snapshot_json: JSON.stringify(assessment),
    });
    return getRound(roundId);
  }

  async function setRoundAssessment(roundId, techHealth, techReadiness, username) {
    await roundRow(roundId);
    if (techHealth && !HEALTH_LABELS.includes(techHealth)) {
      throw new LocalApiError('Unknown health status.', 400);
    }
    if (techReadiness && !READY_LABELS.includes(techReadiness)) {
      throw new LocalApiError('Unknown readiness status.', 400);
    }
    await db.update('rounds', roundId, {
      tech_health: techHealth || null,
      tech_readiness: techReadiness || null,
      tech_by: username,
    });
    return getRound(roundId);
  }

  async function addFish(roundId, data = {}, source = 'real') {
    const r = await roundRow(roundId);
    if (r.status !== 'draft') throw new LocalApiError('Fish can only be added to a draft round.', 400);
    const code = data?.code ? String(data.code).trim() : await nextSingleFishCode(roundId);
    if (code.length > 20) throw new LocalApiError('Fish code must be 20 characters or fewer.', 400);

    const scaleWeight = data?.scale_weight_g ?? null;
    const rulerLength = data?.ruler_length_cm ?? null;
    if (scaleWeight !== null && (!Number.isFinite(Number(scaleWeight)) || Number(scaleWeight) <= 0)) {
      throw new LocalApiError('Weight and length must be positive.', 400);
    }
    if (rulerLength !== null && (!Number.isFinite(Number(rulerLength)) || Number(rulerLength) <= 0)) {
      throw new LocalApiError('Weight and length must be positive.', 400);
    }

    const fid = await db.insert('fish', {
      round_id: roundId,
      code,
      scale_weight_g: scaleWeight !== null ? Number(scaleWeight) : null,
      ruler_length_cm: rulerLength !== null ? Number(rulerLength) : null,
      source,
      status: UNSCREENED,
    });
    return getFish(fid);
  }

  async function updateFish(fishId, data) {
    const f = await db.one(
      'SELECT f.*, r.status AS round_status FROM fish f JOIN rounds r ON r.id = f.round_id WHERE f.id = ?',
      [fishId],
    );
    if (!f) throw new LocalApiError('Fish not found', 404);
    if (f.round_status !== 'draft') throw new LocalApiError('A completed round cannot be edited.', 400);
    const values = {};
    for (const k of ['code', 'scale_weight_g', 'ruler_length_cm']) {
      if (!Object.hasOwn(data || {}, k)) continue;
      let v = data[k];
      if (k === 'code' && v !== null && v !== '') {
        v = String(v).trim();
        if (v.length > 20) throw new LocalApiError('Fish code must be 20 characters or fewer.', 400);
      }
      if (k !== 'code' && v !== null && v !== '') {
        v = Number(v);
        if (!Number.isFinite(v) || v <= 0) {
          throw new LocalApiError('Weight and length must be positive.', 400);
        }
      }
      values[k] = v === '' ? null : v;
    }
    await db.update('fish', fishId, values);
    if (f.source === 'real') await deriveFish(fishId); // weight, length and K come from these manual values
    return getFish(fishId);
  }

  async function deleteFish(fishId) {
    const f = await db.one(
      'SELECT f.id, r.status FROM fish f JOIN rounds r ON r.id = f.round_id WHERE f.id = ?',
      [fishId],
    );
    if (!f) throw new LocalApiError('Fish not found', 404);
    if (f.status !== 'draft') throw new LocalApiError('A completed round cannot be edited.', 400);
    await db.run('DELETE FROM fish WHERE id = ?', [fishId]);
    return null;
  }

  async function uploadPhoto(fishId, rawSide, formDataOrFile) {
    const side = String(rawSide || '').toUpperCase();
    if (!SIDES.has(side)) throw new LocalApiError('Side must be A or B.', 400);
    const f = await db.one('SELECT * FROM fish WHERE id = ?', [fishId]);
    if (!f) throw new LocalApiError('Fish not found', 404);
    const r = await roundRow(f.round_id);
    if (r.status !== 'draft') throw new LocalApiError('A completed round cannot be edited.', 400);
    if (r.capture_mode === 'batch') {
      // A single-fish photo would screen a counted fish.
      throw new LocalApiError(
        'This round takes batch photos only. Visual lesion screening runs automatically on single-fish photos in new rounds.',
        400,
      );
    }
    if (await fishHasBatchPhoto(fishId)) {
      throw new LocalApiError('Cannot upload a single-fish photo onto a batch-counted fish.', 400);
    }

    const file = typeof formDataOrFile?.get === 'function' ? formDataOrFile.get('file') : formDataOrFile;
    if (!file) throw new LocalApiError('Photo file is required.', 400);
    if (typeof file.size === 'number' && file.size > MAX_PHOTO_BYTES) {
      throw new LocalApiError('Photo is larger than 20 MB.', 413);
    }

    const t = await getThresholds();
    const stamp = Math.floor(now() * 1000);
    const { rawPath, annotatedPath } = buildPhotoPaths(r.id, fishId, side, stamp);
    await photoStore.savePhoto(rawPath, file);

    let result;
    let pid;
    try {
      try {
        result = await vision.processPhoto({
          photoPath: rawPath,
          annotatedPath,
          detConf: t.det_conf,
        });
      } catch (err) {
        throw new LocalApiError(err?.message || 'On-device vision processing failed.', 400);
      }

      // Insert the new current photo first so a failed insert never clears the previous retake's current flag.
      pid = await db.insert('photos', {
        fish_id: fishId,
        side,
        path: rawPath,
        annotated_path: result.annotated ? annotatedPath : null,
        ok: result.ok ? 1 : 0,
        current: 1,
        result_json: JSON.stringify(result),
      });
      await db.run('UPDATE photos SET current = 0 WHERE fish_id = ? AND side = ? AND id != ?', [fishId, side, pid]);
    } catch (err) {
      if (pid !== undefined && pid !== null) {
        try {
          await db.run('DELETE FROM photos WHERE id = ?', [pid]);
        } catch {
          // Best-effort rollback of newly inserted photo row.
        }
      }
      if (typeof photoStore.deletePhoto === 'function') {
        await photoStore.deletePhoto(rawPath);
        await photoStore.deletePhoto(annotatedPath);
      }
      throw err;
    }
    const fish = await reprocessFish(fishId);
    const photoRow = await db.one('SELECT * FROM photos WHERE id = ?', [pid]);
    return { photo: photoView(photoRow), fish };
  }

  // ------------------------------------------------------------------ batch photo mode
  async function batchPhotoRows(roundId) {
    const rows = await db.all(
      'SELECT p.* FROM photos p JOIN fish f ON f.id = p.fish_id WHERE f.round_id = ? AND p.current = 1 ORDER BY p.id',
      [roundId],
    );
    const out = [];
    for (const p of rows) {
      const batch = parseJsonSafe(p.result_json, {})?.batch;
      if (batch) out.push({ p, batch });
    }
    return out;
  }

  /** One entry per batch photo of a round, oldest first, counted from the fish still in it. */
  async function batchesOf(roundId) {
    const groups = new Map();
    for (const { p, batch } of await batchPhotoRows(roundId)) {
      let g = groups.get(batch.id);
      if (!g) {
        g = {
          id: batch.id,
          n: batch.n,
          raw_url: `/api/photos/${p.id}/raw`,
          annotated_url: p.annotated_path ? `/api/photos/${p.id}/annotated` : null,
          fish_count: null,
          _row_count: 0,
          adjusted_count: null,
          effective_count: 0,
          reasons: batchReasons(parseJsonSafe(p.result_json, {})?.reasons),
        };
        groups.set(batch.id, g);
      }
      g._row_count += 1;
      if (Number.isInteger(batch.fish_count) && batch.fish_count >= 0) g.fish_count = batch.fish_count;
      const adjusted = Number.isInteger(batch.adjusted_count)
        && batch.adjusted_count >= 0 && batch.adjusted_count <= 500 ? batch.adjusted_count : null;
      if (adjusted !== null && g.adjusted_count === null) g.adjusted_count = adjusted;
    }
    for (const g of groups.values()) {
      if (g.fish_count === null) g.fish_count = g._row_count;
      delete g._row_count;
      if (g.adjusted_count === g.fish_count) g.adjusted_count = null;
      g.effective_count = effectiveBatchCount(g);
    }
    return [...groups.values()].sort((a, b) => a.n - b.n);
  }

  /**
   * Per-fish photo result in the single-photo shape. Batch mode counts only: no screening `top`, so the fish
   * never gets a lesion class; the tilapia identification lives in the `batch` block.
   */
  function batchFishResult(result, f, batch) {
    return {
      ok: true,
      reasons: result.reasons,
      quality: result.quality,
      board: null,
      outline: null,
      detections: [],
      top: null,
      length_cm: null,
      area_cm2: null,
      annotated: result.annotated,
      batch: {
        ...batch,
        index: f.index,
        box: f.box,
        seg_conf: f.seg_conf,
        cls: BATCH_CLASS,
        conf: f.seg_conf,
        status: STATUS_COUNTED,
        fish_count: result.fish_count,
      },
    };
  }

  /** Remove stored batch photos, but only inside this round's own folder (rows can come from a restored backup). */
  async function removePhotoFiles(roundId, ...paths) {
    if (typeof photoStore.deletePhoto !== 'function') return;
    const prefix = `uploads/round_${roundId}/`;
    for (const p of paths) {
      if (typeof p === 'string' && p.startsWith(prefix) && !p.includes('..')) await photoStore.deletePhoto(p);
    }
  }

  async function removeUnreferencedFiles(roundId, paths) {
    const unique = [...new Set(paths.filter(Boolean))];
    for (const p of unique) {
      const inUse = await db.one('SELECT 1 FROM photos WHERE path = ? OR annotated_path = ? LIMIT 1', [p, p]);
      if (!inUse) await removePhotoFiles(roundId, p);
    }
  }

  async function nextUniqueStamp(roundId) {
    const taken = new Set((await batchesOf(roundId)).map((b) => String(b.id)));
    const existing = await db.all(
      'SELECT p.path FROM photos p JOIN fish f ON f.id = p.fish_id WHERE f.round_id = ?',
      [roundId],
    );
    const usedPaths = new Set(existing.map((row) => row.path));
    let stamp = Math.floor(now() * 1000);
    while (
      taken.has(String(stamp))
      || usedPaths.has(`uploads/round_${roundId}/batch_${stamp}.jpg`)
      || usedPaths.has(`uploads/round_${roundId}/auto_${stamp}.jpg`)
    ) {
      stamp += 1;
    }
    return stamp;
  }

  async function persistBatchRows(roundId, result, rawPath, annotatedPath, stamp) {
    const prior = await batchesOf(roundId);
    const batch = { id: String(stamp), n: prior.reduce((m, b) => Math.max(m, Number(b.n) || 0), 0) + 1 };
    const fishIds = [];
    try {
      for (const f of result.fish) {
        const fid = await db.insert('fish', {
          round_id: roundId,
          code: `B${batch.n}-${String(f.index).padStart(2, '0')}`,
          source: 'real',
          status: UNSCREENED,
        });
        fishIds.push(fid);
        await db.insert('photos', {
          fish_id: fid,
          side: 'A',
          path: rawPath,
          annotated_path: result.annotated ? annotatedPath : null,
          ok: 1,
          current: 1,
          result_json: JSON.stringify(batchFishResult(result, f, batch)),
        });
        await reprocessFish(fid);
      }
    } catch (err) {
      for (const fid of fishIds) {
        try {
          await db.run('DELETE FROM fish WHERE id = ?', [fid]);
        } catch {
          // Best-effort rollback of the fish inserted for this batch.
        }
      }
      throw err;
    }
    return { batch, fishIds };
  }

  async function batchResponsePayload(roundId, result, batch) {
    const view = (await batchesOf(roundId)).find((b) => b.id === batch.id) || null;
    return {
      id: batch.id,
      n: batch.n,
      fish_count: result.fish_count,
      adjusted_count: view?.adjusted_count ?? null,
      effective_count: view?.effective_count ?? result.fish_count,
      fish: result.fish,
      reasons: result.reasons,
      quality: result.quality,
      annotated_url: view?.annotated_url ?? null,
      raw_url: view?.raw_url ?? null,
    };
  }

  async function uploadBatchPhoto(roundId, formDataOrFile) {
    const r = await roundRow(roundId);
    if (r.status !== 'draft') throw new LocalApiError('A completed round cannot be edited.', 400);
    if (r.capture_mode !== 'batch') throw new LocalApiError('This round takes single-fish photos.', 400);

    const file = typeof formDataOrFile?.get === 'function' ? formDataOrFile.get('file') : formDataOrFile;
    if (!file) throw new LocalApiError('Photo file is required.', 400);
    if (typeof file.size === 'number' && file.size > MAX_PHOTO_BYTES) {
      throw new LocalApiError('Photo is larger than 20 MB.', 413);
    }

    const stamp = await nextUniqueStamp(roundId);
    const { rawPath, annotatedPath } = buildBatchPhotoPaths(r.id, stamp);
    await photoStore.savePhoto(rawPath, file);

    let result;
    let persisted;
    try {
      try {
        result = normalizeBatchResult(await vision.processBatchPhoto({
          photoPath: rawPath,
          annotatedPath,
          segConf: DEFAULT_SEG_CONF,
        }));
      } catch (err) {
        throw new LocalApiError(err?.message || 'On-device batch processing failed.', 400);
      }
      persisted = await persistBatchRows(roundId, result, rawPath, annotatedPath, stamp);
    } catch (err) {
      await removePhotoFiles(roundId, rawPath, annotatedPath);
      throw err;
    }
    if (persisted.fishIds.length === 0) await removePhotoFiles(roundId, rawPath, annotatedPath);

    return {
      batch: await batchResponsePayload(roundId, result, persisted.batch),
      round: await getRound(roundId),
    };
  }

  async function uploadAutoPhoto(roundId, formDataOrFile) {
    const r = await roundRow(roundId);
    if (r.status !== 'draft') throw new LocalApiError('A completed round cannot be edited.', 400);
    if (r.capture_mode !== 'auto') throw new LocalApiError('This round uses a fixed capture mode.', 400);

    const file = typeof formDataOrFile?.get === 'function' ? formDataOrFile.get('file') : formDataOrFile;
    if (!file) throw new LocalApiError('Photo file is required.', 400);
    if (typeof file.size === 'number' && file.size > MAX_PHOTO_BYTES) {
      throw new LocalApiError('Photo is larger than 20 MB.', 413);
    }

    const t = await getThresholds();
    const stamp = await nextUniqueStamp(roundId);
    const { rawPath, annotatedPath } = buildAutoPhotoPaths(r.id, stamp);
    await photoStore.savePhoto(rawPath, file);

    let singleFishId = null;
    try {
      let autoRes;
      try {
        autoRes = normalizeAutoResult(await vision.processAutoPhoto({
          photoPath: rawPath,
          annotatedPath,
          detConf: t.det_conf,
          segConf: DEFAULT_SEG_CONF,
        }));
      } catch (err) {
        throw new LocalApiError(err?.message || 'On-device auto vision processing failed.', 400);
      }

      if (autoRes.mode === 'batch') {
        const result = autoRes.batch;
        const { batch, fishIds } = await persistBatchRows(roundId, result, rawPath, annotatedPath, stamp);
        if (fishIds.length === 0) await removePhotoFiles(roundId, rawPath, annotatedPath);
        return {
          mode: 'batch',
          batch: await batchResponsePayload(roundId, result, batch),
          round: await getRound(roundId),
        };
      }

      const single = autoRes.single;
      const code = await nextSingleFishCode(roundId);
      singleFishId = await db.insert('fish', {
        round_id: roundId,
        code,
        source: 'real',
        status: UNSCREENED,
      });
      await db.insert('photos', {
        fish_id: singleFishId,
        side: 'A',
        path: rawPath,
        annotated_path: single.annotated ? annotatedPath : null,
        ok: single.ok ? 1 : 0,
        current: 1,
        result_json: JSON.stringify(single),
      });
      const fish = await reprocessFish(singleFishId);
      return {
        mode: 'single',
        fish,
        round: await getRound(roundId),
      };
    } catch (err) {
      if (singleFishId !== null) {
        try {
          await db.run('DELETE FROM fish WHERE id = ?', [singleFishId]);
        } catch {
          // Best-effort rollback of single fish row.
        }
      }
      await removePhotoFiles(roundId, rawPath, annotatedPath);
      throw err;
    }
  }

  async function switchFishToBatch(fishId) {
    const f = await db.one('SELECT * FROM fish WHERE id = ?', [fishId]);
    if (!f) throw new LocalApiError('Fish not found', 404);
    const roundId = f.round_id;
    const r = await roundRow(roundId);
    if (r.status !== 'draft') throw new LocalApiError('A completed round cannot be edited.', 400);
    if (r.capture_mode !== 'auto') {
      throw new LocalApiError('Mode switching is only available in automatic capture rounds.', 400);
    }
    if (await fishHasBatchPhoto(fishId)) {
      throw new LocalApiError('This fish is already part of a batch photo.', 400);
    }
    const sideA = await db.one(
      "SELECT * FROM photos WHERE fish_id = ? AND side = 'A' AND current = 1 ORDER BY id DESC LIMIT 1",
      [fishId],
    );
    if (!sideA || !sideA.path) {
      throw new LocalApiError('No Side A photo found to switch to batch.', 400);
    }

    let rawBlob;
    try {
      rawBlob = await photoStore.readPhotoBlob(sideA.path);
    } catch {
      rawBlob = null;
    }
    if (!rawBlob) throw new LocalApiError('Saved raw photo is missing.', 400);

    const stamp = await nextUniqueStamp(roundId);
    const { rawPath, annotatedPath } = buildBatchPhotoPaths(roundId, stamp);
    await photoStore.savePhoto(rawPath, rawBlob);

    const oldPhotos = await db.all('SELECT path, annotated_path FROM photos WHERE fish_id = ?', [fishId]);
    const oldPaths = oldPhotos.flatMap((row) => [row.path, row.annotated_path]).filter(Boolean);

    let result;
    let persisted;
    try {
      try {
        result = normalizeBatchResult(await vision.processBatchPhoto({
          photoPath: rawPath,
          annotatedPath,
          segConf: DEFAULT_SEG_CONF,
        }));
      } catch (err) {
        throw new LocalApiError(err?.message || 'On-device batch processing failed.', 400);
      }
      if (result.fish_count === 0) {
        throw new LocalApiError('No multiple tilapia found in that photo to switch to batch.', 400);
      }
      persisted = await persistBatchRows(roundId, result, rawPath, annotatedPath, stamp);
    } catch (err) {
      await removePhotoFiles(roundId, rawPath, annotatedPath);
      throw err;
    }

    await db.run('DELETE FROM fish WHERE id = ?', [fishId]);
    await removeUnreferencedFiles(roundId, oldPaths);

    return {
      mode: 'batch',
      batch: await batchResponsePayload(roundId, result, persisted.batch),
      round: await getRound(roundId),
    };
  }

  async function switchBatchToSingle(roundId, batchId) {
    const r = await roundRow(roundId);
    if (r.status !== 'draft') throw new LocalApiError('A completed round cannot be edited.', 400);
    if (r.capture_mode !== 'auto') {
      throw new LocalApiError('Mode switching is only available in automatic capture rounds.', 400);
    }
    const rows = (await batchPhotoRows(roundId)).filter(({ batch }) => batch.id === String(batchId));
    if (!rows.length) throw new LocalApiError('Batch photo not found', 404);
    const oldRaw = rows[0].p.path;
    const oldAnn = rows[0].p.annotated_path;

    let rawBlob;
    try {
      rawBlob = await photoStore.readPhotoBlob(oldRaw);
    } catch {
      rawBlob = null;
    }
    if (!rawBlob) throw new LocalApiError('Saved raw photo is missing.', 400);

    const t = await getThresholds();
    const stamp = await nextUniqueStamp(roundId);
    const { rawPath, annotatedPath } = buildAutoPhotoPaths(roundId, stamp);
    await photoStore.savePhoto(rawPath, rawBlob);

    let singleFishId = null;
    let fish;
    try {
      let result;
      try {
        result = await vision.processPhoto({
          photoPath: rawPath,
          annotatedPath,
          detConf: t.det_conf,
        });
      } catch (err) {
        throw new LocalApiError(err?.message || 'On-device vision processing failed.', 400);
      }
      const code = await nextSingleFishCode(roundId);
      singleFishId = await db.insert('fish', {
        round_id: roundId,
        code,
        source: 'real',
        status: UNSCREENED,
      });
      await db.insert('photos', {
        fish_id: singleFishId,
        side: 'A',
        path: rawPath,
        annotated_path: result.annotated ? annotatedPath : null,
        ok: result.ok ? 1 : 0,
        current: 1,
        result_json: JSON.stringify(result),
      });
      fish = await reprocessFish(singleFishId);
    } catch (err) {
      if (singleFishId !== null) {
        try {
          await db.run('DELETE FROM fish WHERE id = ?', [singleFishId]);
        } catch {
          // Best-effort rollback of single fish row.
        }
      }
      await removePhotoFiles(roundId, rawPath, annotatedPath);
      throw err;
    }

    for (const { p } of rows) {
      await db.run('DELETE FROM fish WHERE id = ?', [p.fish_id]);
    }
    await removeUnreferencedFiles(roundId, [oldRaw, oldAnn]);

    return {
      mode: 'single',
      fish,
      round: await getRound(roundId),
    };
  }

  async function deleteBatch(roundId, batchId) {
    const r = await roundRow(roundId);
    if (r.status !== 'draft') throw new LocalApiError('A completed round cannot be edited.', 400);
    const rows = (await batchPhotoRows(roundId)).filter(({ batch }) => batch.id === String(batchId));
    if (!rows.length) throw new LocalApiError('Batch photo not found', 404);
    for (const { p } of rows) {
      await db.run('DELETE FROM fish WHERE id = ?', [p.fish_id]);
    }
    await removePhotoFiles(roundId, rows[0].p.path, rows[0].p.annotated_path);
    return getRound(roundId);
  }

  async function setBatchAdjustment(roundId, batchId, body) {
    const r = await roundRow(roundId);
    if (r.status !== 'draft') throw new LocalApiError('A completed round cannot be edited.', 400);
    const rows = (await batchPhotoRows(roundId)).filter(({ batch }) => batch.id === String(batchId));
    if (!rows.length) throw new LocalApiError('Batch photo not found', 404);
    if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.hasOwn(body, 'adjusted_count')) {
      throw new LocalApiError('adjusted_count is required.', 400);
    }
    const value = body.adjusted_count;
    if (value !== null && (typeof value !== 'number' || !Number.isInteger(value) || typeof value === 'boolean')) {
      throw new LocalApiError('adjusted_count must be an integer or null.', 400);
    }
    if (value !== null && (value < 0 || value > 500)) {
      throw new LocalApiError('adjusted_count must be between 0 and 500.', 400);
    }
    const rawCount = Number.isInteger(rows[0].batch.fish_count) && rows[0].batch.fish_count >= 0
      ? rows[0].batch.fish_count : rows.length;
    const stored = value === null || value === rawCount ? null : value;
    const statements = rows.map(({ p }) => {
      const result = parseJsonSafe(p.result_json, {});
      const batch = result.batch && typeof result.batch === 'object' ? { ...result.batch } : null;
      if (!batch) return null;
      if (stored === null) delete batch.adjusted_count;
      else batch.adjusted_count = stored;
      return { sql: 'UPDATE photos SET result_json = ? WHERE id = ?', params: [JSON.stringify({ ...result, batch }), p.id] };
    }).filter(Boolean);
    await db.transaction(statements);
    return getRound(roundId);
  }

  async function getPhotoBlob(photoId, kind) {
    if (kind !== 'raw' && kind !== 'annotated') {
      throw new LocalApiError('Not found', 404);
    }
    const p = await db.one('SELECT * FROM photos WHERE id = ?', [photoId]);
    const relPath = p ? (kind === 'annotated' ? p.annotated_path : p.path) : null;
    if (!relPath) throw new LocalApiError('Photo not found', 404);
    let blob;
    try {
      blob = await photoStore.readPhotoBlob(relPath);
    } catch {
      blob = null;
    }
    if (!blob) throw new LocalApiError('Photo not found', 404);
    return blob;
  }

  // ------------------------------------------------------------------ verified label / dashboard / pond overview
  async function reviewFish(fishId, signs, note, username) {
    await getFish(fishId);
    if (!TECH_SIGNS.has(signs)) {
      throw new LocalApiError('Signs must be none, erosion, red_sores or other.', 400);
    }
    const cleanNote = note ? String(note).slice(0, 500) : null;
    await db.update('fish', fishId, {
      tech_signs: signs,
      tech_note: cleanNote,
      reviewed_by: username,
      reviewed_at: now(),
    });
    return getFish(fishId);
  }

  async function pondOverview(pondId) {
    const pond = await getPond(pondId);
    const rounds = await db.all('SELECT * FROM rounds WHERE pond_id = ? ORDER BY sampled_at DESC, id DESC', [pondId]);
    const briefs = [];
    for (const r of rounds) briefs.push(await roundBrief(r));
    const latest = rounds.find((r) => r.status === 'completed') || null;
    const pts = await historyPoints(pondId);
    return {
      pond,
      rounds: briefs,
      latest: latest
        ? { ...(await roundBrief(latest)), assessment: assessmentOf(latest, latest.snapshot_json) }
        : null,
      growth: growthTrend(pts.map((p) => [p.doc, p.avg]), await getThresholds()),
      points: pts,
    };
  }

  async function dashboard() {
    const ponds = await listPonds(false);
    const out = [];
    for (const p of ponds) {
      const rounds = await db.all('SELECT * FROM rounds WHERE pond_id = ? ORDER BY sampled_at DESC, id DESC', [p.id]);
      const latest = rounds.find((r) => r.status === 'completed') || null;
      out.push({
        pond: p,
        latest: latest ? await roundBrief(latest) : null,
        drafts: rounds.filter((r) => r.status === 'draft').map((r) => r.id),
        n_rounds: rounds.length,
      });
    }
    const wInfo = await weightModelInfo();
    return {
      ponds: out,
      screener: await getScreenerInfo(),
      weight_model: wInfo.active,
      thresholds_confirmed: Boolean(await db.getSetting('thresholds_confirmed', false)),
    };
  }

  // ------------------------------------------------------------------ thresholds & weight models
  async function thresholdsMeta() {
    const histRows = await db.all('SELECT * FROM threshold_history ORDER BY id DESC LIMIT 100');
    const history = histRows.map((h) => {
      const copy = { ...h };
      copy.changes = parseJsonSafe(copy.changes_json, {});
      delete copy.changes_json;
      copy.confirmed = Boolean(copy.confirmed);
      return copy;
    });
    return {
      values: await getThresholds(),
      defaults: { ...DEFAULT_THRESHOLDS },
      groups: GROUPS,
      labels: LABELS,
      confirmed: Boolean(await db.getSetting('thresholds_confirmed', false)),
      history,
    };
  }

  async function updateThresholds(changes, username, confirmed = null) {
    const old = await getThresholds();
    const merged = { ...old };
    for (const [k, v] of Object.entries(changes || {})) {
      if (Object.hasOwn(old, k)) merged[k] = v;
    }
    let next;
    try {
      next = createThresholds(merged);
    } catch (err) {
      throw new LocalApiError(err.message, 400);
    }
    const errMsg = validateThresholds(next);
    if (errMsg) throw new LocalApiError(errMsg, 400);

    const diff = {};
    for (const k of Object.keys(old)) {
      if (old[k] !== next[k]) diff[k] = [old[k], next[k]];
    }
    await db.setSetting('thresholds', next);
    if (confirmed !== null && confirmed !== undefined) {
      await db.setSetting('thresholds_confirmed', Boolean(confirmed));
    }
    if (Object.keys(diff).length > 0 || (confirmed !== null && confirmed !== undefined)) {
      await db.insert('threshold_history', {
        ts: now(),
        user: username,
        changes_json: JSON.stringify(diff),
        confirmed: confirmed ? 1 : 0,
      });
    }
    await refreshDrafts();
    return thresholdsMeta();
  }

  async function fitRows(includeDemo) {
    const rows = includeDemo
      ? await db.all(
        'SELECT f.length_cm AS L, f.area_cm2 AS A, f.scale_weight_g AS W, r.pond_id AS grp, r.id AS rid '
        + 'FROM fish f JOIN rounds r ON r.id = f.round_id '
        + 'WHERE f.length_cm IS NOT NULL AND f.area_cm2 IS NOT NULL AND f.scale_weight_g IS NOT NULL',
      )
      : await db.all(
        "SELECT f.length_cm AS L, f.area_cm2 AS A, f.scale_weight_g AS W, r.pond_id AS grp, r.id AS rid "
        + "FROM fish f JOIN rounds r ON r.id = f.round_id "
        + "WHERE f.length_cm IS NOT NULL AND f.area_cm2 IS NOT NULL AND f.scale_weight_g IS NOT NULL AND f.source = 'real'",
      );
    const byPond = new Set(rows.map((r) => r.grp)).size >= 2;
    return {
      rows: rows.map((r) => ({ L: r.L, A: r.A, W: r.W, group: byPond ? r.grp : r.rid })),
      scheme: byPond ? 'leave one pond out' : 'leave one round out',
    };
  }

  async function weightModelInfo() {
    const row = await db.one('SELECT * FROM weight_models WHERE fit_json IS NOT NULL ORDER BY id DESC LIMIT 1');
    const realData = await fitRows(false);
    const allData = await fitRows(true);
    const active = await activeWeightModel();
    const t = await getThresholds();
    return {
      active: {
        id: active.id ?? null,
        label: active.label,
        kind: active.kind,
        provisional: active.kind === 'power',
        terms: active.terms ?? null,
        range_L: active.range_L ?? null,
      },
      last_fit: row ? parseJsonSafe(row.fit_json, null) : null,
      last_fit_at: row ? row.created_at : null,
      available_rows: { real: realData.rows.length, including_demo: allData.rows.length },
      min_rows: t.weight_fit_min_fish,
    };
  }

  async function fitWeightModel(username, includeDemo = false) {
    const { rows, scheme } = await fitRows(includeDemo);
    let fit;
    try {
      fit = fitModels(rows, await getThresholds());
    } catch (err) {
      throw new LocalApiError(err.message, 400);
    }
    fit.cv_scheme = scheme;
    const chosen = fit[fit.selected];
    await db.run('UPDATE weight_models SET active = 0');
    await db.insert('weight_models', {
      created_by: username,
      kind: 'ols',
      model_json: JSON.stringify(chosen),
      fit_json: JSON.stringify(fit),
      includes_demo: includeDemo ? 1 : 0,
      active: 1,
    });
    await refreshDrafts();
    return weightModelInfo();
  }

  async function resetWeightModel() {
    await db.run('UPDATE weight_models SET active = 0');
    await refreshDrafts();
    return weightModelInfo();
  }

  // ------------------------------------------------------------------ evaluation / exports / content
  async function evaluation(includeDemo = true) {
    const rounds = includeDemo
      ? await db.all("SELECT * FROM rounds WHERE status = 'completed'")
      : await db.all("SELECT * FROM rounds WHERE status = 'completed' AND source = 'real'");

    const hp = [];
    const rp = [];
    for (const r of rounds) {
      const snap = parseJsonSafe(r.snapshot_json, null);
      if (!snap) continue;
      const isPureCount = r.capture_mode === 'batch'
        || snap.health?.status === COUNT_ONLY
        || (r.capture_mode === 'auto' && snap.summary?.single_fish_count === 0);
      // Count-only rounds give no health verdict: keep them out of the health agreement.
      if (r.tech_health && !isPureCount) hp.push([snap.health.status, r.tech_health]);
      if (r.tech_readiness) {
        const sysR = snap.readiness.status;
        rp.push([sysR === SIZE_REVIEW ? APPROACHING : sysR, r.tech_readiness]);
      }
    }

    const fish = includeDemo
      ? await db.all('SELECT f.*, r.capture_mode FROM fish f JOIN rounds r ON r.id = f.round_id')
      : await db.all("SELECT f.*, r.capture_mode FROM fish f JOIN rounds r ON r.id = f.round_id WHERE f.source = 'real'");
    const allCurrentPhotos = await db.all('SELECT fish_id, result_json FROM photos WHERE current = 1');
    const batchPhotoFishIds = new Set(
      allCurrentPhotos
        .filter((p) => Boolean(parseJsonSafe(p.result_json, {})?.batch))
        .map((p) => p.fish_id),
    );
    // Batch fish (in legacy batch rounds or auto rounds) are counted, never screened.
    const screenedFish = fish.filter((f) => f.capture_mode !== 'batch' && !batchPhotoFishIds.has(f.id));

    const techMap = { none: HEALTHY, erosion: EROSION, red_sores: RED_SORES, other: 'Other defect' };
    const screenLabels = [...CLASSES];
    const screenPairs = screenedFish
      .filter((f) => Boolean(f.tech_signs))
      .map((f) => [f.cls || UNSCREENED, techMap[f.tech_signs]]);
    const referPairs = screenedFish
      .filter((f) => Boolean(f.tech_signs))
      .map((f) => [f.status, f.tech_signs === 'erosion' || f.tech_signs === 'red_sores' ? REFER : 'no']);
    const sm = agreement(screenPairs, screenLabels);

    const perRound = new Map();
    for (const f of fish) {
      if (f.est_weight_g !== null && f.est_weight_g !== undefined && f.scale_weight_g !== null && f.scale_weight_g !== undefined) {
        const list = perRound.get(f.round_id) || [];
        list.push([f.est_weight_g, f.scale_weight_g]);
        perRound.set(f.round_id, list);
      }
    }
    const avgPairs = [...perRound.values()].map((list) => [
      list.reduce((s, [a]) => s + a, 0) / list.length,
      list.reduce((s, [, b]) => s + b, 0) / list.length,
    ]);

    const retakeRow = includeDemo
      ? await db.one('SELECT COUNT(*) AS total, SUM(CASE WHEN p.ok = 0 THEN 1 ELSE 0 END) AS failed FROM photos p JOIN fish f ON f.id = p.fish_id')
      : await db.one("SELECT COUNT(*) AS total, SUM(CASE WHEN p.ok = 0 THEN 1 ELSE 0 END) AS failed FROM photos p JOIN fish f ON f.id = p.fish_id WHERE f.source = 'real'");
    const totalPhotos = retakeRow?.total || 0;
    const failedPhotos = retakeRow?.failed || 0;

    return {
      health: { ...agreement(hp, HEALTH_LABELS), refer_recall: referRecall(hp) },
      readiness: agreement(rp, READY_LABELS),
      screening: {
        ...sm,
        n_reviewed: screenPairs.length,
        other_or_unscreened: screenPairs.filter(([s, t]) => !screenLabels.includes(s) || !screenLabels.includes(t)).length,
        fish_refer_recall: referRecall(referPairs),
      },
      length_error: errorStats(fish.map((f) => [f.length_cm, f.ruler_length_cm])),
      weight_error: errorStats(fish.map((f) => [f.est_weight_g, f.scale_weight_g])),
      avg_weight_error: errorStats(avgPairs),
      retakes: {
        total: totalPhotos,
        failed: failedPhotos,
        rate: totalPhotos > 0 ? roundTo(failedPhotos / totalPhotos, 4) : null,
      },
      weight_model: await weightModelInfo(),
      rounds_used: rounds.length,
      demo_rounds: rounds.filter((r) => r.source === 'demo').length,
      benchmarks: buildOfflineBenchmarks(await getScreenerInfo()),
    };
  }

  /** One fish CSV row. Batch fish read as Tilapia / Counted with the segmenter's confidence. */
  function csvFishRow(raw) {
    const { _result_json: rj, ...row } = raw;
    row.capture_mode = row.capture_mode || 'single';
    const b = parseJsonSafe(rj, {})?.batch || null;
    if (row.capture_mode === 'batch' || b) {
      row.cls = BATCH_CLASS;
      row.conf = b?.seg_conf ?? null;
      row.status = COUNTED;
    }
    return row;
  }

  async function exportCsvBlob(kind, roundId = null) {
    let rows;
    if (kind === 'fish') {
      let sql = 'SELECT p.name AS pond, r.id AS round_id, r.sampled_at, r.days_of_culture, r.capture_mode, f.code, '
        + 'f.source, f.cls, f.conf, f.status, f.length_cm, f.area_cm2, f.est_weight_g, f.k, f.scale_weight_g, '
        + 'f.ruler_length_cm, f.tech_signs, f.tech_note, f.sides, '
        + '(SELECT ph.result_json FROM photos ph WHERE ph.fish_id = f.id AND ph.current = 1 ORDER BY ph.id LIMIT 1) AS _result_json '
        + 'FROM fish f JOIN rounds r ON r.id = f.round_id JOIN ponds p ON p.id = r.pond_id';
      const params = [];
      if (roundId !== null && roundId !== undefined) {
        sql += ' WHERE r.id = ?';
        params.push(roundId);
      }
      sql += ' ORDER BY r.sampled_at, f.id';
      rows = (await db.all(sql, params)).map(csvFishRow);
    } else if (kind === 'rounds') {
      const roundRows = await db.all(
        'SELECT r.*, p.name AS pond FROM rounds r JOIN ponds p ON p.id = r.pond_id ORDER BY r.sampled_at',
      );
      rows = [];
      for (const r of roundRows) {
        rows.push({ pond: r.pond, ...(await roundBrief(r)) });
      }
    } else {
      throw new LocalApiError('Unknown export', 404);
    }
    return new Blob([rowsToCsv(rows)], { type: 'text/csv;charset=utf-8' });
  }

  async function listContent() {
    return db.all('SELECT key, title, body_md, updated_at FROM content ORDER BY key');
  }

  async function getContent(key) {
    const c = await db.one('SELECT key, title, body_md, updated_at FROM content WHERE key = ?', [key]);
    if (!c) throw new LocalApiError('Page not found', 404);
    return c;
  }

  async function setContent(key, title, bodyMd) {
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle || cleanTitle.length > 120) {
      throw new LocalApiError('Title must be between 1 and 120 characters.', 400);
    }
    const cleanBody = String(bodyMd ?? '');
    if (cleanBody.length > 20_000) {
      throw new LocalApiError('Body exceeds maximum length.', 400);
    }
    await db.run(
      'INSERT INTO content (key, title, body_md, updated_at) VALUES (?, ?, ?, ?) '
      + 'ON CONFLICT(key) DO UPDATE SET title = excluded.title, body_md = excluded.body_md, updated_at = excluded.updated_at',
      [key, cleanTitle, cleanBody, now()],
    );
    return getContent(key);
  }

  // ------------------------------------------------------------------ router
  async function request(method, rawPath, body) {
    const m = String(method || 'GET').toUpperCase();
    const { pathname, query } = parseRoute(rawPath);

    // Public endpoints
    if (m === 'GET' && pathname === '/api/system') {
      return {
        offline: true,
        demo: true,
        screener: await getScreenerInfo(),
        demo_accounts: DEMO_ACCOUNTS.map(({ username, password }) => ({ username, password })),
      };
    }
    if (m === 'POST' && pathname === '/api/auth/login') return login(body);
    if (m === 'POST' && pathname === '/api/auth/logout') return logout();
    if (m === 'GET' && pathname === '/api/auth/me') return requireAuth();

    // Profile
    if (m === 'PATCH' && pathname === '/api/profile') {
      const user = await requireAuth();
      return updateUser(user.id, { full_name: body?.full_name });
    }
    if (m === 'POST' && pathname === '/api/profile/password') {
      const user = await requireAuth();
      return changePassword(user.id, body?.current_password, body?.new_password);
    }

    // Dashboard & Ponds
    if (m === 'GET' && pathname === '/api/dashboard') {
      await requireAuth();
      return dashboard();
    }
    if (m === 'GET' && pathname === '/api/ponds') {
      await requireAuth();
      const inc = query.get('include_archived') === 'true' || query.get('include_archived') === '1';
      return listPonds(inc);
    }
    if (m === 'POST' && pathname === '/api/ponds') {
      await requireAuth();
      return createPond(body);
    }
    let match = pathname.match(/^\/api\/ponds\/(\d+)$/);
    if (match) {
      const pondId = parseIntId(match[1]);
      if (m === 'GET') {
        await requireAuth();
        return pondOverview(pondId);
      }
      if (m === 'PATCH') {
        await requireAuth();
        return updatePond(pondId, body);
      }
    }

    // Rounds
    if (m === 'POST' && pathname === '/api/rounds') {
      const user = await requireAuth();
      const pondId = parseIntId(String(body?.pond_id ?? ''));
      if (!pondId) throw new LocalApiError('pond_id is required.', 400);
      return createRound(pondId, body, user.username);
    }
    match = pathname.match(/^\/api\/rounds\/(\d+)$/);
    if (match) {
      const roundId = parseIntId(match[1]);
      if (m === 'GET') {
        await requireAuth();
        return getRound(roundId);
      }
      if (m === 'PATCH') {
        await requireAuth();
        return updateRound(roundId, body);
      }
      if (m === 'DELETE') {
        await requireAuth();
        return deleteRound(roundId);
      }
    }
    match = pathname.match(/^\/api\/rounds\/(\d+)\/complete$/);
    if (match && m === 'POST') {
      await requireAuth();
      return completeRound(parseIntId(match[1]));
    }
    match = pathname.match(/^\/api\/rounds\/(\d+)\/assessment$/);
    if (match && m === 'POST') {
      const user = await requireAuth();
      return setRoundAssessment(parseIntId(match[1]), body?.tech_health, body?.tech_readiness, user.username);
    }
    match = pathname.match(/^\/api\/rounds\/(\d+)\/fish$/);
    if (match && m === 'POST') {
      await requireAuth();
      return addFish(parseIntId(match[1]), body);
    }

    // Fish & Photos
    match = pathname.match(/^\/api\/fish\/(\d+)$/);
    if (match) {
      const fishId = parseIntId(match[1]);
      if (m === 'PATCH') {
        await requireAuth();
        return updateFish(fishId, body);
      }
      if (m === 'DELETE') {
        await requireAuth();
        return deleteFish(fishId);
      }
    }
    match = pathname.match(/^\/api\/fish\/(\d+)\/photos\/([^/]+)$/);
    if (match && m === 'POST') {
      await requireAuth();
      return uploadPhoto(parseIntId(match[1]), match[2], body);
    }
    match = pathname.match(/^\/api\/rounds\/(\d+)\/batch-photo$/);
    if (match && m === 'POST') {
      await requireAuth();
      return uploadBatchPhoto(parseIntId(match[1]), body);
    }
    match = pathname.match(/^\/api\/rounds\/(\d+)\/auto-photo$/);
    if (match && m === 'POST') {
      await requireAuth();
      return uploadAutoPhoto(parseIntId(match[1]), body);
    }
    match = pathname.match(/^\/api\/fish\/(\d+)\/switch-to-batch$/);
    if (match && m === 'POST') {
      await requireAuth();
      return switchFishToBatch(parseIntId(match[1]));
    }
    match = pathname.match(/^\/api\/rounds\/(\d+)\/batches\/(\d+)\/switch-to-single$/);
    if (match && m === 'POST') {
      await requireAuth();
      return switchBatchToSingle(parseIntId(match[1]), match[2]);
    }
    match = pathname.match(/^\/api\/rounds\/(\d+)\/batches\/(\d+)$/);
    if (match && m === 'PATCH') {
      await requireAuth();
      return setBatchAdjustment(parseIntId(match[1]), match[2], body);
    }
    if (match && m === 'DELETE') {
      await requireAuth();
      return deleteBatch(parseIntId(match[1]), match[2]);
    }
    match = pathname.match(/^\/api\/fish\/(\d+)\/review$/);
    if (match && m === 'POST') {
      const user = await requireAuth();
      return reviewFish(parseIntId(match[1]), body?.signs, body?.note ?? null, user.username);
    }

    // Thresholds
    if (m === 'GET' && pathname === '/api/thresholds') {
      await requireAuth();
      return thresholdsMeta();
    }
    if (m === 'PUT' && pathname === '/api/thresholds') {
      const user = await requireAuth();
      return updateThresholds(body?.values || {}, user.username, body?.confirmed ?? null);
    }

    // Weight model
    if (m === 'GET' && pathname === '/api/weight-model') {
      await requireAuth();
      return weightModelInfo();
    }
    if (m === 'POST' && pathname === '/api/weight-model/fit') {
      const user = await requireAuth();
      return fitWeightModel(user.username, Boolean(body?.include_demo));
    }
    if (m === 'POST' && pathname === '/api/weight-model/reset') {
      await requireAuth();
      return resetWeightModel();
    }

    // Evaluation
    if (m === 'GET' && pathname === '/api/evaluation') {
      await requireAuth();
      const inc = query.get('include_demo');
      const includeDemo = inc === null ? true : !(inc === 'false' || inc === '0');
      return evaluation(includeDemo);
    }

    // Content
    if (m === 'GET' && pathname === '/api/content') {
      await requireAuth();
      return listContent();
    }
    match = pathname.match(/^\/api\/content\/([a-zA-Z0-9_-]+)$/);
    if (match) {
      if (m === 'GET') {
        await requireAuth();
        return getContent(match[1]);
      }
      if (m === 'PUT') {
        await requireAuth();
        return setContent(match[1], body?.title, body?.body_md);
      }
    }

    throw new LocalApiError(`Offline endpoint not supported: ${m} ${pathname}`, 404);
  }

  async function fetchBlob(rawPath) {
    const { pathname, query } = parseRoute(rawPath);

    let match = pathname.match(/^\/api\/photos\/(\d+)(?:\/(raw|annotated))?$/);
    if (match) {
      await requireAuth();
      const kind = match[2] || 'raw';
      return getPhotoBlob(parseIntId(match[1]), kind);
    }

    match = pathname.match(/^\/api\/export\/(fish|rounds)\.csv$/);
    if (match) {
      await requireAuth();
      let roundId = null;
      if (query.has('round_id')) {
        const parsed = parseIntId(query.get('round_id') || '');
        if (!parsed) throw new LocalApiError('round_id must be a positive integer.', 400);
        roundId = parsed;
      }
      return exportCsvBlob(match[1], roundId);
    }

    throw new LocalApiError(`Offline file endpoint not available: ${pathname}`, 404);
  }

  return {
    db,
    photoStore,
    request,
    fetchBlob,
  };
}

let defaultApiPromise = null;

/**
 * Lazily initialize the singleton offline SQLite database + seed data on Android.
 */
export function getDefaultLocalApi() {
  if (!defaultApiPromise) {
    defaultApiPromise = (async () => {
      const adapter = await createCapacitorSqliteAdapter();
      const db = new OfflineDatabase(adapter);
      await db.initSchema();
      await seedOfflineDb(db);
      return createLocalApi({
        db,
        photoStore: createCapacitorPhotoStore(),
        vision: aquaVision,
      });
    })().catch((err) => {
      defaultApiPromise = null;
      throw err;
    });
  }
  return defaultApiPromise;
}
