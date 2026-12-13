/**
 * Exact 9-table SQLite schema mirroring backend/tilapiers/db.py.
 */

export const SCHEMA_STATEMENTS = Object.freeze([
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    full_name TEXT,
    role TEXT NOT NULL DEFAULT 'operator',
    pw_hash TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at REAL NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ponds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    location TEXT,
    setup TEXT,
    stocked_at TEXT,
    stocked_count INTEGER,
    archived INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'real',
    created_at REAL NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS threshold_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts REAL NOT NULL,
    user TEXT,
    changes_json TEXT NOT NULL,
    confirmed INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS weight_models (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at REAL NOT NULL,
    created_by TEXT,
    kind TEXT NOT NULL,
    model_json TEXT NOT NULL,
    fit_json TEXT,
    includes_demo INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS rounds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pond_id INTEGER NOT NULL REFERENCES ponds(id),
    sampled_at TEXT NOT NULL,
    days_of_culture REAL,
    fish_count_n INTEGER,
    board_mode INTEGER NOT NULL DEFAULT 1,
    capture_condition TEXT,
    notes TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    snapshot_json TEXT,
    completed_at REAL,
    tech_health TEXT,
    tech_readiness TEXT,
    tech_by TEXT,
    created_by TEXT,
    source TEXT NOT NULL DEFAULT 'real',
    created_at REAL NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS fish (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    scale_weight_g REAL,
    ruler_length_cm REAL,
    cls TEXT,
    conf REAL,
    sides INTEGER NOT NULL DEFAULT 0,
    length_cm REAL,
    area_cm2 REAL,
    est_weight_g REAL,
    k REAL,
    status TEXT,
    reasons_json TEXT,
    tech_signs TEXT,
    tech_note TEXT,
    reviewed_by TEXT,
    reviewed_at REAL,
    source TEXT NOT NULL DEFAULT 'real',
    created_at REAL NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS photos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fish_id INTEGER NOT NULL REFERENCES fish(id) ON DELETE CASCADE,
    side TEXT NOT NULL,
    path TEXT NOT NULL,
    annotated_path TEXT,
    ok INTEGER NOT NULL,
    current INTEGER NOT NULL DEFAULT 1,
    result_json TEXT,
    created_at REAL NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_fish_round ON fish(round_id)',
  'CREATE INDEX IF NOT EXISTS idx_photos_fish ON photos(fish_id)',
  `CREATE TABLE IF NOT EXISTS content (
    key TEXT PRIMARY KEY,
    title TEXT,
    body_md TEXT,
    updated_at REAL
  )`,
]);

export const SCHEMA_SQL = `${SCHEMA_STATEMENTS.join(';\n')};\n`;

export const ALLOWED_TABLES = new Set([
  'users',
  'ponds',
  'settings',
  'threshold_history',
  'weight_models',
  'rounds',
  'fish',
  'photos',
  'content',
]);

const USERS_ROLE_CHECK_RE = /CHECK\s*\(\s*role\s+IN/i;

/**
 * Rebuild a legacy `users` table that still has `CHECK (role IN ...)` inside
 * one transaction, setting all existing rows' `role` to `'operator'`. Idempotent.
 */
export async function migrateSchema(db) {
  const row = await db.one(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'",
  );
  if (!row || !USERS_ROLE_CHECK_RE.test(row.sql || '')) {
    return false;
  }
  await db.transaction([
    {
      sql: `CREATE TABLE users_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        full_name TEXT,
        role TEXT NOT NULL DEFAULT 'operator',
        pw_hash TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        created_at REAL NOT NULL
      )`,
      params: [],
    },
    {
      sql: "INSERT INTO users_new (id, username, full_name, role, pw_hash, active, created_at) "
        + "SELECT id, username, full_name, 'operator', pw_hash, active, created_at FROM users",
      params: [],
    },
    {
      sql: 'DROP TABLE users',
      params: [],
    },
    {
      sql: 'ALTER TABLE users_new RENAME TO users',
      params: [],
    },
  ]);
  return true;
}
