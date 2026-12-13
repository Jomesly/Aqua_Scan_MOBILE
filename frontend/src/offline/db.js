/**
 * Async SQLite wrapper with strict table/column identifier allowlists and
 * parameterized queries (`?`), backed by a pluggable storage adapter:
 *   - `createCapacitorSqliteAdapter()` on native Android (`@capacitor-community/sqlite`)
 *   - `createNodeSqliteAdapter()` in Node unit tests (`nodeSqliteAdapter.js`)
 */

import { CapacitorSQLite, SQLiteConnection } from '@capacitor-community/sqlite';
import { ALLOWED_TABLES, migrateLegacy, migrateSchema, SCHEMA_STATEMENTS } from './schema.js';

const COLUMN_RE = /^[a-z_][a-z0-9_]*$/;
const NO_CREATED_AT_TABLES = new Set(['settings', 'content', 'threshold_history']);

function assertValidTable(table) {
  if (!ALLOWED_TABLES.has(table)) {
    throw new Error(`Invalid SQLite table: ${table}`);
  }
}

function assertValidColumns(columns) {
  if (columns.length === 0) {
    throw new Error('At least one column is required.');
  }
  for (const col of columns) {
    if (!COLUMN_RE.test(col)) {
      throw new Error(`Invalid SQLite column name: ${col}`);
    }
  }
}

export class OfflineDatabase {
  constructor(adapter, { now = () => Date.now() / 1000 } = {}) {
    this.adapter = adapter;
    this.now = now;
  }

  async initSchema() {
    for (const stmt of SCHEMA_STATEMENTS) {
      await this.adapter.exec(stmt);
    }
    await migrateSchema(this);
    await migrateLegacy(this);
  }

  async transaction(statements) {
    if (!Array.isArray(statements) || statements.length === 0) return;
    await this.adapter.transaction(statements);
  }

  async all(sql, params = []) {
    return this.adapter.all(sql, params);
  }

  async one(sql, params = []) {
    return this.adapter.one(sql, params);
  }

  async run(sql, params = []) {
    return this.adapter.run(sql, params);
  }

  async insert(table, values) {
    assertValidTable(table);
    const payload = NO_CREATED_AT_TABLES.has(table)
      ? { ...values }
      : { created_at: this.now(), ...values };
    const cols = Object.keys(payload);
    assertValidColumns(cols);
    const marks = cols.map(() => '?').join(', ');
    const vals = cols.map((k) => (payload[k] === undefined ? null : payload[k]));
    return this.run(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${marks})`, vals);
  }

  async update(table, rowId, values) {
    assertValidTable(table);
    const cols = Object.keys(values || {});
    if (cols.length === 0) return;
    assertValidColumns(cols);
    const sets = cols.map((k) => `${k} = ?`).join(', ');
    const vals = cols.map((k) => (values[k] === undefined ? null : values[k]));
    vals.push(rowId);
    await this.run(`UPDATE ${table} SET ${sets} WHERE id = ?`, vals);
  }

  async getSetting(key, defaultValue = null) {
    const row = await this.one('SELECT value_json FROM settings WHERE key = ?', [key]);
    if (!row) return defaultValue;
    try {
      return JSON.parse(row.value_json);
    } catch {
      return defaultValue;
    }
  }

  async setSetting(key, value) {
    await this.run(
      'INSERT INTO settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json',
      [key, JSON.stringify(value)],
    );
  }

  async close() {
    await this.adapter.close();
  }
}

/**
 * Native Android SQLite adapter backed by `@capacitor-community/sqlite`.
 */
export async function createCapacitorSqliteAdapter({ dbName = 'aquascan_offline', version = 1 } = {}) {
  const sqlite = new SQLiteConnection(CapacitorSQLite);
  const consistency = await sqlite.checkConnectionsConsistency();
  const isConn = (await sqlite.isConnection(dbName, false)).result;
  const conn = consistency.result && isConn
    ? await sqlite.retrieveConnection(dbName, false)
    : await sqlite.createConnection(dbName, false, 'no-encryption', version, false);

  await conn.open();
  await conn.execute('PRAGMA foreign_keys = ON;');

  return {
    async exec(sql) {
      await conn.execute(sql);
    },
    async all(sql, params = []) {
      const res = await conn.query(sql, params);
      return Array.isArray(res.values) ? res.values : [];
    },
    async one(sql, params = []) {
      const res = await conn.query(sql, params);
      return Array.isArray(res.values) && res.values.length > 0 ? res.values[0] : null;
    },
    async run(sql, params = []) {
      const res = await conn.run(sql, params);
      return res.changes?.lastId ?? null;
    },
    async transaction(statements) {
      if (!Array.isArray(statements) || statements.length === 0) return;
      const set = statements.map((item) => ({
        statement: item.sql,
        values: Array.isArray(item.params) ? item.params : [],
      }));
      await conn.executeSet(set, true);
    },
    async close() {
      await sqlite.closeConnection(dbName, false);
    },
  };
}
