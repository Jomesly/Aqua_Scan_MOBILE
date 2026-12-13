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
    async close() {
      conn.close();
    },
  };
}
