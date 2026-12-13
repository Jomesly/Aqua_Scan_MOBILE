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
  ROLES,
  sha256Hex,
  timingSafeEqualHex,
  verifyPassword,
} from './crypto.js';
import { createCapacitorSqliteAdapter, OfflineDatabase } from './db.js';
import { buildPhotoPaths, createCapacitorPhotoStore } from './photoStore.js';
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
  CLASSES,
  conditionFactor,
  EROSION,
  fishStatus,
  HEALTHY,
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

const CARETAKER = 'caretaker';
const TECH = 'technician';
const ADMIN = 'admin';
const SAMPLERS = [CARETAKER, ADMIN];
const REVIEWERS = [TECH, ADMIN];
const SIDES = new Set(['A', 'B']);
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
      'SELECT id, username, full_name, role, active, created_at FROM users WHERE id = ?',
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

  async function requireRole(allowedRoles) {
    const user = await requireAuth();
    if (!allowedRoles.includes(user.role)) {
      throw new LocalApiError('Your role cannot do this.', 403);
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

  async function createUser(data) {
    const username = String(data?.username || '').trim().toLowerCase();
    const password = String(data?.password || '');
    const role = data?.role;
    if (username.length < 2 || username.length > 40) {
      throw new LocalApiError('Username must be between 2 and 40 characters.', 400);
    }
    if (password.length < 6) {
      throw new LocalApiError('Username is required and the password needs at least 6 characters.', 400);
    }
    if (!ROLES.includes(role)) {
      throw new LocalApiError('Role must be caretaker, technician or admin.', 400);
    }
    const existing = await db.one('SELECT id FROM users WHERE username = ?', [username]);
    if (existing) throw new LocalApiError('That username is taken.', 400);
    const pwHash = await hashPassword(password, ...hashOpts);
    const uid = await db.insert('users', {
      username,
      full_name: data?.full_name ? String(data.full_name).trim() : username,
      role,
      pw_hash: pwHash,
      active: 1,
    });
    return getUser(uid);
  }

  async function listUsers() {
    const rows = await db.all('SELECT id, username, full_name, role, active, created_at FROM users ORDER BY role, username');
    return rows.map((u) => ({ ...u, active: Boolean(u.active) }));
  }

  async function updateUser(uid, data, actingUserId) {
    const user = await getUser(uid);
    const values = {};
    if (Object.hasOwn(data || {}, 'full_name') && data.full_name !== null && data.full_name !== undefined) {
      const name = String(data.full_name).trim();
      if (!name || name.length > 80) throw new LocalApiError('Full name must be 1 to 80 characters.', 400);
      values.full_name = name;
    }
    if (Object.hasOwn(data || {}, 'role') && data.role !== null && data.role !== undefined) {
      if (!ROLES.includes(data.role)) throw new LocalApiError('Unknown role.', 400);
      values.role = data.role;
    }
    if (Object.hasOwn(data || {}, 'active') && data.active !== null && data.active !== undefined) {
      values.active = data.active ? 1 : 0;
    }
    if (data?.password) {
      if (String(data.password).length < 6) {
        throw new LocalApiError('The password needs at least 6 characters.', 400);
      }
      values.pw_hash = await hashPassword(String(data.password), ...hashOpts);
    }
    const nextRole = values.role ?? user.role;
    const nextActive = values.active ?? (user.active ? 1 : 0);
    const demoting = user.role === ADMIN && (nextRole !== ADMIN || nextActive === 0);
    if (demoting) {
      const row = await db.one('SELECT COUNT(*) AS n FROM users WHERE role = ? AND active = 1', [ADMIN]);
      if ((row?.n ?? 0) <= 1) {
        throw new LocalApiError('At least one active administrator must remain.', 400);
      }
    }
    if (uid === actingUserId && values.active === 0) {
      throw new LocalApiError('You cannot deactivate your own account.', 400);
    }
    await db.update('users', uid, values);
    if (values.active === 0 || values.pw_hash) {
      await revokeSessionForUser(uid);
    }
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

  async function deriveFish(fishId, t = null, model = null) {
    const thresholds = t || (await getThresholds());
    const wModel = model || (await activeWeightModel());
    const f = await db.one('SELECT * FROM fish WHERE id = ?', [fishId]);
    if (!f) return;
    const w = predictWeight(wModel, f.length_cm, f.area_cm2);
    const k = conditionFactor(w, f.length_cm);
    const st = fishStatus(f.cls, f.conf, k, thresholds);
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
    const h = pondStatus(fishRows.map((f) => f.status), t);
    const weights = fishRows.map((f) => f.est_weight_g).filter((w) => w !== null && w !== undefined);
    const ks = fishRows.map((f) => f.k).filter((k) => k !== null && k !== undefined);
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
    const ready = readiness(weights, meanK, r.days_of_culture, growth, h.status, t);

    const classes = {};
    for (const c of CLASSES) classes[c] = fishRows.filter((f) => f.cls === c).length;
    const statusCounts = {};
    for (const s of [...HEALTH_LABELS, UNSCREENED]) {
      statusCounts[s] = fishRows.filter((f) => f.status === s).length;
    }

    const model = await activeWeightModel();
    const screenerInfo = await getScreenerInfo();
    return {
      health: h,
      readiness: ready,
      growth,
      summary: {
        n_fish: fishRows.length,
        n_screened: fishRows.filter((f) => Boolean(f.cls)).length,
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
  }

  async function roundBrief(r) {
    const a = r.snapshot_json ? parseJsonSafe(r.snapshot_json, null) : await roundAssessment(r.id);
    return {
      id: r.id,
      sampled_at: r.sampled_at,
      days_of_culture: r.days_of_culture,
      status: r.status,
      source: r.source,
      board_mode: Boolean(r.board_mode),
      health: a.health.status,
      readiness: a.readiness.status,
      avg_weight_g: a.summary.avg_weight_g,
      biomass_kg: a.summary.biomass_kg,
      n_fish: a.summary.n_fish,
      refer: a.summary.status_counts?.[REFER] ?? 0,
      tech_health: r.tech_health ?? null,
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
    r.assessment = snap ? parseJsonSafe(snap, null) : await roundAssessment(roundId);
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
    const rid = await db.insert('rounds', {
      pond_id: pondId,
      sampled_at: sampledAt,
      days_of_culture: parsedDoc,
      fish_count_n: fishCountN,
      board_mode: data?.board_mode === undefined ? 1 : (data.board_mode ? 1 : 0),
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
    if (Object.hasOwn(data || {}, 'board_mode')) {
      values.board_mode = data.board_mode ? 1 : 0;
    }
    await db.update('rounds', roundId, values);
    if (Object.hasOwn(data || {}, 'board_mode')) {
      const fishRows = await db.all('SELECT id FROM fish WHERE round_id = ?', [roundId]);
      for (const f of fishRows) await reprocessFish(f.id);
    }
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
    const countRow = await db.one('SELECT COUNT(*) AS n FROM fish WHERE round_id = ?', [roundId]);
    const nextNum = (countRow?.n ?? 0) + 1;
    const code = data?.code ? String(data.code).trim() : `F${String(nextNum).padStart(2, '0')}`;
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
          boardMode: Boolean(r.board_mode),
          boardWidthCm: t.board_width_cm,
          boardHeightCm: t.board_height_cm,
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

  // ------------------------------------------------------------------ review / dashboard / pond overview
  async function reviewQueue() {
    const fishRows = await db.all(
      'SELECT f.*, r.pond_id, r.sampled_at, r.status AS round_status, p.name AS pond_name '
      + 'FROM fish f JOIN rounds r ON r.id = f.round_id JOIN ponds p ON p.id = r.pond_id '
      + 'WHERE f.status IN (?, ?) AND f.tech_signs IS NULL '
      + 'ORDER BY f.status DESC, r.sampled_at DESC',
      [REFER, WATCH],
    );
    const roundRows = await db.all(
      "SELECT r.*, p.name AS pond_name FROM rounds r JOIN ponds p ON p.id = r.pond_id "
      + "WHERE r.status = 'completed' AND (r.tech_health IS NULL OR r.tech_readiness IS NULL) "
      + 'ORDER BY r.sampled_at DESC',
    );

    const fish = [];
    for (const f of fishRows) {
      const view = await fishView(f);
      fish.push({ ...view, pond_name: f.pond_name, sampled_at: f.sampled_at });
    }
    const rounds = [];
    for (const r of roundRows) {
      rounds.push({ ...(await roundBrief(r)), pond_name: r.pond_name });
    }
    return { fish, rounds };
  }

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
        ? { ...(await roundBrief(latest)), assessment: parseJsonSafe(latest.snapshot_json, null) }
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
    const queue = await reviewQueue();
    const wInfo = await weightModelInfo();
    return {
      ponds: out,
      review_count: queue.fish.length,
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
      if (r.tech_health) hp.push([snap.health.status, r.tech_health]);
      if (r.tech_readiness) {
        const sysR = snap.readiness.status;
        rp.push([sysR === SIZE_REVIEW ? APPROACHING : sysR, r.tech_readiness]);
      }
    }

    const fish = includeDemo
      ? await db.all('SELECT f.* FROM fish f JOIN rounds r ON r.id = f.round_id')
      : await db.all("SELECT f.* FROM fish f JOIN rounds r ON r.id = f.round_id WHERE f.source = 'real'");

    const techMap = { none: HEALTHY, erosion: EROSION, red_sores: RED_SORES, other: 'Other defect' };
    const screenLabels = [...CLASSES];
    const screenPairs = fish
      .filter((f) => Boolean(f.tech_signs))
      .map((f) => [f.cls || UNSCREENED, techMap[f.tech_signs]]);
    const referPairs = fish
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

  async function exportCsvBlob(kind) {
    let rows;
    if (kind === 'fish') {
      rows = await db.all(
        'SELECT p.name AS pond, r.id AS round_id, r.sampled_at, r.days_of_culture, f.code, f.source, f.cls, '
        + 'f.conf, f.status, f.length_cm, f.area_cm2, f.est_weight_g, f.k, f.scale_weight_g, '
        + 'f.ruler_length_cm, f.tech_signs, f.tech_note, f.sides '
        + 'FROM fish f JOIN rounds r ON r.id = f.round_id JOIN ponds p ON p.id = r.pond_id '
        + 'ORDER BY r.sampled_at, f.id',
      );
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
        segmentation: 'classical (interim)',
        demo_accounts: DEMO_ACCOUNTS.map(({ username, password, role }) => ({ username, password, role })),
      };
    }
    if (m === 'POST' && pathname === '/api/auth/login') return login(body);
    if (m === 'POST' && pathname === '/api/auth/logout') return logout();
    if (m === 'GET' && pathname === '/api/auth/me') return requireAuth();

    // Profile
    if (m === 'PATCH' && pathname === '/api/profile') {
      const user = await requireAuth();
      return updateUser(user.id, { full_name: body?.full_name }, user.id);
    }
    if (m === 'POST' && pathname === '/api/profile/password') {
      const user = await requireAuth();
      return changePassword(user.id, body?.current_password, body?.new_password);
    }

    // Users (admin)
    if (m === 'GET' && pathname === '/api/users') {
      await requireRole([ADMIN]);
      return listUsers();
    }
    if (m === 'POST' && pathname === '/api/users') {
      await requireRole([ADMIN]);
      return createUser(body);
    }
    let match = pathname.match(/^\/api\/users\/(\d+)$/);
    if (match && m === 'PATCH') {
      const acting = await requireRole([ADMIN]);
      return updateUser(parseIntId(match[1]), body, acting.id);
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
      await requireRole([ADMIN]);
      return createPond(body);
    }
    match = pathname.match(/^\/api\/ponds\/(\d+)$/);
    if (match) {
      const pondId = parseIntId(match[1]);
      if (m === 'GET') {
        await requireAuth();
        return pondOverview(pondId);
      }
      if (m === 'PATCH') {
        await requireRole([ADMIN]);
        return updatePond(pondId, body);
      }
    }

    // Rounds
    if (m === 'POST' && pathname === '/api/rounds') {
      const user = await requireRole(SAMPLERS);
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
        await requireRole(SAMPLERS);
        return updateRound(roundId, body);
      }
      if (m === 'DELETE') {
        await requireRole(SAMPLERS);
        return deleteRound(roundId);
      }
    }
    match = pathname.match(/^\/api\/rounds\/(\d+)\/complete$/);
    if (match && m === 'POST') {
      await requireRole(SAMPLERS);
      return completeRound(parseIntId(match[1]));
    }
    match = pathname.match(/^\/api\/rounds\/(\d+)\/assessment$/);
    if (match && m === 'POST') {
      const user = await requireRole(REVIEWERS);
      return setRoundAssessment(parseIntId(match[1]), body?.tech_health, body?.tech_readiness, user.username);
    }
    match = pathname.match(/^\/api\/rounds\/(\d+)\/fish$/);
    if (match && m === 'POST') {
      await requireRole(SAMPLERS);
      return addFish(parseIntId(match[1]), body);
    }

    // Fish & Photos
    match = pathname.match(/^\/api\/fish\/(\d+)$/);
    if (match) {
      const fishId = parseIntId(match[1]);
      if (m === 'PATCH') {
        await requireRole(SAMPLERS);
        return updateFish(fishId, body);
      }
      if (m === 'DELETE') {
        await requireRole(SAMPLERS);
        return deleteFish(fishId);
      }
    }
    match = pathname.match(/^\/api\/fish\/(\d+)\/photos\/([^/]+)$/);
    if (match && m === 'POST') {
      await requireRole(SAMPLERS);
      return uploadPhoto(parseIntId(match[1]), match[2], body);
    }
    match = pathname.match(/^\/api\/fish\/(\d+)\/review$/);
    if (match && m === 'POST') {
      const user = await requireRole(REVIEWERS);
      return reviewFish(parseIntId(match[1]), body?.signs, body?.note ?? null, user.username);
    }

    // Review queue
    if (m === 'GET' && pathname === '/api/review/queue') {
      await requireRole(REVIEWERS);
      return reviewQueue();
    }

    // Thresholds
    if (m === 'GET' && pathname === '/api/thresholds') {
      await requireAuth();
      return thresholdsMeta();
    }
    if (m === 'PUT' && pathname === '/api/thresholds') {
      const user = await requireRole([ADMIN]);
      return updateThresholds(body?.values || {}, user.username, body?.confirmed ?? null);
    }

    // Weight model
    if (m === 'GET' && pathname === '/api/weight-model') {
      await requireAuth();
      return weightModelInfo();
    }
    if (m === 'POST' && pathname === '/api/weight-model/fit') {
      const user = await requireRole([ADMIN]);
      return fitWeightModel(user.username, Boolean(body?.include_demo));
    }
    if (m === 'POST' && pathname === '/api/weight-model/reset') {
      await requireRole([ADMIN]);
      return resetWeightModel();
    }

    // Evaluation
    if (m === 'GET' && pathname === '/api/evaluation') {
      await requireRole(REVIEWERS);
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
        await requireRole([ADMIN]);
        return setContent(match[1], body?.title, body?.body_md);
      }
    }

    throw new LocalApiError(`Offline endpoint not supported: ${m} ${pathname}`, 404);
  }

  async function fetchBlob(rawPath) {
    const { pathname } = parseRoute(rawPath);

    let match = pathname.match(/^\/api\/photos\/(\d+)(?:\/(raw|annotated))?$/);
    if (match) {
      await requireAuth();
      const kind = match[2] || 'raw';
      return getPhotoBlob(parseIntId(match[1]), kind);
    }

    match = pathname.match(/^\/api\/export\/(fish|rounds)\.csv$/);
    if (match) {
      await requireRole(REVIEWERS);
      return exportCsvBlob(match[1]);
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
