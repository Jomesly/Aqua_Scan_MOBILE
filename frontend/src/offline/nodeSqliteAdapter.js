/**
 * Real SQLite adapter backed by Node 24's built-in `node:sqlite` (`DatabaseSync`),
 * kept separate from `db.js` so Vite never bundles Node built-ins into the APK.
 */

import { DatabaseSync } from 'node:sqlite';

export function createNodeSqliteAdapter(filename = ':memory:') {
  const conn = new DatabaseSync(filename);
  conn.exec('PRAGMA foreign_keys = ON');

  return {
    async exec(sql) {
      conn.exec(sql);
    },
    async all(sql, params = []) {
      return conn.prepare(sql).all(...params).map((row) => ({ ...row }));
    },
    async one(sql, params = []) {
      const row = conn.prepare(sql).get(...params);
      return row ? { ...row } : null;
    },
    async run(sql, params = []) {
      const info = conn.prepare(sql).run(...params);
      return typeof info.lastInsertRowid === 'bigint'
        ? Number(info.lastInsertRowid)
        : (info.lastInsertRowid ?? null);
    },
    async transaction(statements) {
      if (!Array.isArray(statements) || statements.length === 0) return;
      conn.exec('BEGIN');
      try {
        for (const item of statements) {
          const params = Array.isArray(item.params) ? item.params : [];
          conn.prepare(item.sql).run(...params);
        }
        conn.exec('COMMIT');
      } catch (err) {
        try {
          conn.exec('ROLLBACK');
        } catch {
          // Ignore rollback error if transaction was already closed.
        }
        throw err;
      }
    },
    async close() {
      conn.close();
    },
  };
}
