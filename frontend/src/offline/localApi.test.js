import assert from 'node:assert/strict';
import { pbkdf2Sync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { hashPassword, verifyPassword } from './crypto.js';
import { OfflineDatabase } from './db.js';
import { createLocalApi, csvEscape, OFFLINE_SESSION_SETTING_KEY, OFFLINE_SESSION_STORAGE_KEY } from './localApi.js';
import { createNodeSqliteAdapter } from './nodeSqliteAdapter.js';
import { createMemoryPhotoStore } from './photoStore.js';
import { migrateLegacy, SCHEMA_STATEMENTS } from './schema.js';
import { seedOfflineDb } from './seed.js';

const seedOptions = { iterations: 10_000 };
const operator = { username: 'operator', password: 'operator123' };
const legacyUsers = ['caretaker', 'technician', 'admin'];
const now = () => 1_735_689_600;
const modelInfo = { name: 'test-screener', available: true };
const refer = 'Needs action';

async function seededDb(t) {
  const db = new OfflineDatabase(createNodeSqliteAdapter(':memory:'), { now });
  t.after(() => db.close());
  await db.initSchema();
  await seedOfflineDb(db, seedOptions);
  return db;
}

function testApi(db, { photoStore = createMemoryPhotoStore(), processPhoto, processBatchPhoto, processAutoPhoto, clock = now, sessionTtlSeconds } = {}) {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
  const api = createLocalApi({
    db, photoStore, storage, now: clock, sessionTtlSeconds,
    vision: { getModelInfo: () => modelInfo, processPhoto, processBatchPhoto, processAutoPhoto },
  });
  return { ...api, storage };
}

function login(request) {
  return request('POST', '/api/auth/login', operator);
}

test('offline seed preserves stored users and edits and uses salted PBKDF2-SHA256 hashes', async (t) => {
  const db = await seededDb(t);
  const usersSql = 'SELECT id, username, role, pw_hash FROM users ORDER BY username';
  const users = await db.all(usersSql);
  assert.equal(users.length, 1);
  const [user] = users;
  const { username, password } = operator;
  assert.equal(user.username, username);
  assert.equal(user.role, 'operator');
  assert.notEqual(user.pw_hash, password);
  assert.match(user.pw_hash, /^pbkdf2_sha256\$10000\$[a-f0-9]{32}\$[a-f0-9]{64}$/);
  const [, , salt, digest] = user.pw_hash.split('$');
  assert.equal(digest, pbkdf2Sync(password, salt, seedOptions.iterations, 32, 'sha256').toString('hex'));
  assert.equal(await verifyPassword(password, user.pw_hash), true);
  assert.equal(await verifyPassword(`${password}-wrong`, user.pw_hash), false);
  assert.equal(await verifyPassword(password, password), false);
  const freshDb = await seededDb(t);
  const freshUser = await freshDb.one('SELECT pw_hash FROM users WHERE username = ?', [username]);
  assert.notEqual(freshUser.pw_hash.split('$')[2], salt);

  const thresholds = await db.getSetting('thresholds');
  assert.equal(thresholds.target_weight_g, 300);
  const edited = { ...thresholds, target_weight_g: 325 };
  await db.setSetting('thresholds', edited);
  const contentSql = 'SELECT * FROM content ORDER BY key';
  assert.deepEqual((await db.all(contentSql)).map(({ key }) => key), ['about', 'faqs']);
  await db.run('UPDATE content SET title = ? WHERE key = ?', ['Edited FAQ', 'faqs']);
  const content = await db.all(contentSql);

  await seedOfflineDb(db, seedOptions);
  assert.deepEqual(await db.all(usersSql), users);
  assert.deepEqual(await db.getSetting('thresholds'), edited);
  assert.deepEqual(await db.all(contentSql), content);
});

// Help copies seeded by 55a0a16 (sampling board era), shared with the backend tests.
const legacySeed = (name) => readFileSync(new URL(`../../../backend/tests/legacy_seed/${name}`, import.meta.url), 'utf8')
  .replaceAll('\r\n', '\n');

for (const origin of ['server', 'offline']) {
  test(`offline seed replaces unedited ${origin} legacy help and preserves edited pages`, async (t) => {
    const db = await seededDb(t);
    const contentSql = 'SELECT key, title, body_md FROM content ORDER BY key';
    const originals = await db.all(contentSql);
    for (const key of ['faqs', 'about']) {
      await db.run('UPDATE content SET title = ?, body_md = ? WHERE key = ?', ['Legacy help', legacySeed(`${origin}_${key}.md`), key]);
    }
    await db.initSchema(); // the label migration runs before seeding, as on app start
    await seedOfflineDb(db, seedOptions);
    assert.deepEqual(await db.all(contentSql), originals);

    const editedLegacy = `${legacySeed(`${origin}_faqs.md`)}\n\nOur pond 3 notes.`;
    await db.run('UPDATE content SET title = ?, body_md = ? WHERE key = ?', ['Our FAQ', editedLegacy, 'faqs']);
    await db.initSchema();
    await seedOfflineDb(db, seedOptions);
    assert.deepEqual(await db.one("SELECT title, body_md FROM content WHERE key = 'faqs'"), {
      title: 'Our FAQ', body_md: editedLegacy.replaceAll('Refer to technician', 'Needs action'),
    });
  });
}

test('offline seed keeps an edited FAQ and swaps only the legacy label', async (t) => {
  const db = await seededDb(t);

  await db.run('UPDATE content SET title = ?, body_md = ? WHERE key = ?', [
    'My edited FAQ', 'Refer to technician after checking the log.', 'faqs',
  ]);
  await db.initSchema();
  await seedOfflineDb(db, seedOptions);
  assert.deepEqual(await db.one("SELECT title, body_md FROM content WHERE key = 'faqs'"), {
    title: 'My edited FAQ', body_md: 'Needs action after checking the log.',
  });
});

test('offline initSchema migrates old health labels and preserves completed measurements across repeated migrations', async (t) => {
  const db = await seededDb(t);
  const { request } = testApi(db);
  await login(request);
  const pond = await request('POST', '/api/ponds', { name: 'Legacy pond' });
  const round = await request('POST', '/api/rounds', { pond_id: pond.id });
  const fish = await request('POST', `/api/rounds/${round.id}/fish`, {});
  const legacy = 'Refer to technician';
  await db.update('rounds', round.id, {
    board_mode: 1, status: 'completed', tech_health: legacy,
    snapshot_json: JSON.stringify({
      health: { status: legacy }, summary: { status_counts: { [legacy]: 1 }, avg_weight_g: 158.5 },
    }),
  });
  await db.update('fish', fish.id, {
    status: legacy, length_cm: 21.5, area_cm2: 82, est_weight_g: 158.5, k: 1.595,
    reasons_json: JSON.stringify([`${legacy} for a closer check.`, 'Set the fish apart until the technician checks it.']),
  });
  await db.setSetting('thresholds', { board_width_cm: 38, board_height_cm: 26, target_weight_g: 345 });
  await db.run("UPDATE content SET body_md = ? WHERE key = 'about'", [`${legacy} or review the log.`]);

  await db.initSchema();
  const reopened = await request('GET', `/api/rounds/${round.id}`);
  assert.equal(reopened.status, 'completed');
  assert.equal(reopened.board_mode, true);
  assert.equal(reopened.tech_health, 'Needs action');
  assert.deepEqual(reopened.assessment, {
    health: { status: 'Needs action' }, summary: { status_counts: { 'Needs action': 1 }, avg_weight_g: 158.5 },
  });
  const [stored] = reopened.fish;
  assert.equal(stored.status, 'Needs action');
  assert.deepEqual(stored.reasons, ['Needs action for a closer check.', 'Set the fish apart and check it closely.']);
  assert.deepEqual([stored.length_cm, stored.area_cm2, stored.est_weight_g, stored.k], [21.5, 82, 158.5, 1.595]);
  assert.equal((await db.one("SELECT body_md FROM content WHERE key = 'about'")).body_md, 'Needs action or review the log.');
  const { values } = await request('GET', '/api/thresholds');
  assert.equal(values.target_weight_g, 345);
  assert.equal(Object.keys(values).some((key) => key.startsWith('board_')), false);

  const queries = ['SELECT * FROM rounds', 'SELECT * FROM fish', 'SELECT * FROM content', 'SELECT * FROM settings'];
  const snapshot = await Promise.all(queries.map((sql) => db.all(sql)));
  for (let i = 0; i < 2; i += 1) {
    await migrateLegacy(db);
    assert.deepEqual(await Promise.all(queries.map((sql) => db.all(sql))), snapshot);
  }
});

test('offline operator login, me, and profile return a user without a role', async (t) => {
  const { request, storage } = testApi(await seededDb(t));
  const system = await request('GET', '/api/system');
  assert.equal(system.demo, true);
  assert.equal(Object.hasOwn(system, 'segmentation'), false);
  assert.deepEqual(system.demo_accounts, [operator]);
  await assert.rejects(request('GET', '/api/dashboard'), { status: 401 });
  await assert.rejects(request('POST', '/api/auth/login', { ...operator, password: 'wrong' }), { status: 401 });
  await assert.rejects(request('GET', '/api/auth/me'), { status: 401 });

  const user = await login(request);
  assert.equal(user.username, 'operator');
  assert.equal(user.full_name, 'Operator');
  assert.equal(Object.hasOwn(user, 'role'), false);
  assert.equal(Object.hasOwn(user, 'pw_hash'), false);
  assert.deepEqual(await request('GET', '/api/auth/me'), user);
  assert.deepEqual(await request('PATCH', '/api/profile', { full_name: 'Pond Operator' }), {
    ...user, full_name: 'Pond Operator',
  });
  assert.match(storage.getItem(OFFLINE_SESSION_STORAGE_KEY), /^[a-f0-9]{64}$/);
  assert.equal(Object.hasOwn(await request('GET', '/api/dashboard'), 'review_count'), false);
});

for (const [method, path, body] of [
  ['PUT', '/api/thresholds', { values: { target_weight_g: 350 } }],
  ['PUT', '/api/content/faqs', { title: 'FAQ', body_md: 'Updated FAQ' }],
  ['POST', '/api/ponds', { name: 'Protected pond' }],
  ['POST', '/api/weight-model/reset'],
]) {
  test(`offline rejects unauthenticated ${method} ${path} with 401`, async (t) => {
    const { request } = testApi(await seededDb(t));
    await assert.rejects(request(method, path, body), { status: 401 });
  });
}

test('offline anonymous logout is idempotent', async (t) => {
  const { request } = testApi(await seededDb(t));
  assert.deepEqual(await request('POST', '/api/auth/logout'), { ok: true });
  assert.deepEqual(await request('POST', '/api/auth/logout'), { ok: true });
});

test('offline operator can create and list a pond', async (t) => {
  const { request } = testApi(await seededDb(t));
  await login(request);
  const pond = await request('POST', '/api/ponds', { name: 'Authorized pond' });
  assert.equal(pond.name, 'Authorized pond');
  assert.deepEqual(await request('GET', '/api/ponds'), [pond]);
});

test('offline operator can use formerly role-gated maintenance and editing routes', async (t) => {
  const { request, fetchBlob } = testApi(await seededDb(t));
  await login(request);
  const pond = await request('POST', '/api/ponds', { name: 'Operator pond' });
  assert.equal((await request('PATCH', `/api/ponds/${pond.id}`, { name: 'Renamed' })).name, 'Renamed');
  const round = await request('POST', '/api/rounds', { pond_id: pond.id });
  assert.equal((await request('PATCH', `/api/rounds/${round.id}`, { notes: 'Checked' })).notes, 'Checked');
  const fish = await request('POST', `/api/rounds/${round.id}/fish`, {});
  assert.equal((await request('PATCH', `/api/fish/${fish.id}`, { scale_weight_g: 120 })).scale_weight_g, 120);
  assert.ok(await fetchBlob('/api/export/rounds.csv') instanceof Blob);
  assert.equal(await request('DELETE', `/api/fish/${fish.id}`), null);
  assert.equal(await request('DELETE', `/api/rounds/${round.id}`), null);
  const edited = await request('PUT', '/api/thresholds', { values: { target_weight_g: 350 } });
  assert.equal(edited.values.target_weight_g, 350);
  await assert.rejects(request('POST', '/api/weight-model/fit', {}), { status: 400 });
  assert.equal((await request('POST', '/api/weight-model/reset')).active.provisional, true);
  const content = await request('PUT', '/api/content/faqs', { title: 'FAQ', body_md: 'Updated FAQ' });
  assert.equal(content.body_md, 'Updated FAQ');
});

test('offline user management and review queue routes are gone', async (t) => {
  const { request } = testApi(await seededDb(t));
  await login(request);
  for (const [method, path, body] of [
    ['GET', '/api/users'],
    ['POST', '/api/users', { username: 'second', password: 'test-password' }],
    ['PATCH', '/api/users/1', { active: false }],
    ['GET', '/api/review/queue'],
  ]) {
    await assert.rejects(request(method, path, body), { status: 404 }, `${method} ${path}`);
  }
});

test('offline initSchema rebuilds the legacy users table once and preserves old rounds and photos', async (t) => {
  const adapter = createNodeSqliteAdapter(':memory:');
  const db = new OfflineDatabase(adapter, { now });
  t.after(() => db.close());
  await adapter.exec(`CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    full_name TEXT,
    role TEXT NOT NULL CHECK (role IN ('caretaker', 'technician', 'admin')),
    pw_hash TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at REAL NOT NULL
  )`);
  for (const stmt of SCHEMA_STATEMENTS) await adapter.exec(stmt);
  for (const [index, username] of legacyUsers.entries()) {
    await db.insert('users', {
      id: (index + 1) * 3, username, full_name: `Legacy ${username}`, role: username,
      pw_hash: `legacy-hash-${index}`, active: index === 0 ? 1 : 0,
    });
  }
  const previous = await db.all('SELECT * FROM users ORDER BY id');
  const pondId = await db.insert('ponds', { name: 'Legacy pond' });
  const roundId = await db.insert('rounds', { pond_id: pondId, sampled_at: '2025-01-01', created_by: 'caretaker' });
  const fishId = await db.insert('fish', { round_id: roundId, code: 'Legacy fish' });
  const photoPath = 'uploads/legacy.jpg';
  const photoId = await db.insert('photos', { fish_id: fishId, side: 'A', path: photoPath, ok: 1 });

  const schemaSql = 'SELECT sql FROM sqlite_master WHERE name = ?';
  await db.initSchema();
  const schema = await db.one(schemaSql, ['users']);
  assert.doesNotMatch(schema.sql, /\bCHECK\b/i);
  await db.initSchema();
  assert.deepEqual(await db.one(schemaSql, ['users']), schema);
  assert.deepEqual(await db.all('SELECT * FROM users ORDER BY id'), previous.map((row) => ({ ...row, role: 'operator' })));

  await seedOfflineDb(db, seedOptions);
  const photoStore = createMemoryPhotoStore();
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  await photoStore.savePhoto(photoPath, bytes);
  const { request, fetchBlob } = testApi(db, { photoStore });
  assert.equal((await login(request)).username, 'operator');
  const oldRound = await request('GET', `/api/rounds/${roundId}`);
  assert.equal(oldRound.created_by, 'caretaker');
  assert.equal(oldRound.fish[0].code, 'Legacy fish');
  assert.equal(oldRound.fish[0].photos[0].id, photoId);
  const raw = await fetchBlob(`/api/photos/${photoId}/raw`);
  assert.deepEqual(new Uint8Array(await raw.arrayBuffer()), bytes);
});

test('offline seed deactivates legacy users and revokes their saved session', async (t) => {
  const db = await seededDb(t);
  const password = 'legacy-password';
  const pwHash = await hashPassword(password, seedOptions.iterations);
  for (const username of legacyUsers) {
    await db.insert('users', { username, pw_hash: pwHash });
  }
  const { request } = testApi(db);
  assert.equal((await request('POST', '/api/auth/login', { username: 'caretaker', password })).username, 'caretaker');
  assert.equal((await request('GET', '/api/auth/me')).username, 'caretaker');
  await seedOfflineDb(db, seedOptions);
  assert.equal(await db.getSetting(OFFLINE_SESSION_SETTING_KEY, null), null);
  await assert.rejects(request('GET', '/api/auth/me'), { status: 401 });
  for (const username of legacyUsers) {
    await assert.rejects(request('POST', '/api/auth/login', { username, password }), { status: 401 });
  }
  assert.deepEqual(await db.all('SELECT username, active FROM users ORDER BY id'), [
    { username: 'operator', active: 1 },
    ...legacyUsers.map((username) => ({ username, active: 0 })),
  ]);
  assert.equal((await login(request)).username, 'operator');
});

test('offline session expiry clears both storage and the database record', async (t) => {
  const db = await seededDb(t);
  const sessionTtlSeconds = 60;
  let seconds = now();
  const { request, storage } = testApi(db, { clock: () => seconds, sessionTtlSeconds });
  const user = await login(request);

  seconds += sessionTtlSeconds - 1;
  assert.deepEqual(await request('GET', '/api/auth/me'), user);
  seconds += 2;
  await assert.rejects(request('GET', '/api/auth/me'), { status: 401 });
  assert.equal(storage.getItem(OFFLINE_SESSION_STORAGE_KEY), null);
  assert.equal(await db.getSetting(OFFLINE_SESSION_SETTING_KEY, null), null);
});

test('offline logout revokes a copied session token in the database', async (t) => {
  const db = await seededDb(t);
  const { request, storage } = testApi(db);
  await login(request);
  const firstToken = storage.getItem(OFFLINE_SESSION_STORAGE_KEY);
  const user = await login(request);
  const copiedToken = storage.getItem(OFFLINE_SESSION_STORAGE_KEY);
  assert.match(copiedToken, /^[a-f0-9]{64}$/);
  assert.notEqual(copiedToken, firstToken);
  assert.deepEqual(await request('GET', '/api/auth/me'), user);

  assert.deepEqual(await request('POST', '/api/auth/logout'), { ok: true });
  assert.equal(await db.getSetting(OFFLINE_SESSION_SETTING_KEY, null), null);
  assert.equal(storage.getItem(OFFLINE_SESSION_STORAGE_KEY), null);
  storage.setItem(OFFLINE_SESSION_STORAGE_KEY, copiedToken);
  await assert.rejects(request('GET', '/api/auth/me'), { status: 401 });
  assert.equal(storage.getItem(OFFLINE_SESSION_STORAGE_KEY), null);
});

test('offline password change revokes a copied token and accepts the new password', async (t) => {
  const db = await seededDb(t);
  const { request, storage } = testApi(db);
  const user = await login(request);
  assert.deepEqual(await request('GET', '/api/auth/me'), user);
  const oldToken = storage.getItem(OFFLINE_SESSION_STORAGE_KEY);
  const newPassword = 'new-operator-password';
  assert.deepEqual(await request('POST', '/api/profile/password', {
    current_password: operator.password, new_password: newPassword,
  }), { ok: true });
  assert.equal(storage.getItem(OFFLINE_SESSION_STORAGE_KEY), null);
  assert.equal(await db.getSetting(OFFLINE_SESSION_SETTING_KEY, null), null);
  storage.setItem(OFFLINE_SESSION_STORAGE_KEY, oldToken);
  await assert.rejects(request('GET', '/api/auth/me'), { status: 401 });
  await assert.rejects(login(request), { status: 401 });
  assert.deepEqual(await request('POST', '/api/auth/login', { ...operator, password: newPassword }), user);
});

test('fish CSV escapes formula-like text and preserves numeric cells', async (t) => {
  const formulaCells = [
    ['=1+1', "'=1+1"],
    ['+1+1', "'+1+1"],
    ['-1+1', "'-1+1"],
    ['@SUM(1)', "'@SUM(1)"],
    ['\t=1+1', "'\t=1+1"],
    ['\r=1+1', `"'\r=1+1"`],
  ];
  for (const [value, escaped] of formulaCells) assert.equal(csvEscape(value), escaped);
  assert.equal(csvEscape(25), '25');
  assert.equal(csvEscape(-12.5), '-12.5');

  const db = await seededDb(t);
  const { request, fetchBlob } = testApi(db);
  await login(request);
  const pond = await request('POST', '/api/ponds', { name: '=1+1' });
  const round = await request('POST', '/api/rounds', { pond_id: pond.id, sampled_at: '2025-01-01' });
  for (const [note] of formulaCells) {
    const fish = await request('POST', `/api/rounds/${round.id}/fish`, { scale_weight_g: 25 });
    await request('POST', `/api/fish/${fish.id}/review`, { signs: 'none', note });
    // Populate a stored negative estimate to exercise the exporter with numeric data.
    await db.update('fish', fish.id, { est_weight_g: -12.5 });
  }

  const otherRound = await request('POST', '/api/rounds', { pond_id: pond.id, sampled_at: '2025-01-02' });
  await request('POST', `/api/rounds/${otherRound.id}/fish`, { code: 'Different round' });
  const unfiltered = await fetchBlob('/api/export/fish.csv');
  assert.match(await unfiltered.text(), /Different round/);
  const csv = await fetchBlob(`/api/export/fish.csv?round_id=${round.id}`);
  await assert.rejects(fetchBlob('/api/export/fish.csv?round_id=invalid'), { status: 400 });
  const [header, ...rows] = (await csv.text()).split('\r\n');
  assert.equal(rows.pop(), '');
  const columns = header.split(',');
  const exportedCells = rows.map((row) => {
    const cells = row.split(',');
    return ['pond', 'tech_note', 'scale_weight_g', 'est_weight_g'].map((column) => cells[columns.indexOf(column)]);
  });
  assert.deepEqual(exportedCells, formulaCells.map(([, escaped]) => ["'=1+1", escaped, '25', '-12.5']));
});

const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

function batchForm() {
  const form = new FormData();
  form.append('file', new Blob([jpegBytes], { type: 'image/jpeg' }), 'batch.jpg');
  return form;
}

async function batchTestRound(t, options, captureMode = 'batch') {
  const db = await seededDb(t);
  const api = testApi(db, options);
  await login(api.request);
  const pond = await api.request('POST', '/api/ponds', { name: 'Batch QA pond' });
  const round = await api.request('POST', '/api/rounds', { pond_id: pond.id, capture_mode: captureMode });
  return { ...api, db, round, batchPath: `/api/rounds/${round.id}/batch-photo` };
}

function assertCountOnly(assessment, count) {
  assert.equal(assessment.health.status, 'Count only');
  const { n_fish, n_screened, tilapia_count, status_counts } = assessment.summary;
  assert.deepEqual([n_fish, n_screened, tilapia_count], [count, 0, count]);
  assert.deepEqual(status_counts, { Counted: count });
}

async function assertBatchCsv(fetchBlob, roundId, expectedRows) {
  const csv = await fetchBlob(`/api/export/fish.csv?round_id=${roundId}`);
  const [header, ...rows] = (await csv.text()).trimEnd().split('\r\n');
  const columns = header.split(',');
  assert.deepEqual(rows.map((row) => {
    const cells = row.split(',');
    return ['capture_mode', 'cls', 'conf', 'status'].map((column) => cells[columns.indexOf(column)]);
  }), expectedRows);
}

test('offline round capture mode defaults to auto, keeps legacy modes and rejects unsupported modes', async (t) => {
  const db = await seededDb(t);
  const { request } = testApi(db);
  await login(request);
  const pond = await request('POST', '/api/ponds', { name: 'Capture modes pond' });
  const data = { pond_id: pond.id };
  assert.equal((await request('POST', '/api/rounds', data)).capture_mode, 'auto');
  assert.equal((await request('POST', '/api/rounds', { ...data, capture_mode: 'auto' })).capture_mode, 'auto');
  assert.equal((await request('POST', '/api/rounds', { ...data, capture_mode: 'single' })).capture_mode, 'single');
  assert.equal((await request('POST', '/api/rounds', { ...data, capture_mode: 'batch' })).capture_mode, 'batch');
  await assert.rejects(request('POST', '/api/rounds', { ...data, capture_mode: 'video' }),
    { status: 400, message: /Capture mode/ });
});

test('offline initSchema gives pre-batch rounds the single capture mode on repeated opens', async (t) => {
  const db = await seededDb(t);
  const { request } = testApi(db);
  await login(request);
  const pond = await request('POST', '/api/ponds', { name: 'Pre-batch pond' });
  await db.run('ALTER TABLE rounds DROP COLUMN capture_mode');
  const id = await db.insert('rounds', { pond_id: pond.id, sampled_at: '2025-01-01' });

  await db.initSchema();
  await db.initSchema();
  const round = await request('GET', `/api/rounds/${id}`);
  assert.equal(round.capture_mode, 'single');
  assert.deepEqual(round.batches, []);
});

test('offline upload saves shared batch media and appends B2, and deletion keeps the other batch intact', async (t) => {
  const photoStore = createMemoryPhotoStore();
  let clockSeconds = now();
  const processBatchPhoto = async (options) => {
    const { photoPath, annotatedPath } = options;
    assert.ok(await photoStore.readPhotoBlob(photoPath));
    assert.deepEqual(options, { photoPath, annotatedPath, segConf: 0.45 });
    await photoStore.savePhoto(annotatedPath, jpegBytes);
    return {
      ok: true, annotated: true, fish_count: 500, reasons: [], quality: null,
      fish: [
        { index: 2, box: [30, 0, 54, 24], seg_conf: 0.9, cls: 'Tilapia', conf: 0.9, status: 'Counted' },
        { index: 1, box: [0, 0, 24, 24], seg_conf: 0.95, cls: 'Tilapia', conf: 0.95, status: 'Counted' },
      ],
    };
  };
  const { request, fetchBlob, round, batchPath } = await batchTestRound(t, {
    photoStore, processBatchPhoto, clock: () => clockSeconds,
    processPhoto: () => assert.fail('Batch upload must not call lesion screening'),
  });
  const first = await request('POST', batchPath, batchForm());
  assert.equal(first.batch.n, 1);
  assert.deepEqual(first.round.fish.map(({ code }) => code), ['B1-01', 'B1-02']);
  assert.deepEqual(first.round.fish.map(({ photos }) => photos.map(({ side, batch }) => [
    side, batch.id, batch.index, batch.cls, batch.conf, batch.status, batch.fish_count,
  ])), [[['A', first.batch.id, 1, 'Tilapia', 0.95, 'Counted', 2]], [['A', first.batch.id, 2, 'Tilapia', 0.9, 'Counted', 2]]]);
  assert.deepEqual(first.round.fish.map(({ status, photos }) => [status, photos[0].top]), [['Counted', null], ['Counted', null]]);
  const [savedBatch] = first.round.batches;
  assert.deepEqual([savedBatch.id, savedBatch.fish_count], [first.batch.id, 2]);
  for (const summary of [first.batch, savedBatch]) {
    assert.ok(!('healthy_count' in summary) && !('flagged_count' in summary));
  }
  assertCountOnly(first.round.assessment, 2);
  for (const url of [first.batch.raw_url, first.batch.annotated_url]) {
    assert.deepEqual(new Uint8Array(await (await fetchBlob(url)).arrayBuffer()), jpegBytes);
  }
  assert.equal(photoStore.files.size, 2);

  clockSeconds += 1;
  const second = await request('POST', batchPath, batchForm());
  assert.notEqual(second.batch.id, first.batch.id);
  assert.deepEqual(second.round.fish.map(({ code }) => code), ['B1-01', 'B1-02', 'B2-01', 'B2-02']);
  assert.deepEqual(second.round.batches.map(({ n }) => n), [1, 2]);
  assert.equal(photoStore.files.size, 4);

  const afterDelete = await request('DELETE', `/api/rounds/${round.id}/batches/${first.batch.id}`);
  assert.deepEqual(afterDelete.fish.map(({ code }) => code), ['B2-01', 'B2-02']);
  assert.deepEqual(afterDelete.batches.map(({ id }) => id), [second.batch.id]);
  assert.equal(photoStore.files.size, 2);
  await assert.rejects(fetchBlob(first.batch.raw_url), { status: 404 });
  assert.ok(await fetchBlob(second.batch.annotated_url));
  const completed = await request('POST', `/api/rounds/${round.id}/complete`);
  assertCountOnly(completed.assessment, 2);
  await assertBatchCsv(fetchBlob, round.id, [['batch', 'Tilapia', '0.95', 'Counted'], ['batch', 'Tilapia', '0.9', 'Counted']]);
});

test('offline batch adjustment mirrors validation, atomic storage, summaries and reset', async (t) => {
  const processBatchPhoto = async () => ({
    ok: true, annotated: false, fish_count: 3, reasons: [], quality: null,
    fish: [
      { index: 1, box: [0, 0, 24, 24], seg_conf: 0.95 },
      { index: 2, box: [30, 0, 54, 24], seg_conf: 0.9 },
      { index: 3, box: [60, 0, 84, 24], seg_conf: 0.88 },
    ],
  });
  const { request, db, round, batchPath } = await batchTestRound(t, { processBatchPhoto });
  const uploaded = await request('POST', batchPath, batchForm());
  const path = `/api/rounds/${round.id}/batches/${uploaded.batch.id}`;
  const adjusted = await request('PATCH', path, { adjusted_count: 0 });
  assert.deepEqual(adjusted.batches[0], { ...adjusted.batches[0], fish_count: 3, adjusted_count: 0, effective_count: 0 });
  assert.deepEqual(
    [adjusted.assessment.summary.ai_tilapia_count, adjusted.assessment.summary.tilapia_count, adjusted.assessment.summary.n_fish],
    [3, 0, 0],
  );
  assert.equal(adjusted.assessment.health.status, 'Count only');
  const stored = await db.all('SELECT result_json FROM photos WHERE fish_id IN (SELECT id FROM fish WHERE round_id = ?)', [round.id]);
  assert.equal(stored.length, 3);
  assert.ok(stored.every(({ result_json }) => JSON.parse(result_json).batch.adjusted_count === 0));

  for (const [value, message] of [[-1, 'adjusted_count must be between 0 and 500.'], [501, 'adjusted_count must be between 0 and 500.'], [1.5, 'adjusted_count must be an integer or null.'], [true, 'adjusted_count must be an integer or null.'], ['2', 'adjusted_count must be an integer or null.']]) {
    await assert.rejects(request('PATCH', path, { adjusted_count: value }), { status: 400, message });
  }
  await assert.rejects(request('PATCH', path, {}), { status: 400, message: 'adjusted_count is required.' });
  const reset = await request('PATCH', path, { adjusted_count: null });
  assert.equal(reset.batches[0].adjusted_count, null);
  assert.equal(reset.batches[0].effective_count, 3);
  assert.ok((await db.all('SELECT result_json FROM photos WHERE fish_id IN (SELECT id FROM fish WHERE round_id = ?)', [round.id]))
    .every(({ result_json }) => !Object.hasOwn(JSON.parse(result_json).batch, 'adjusted_count')));
});

test('offline single-photo upload rejects counted batch fish', async (t) => {
  const processBatchPhoto = async () => ({
    ok: true, annotated: false, fish_count: 1, reasons: [], quality: null,
    fish: [{ index: 1, box: [0, 0, 24, 24], seg_conf: 0.95, cls: 'Tilapia', conf: 0.95, status: 'Counted' }],
  });
  const { request, db, round, batchPath } = await batchTestRound(t, { processBatchPhoto });
  const { round: before } = await request('POST', batchPath, batchForm());
  const [{ id: fishId }] = before.fish;

  await assert.rejects(request('POST', `/api/fish/${fishId}/photos/A`, batchForm()),
    { status: 400, message: /batch photos only/ });

  const after = await request('GET', `/api/rounds/${round.id}`);
  assert.equal(after.fish[0].status, 'Counted');
  assert.equal((await db.one('SELECT status FROM fish WHERE id = ?', [fishId])).status, 'Counted');
  assert.deepEqual(after.batches, before.batches);
});

test('offline legacy batch snapshots read as count-only and are excluded from agreement', async (t) => {
  const { request, fetchBlob, db, round } = await batchTestRound(t);
  const pondPath = `/api/ponds/${round.pond_id}`;
  const single = await request('POST', '/api/rounds', { pond_id: round.pond_id, sampled_at: '2025-01-01' });
  await request('POST', `/api/rounds/${single.id}/complete`);
  await request('POST', `/api/rounds/${single.id}/assessment`, { tech_health: refer });
  const singleLatest = (await request('GET', pondPath)).latest;
  const singleDashboardLatest = (await request('GET', '/api/dashboard')).ponds[0].latest;
  for (const brief of [singleLatest, singleDashboardLatest]) {
    assert.deepEqual([brief.id, brief.tech_health], [single.id, refer]);
  }

  const fishId = await db.insert('fish', {
    round_id: round.id, code: 'B1-01', cls: 'Red sores', conf: 0.92, status: refer, tech_signs: 'red_sores',
  });
  const qualityNote = 'Quality note: Photo is too dark.';
  await db.insert('photos', {
    fish_id: fishId, side: 'A', path: 'uploads/legacy.jpg', ok: 1,
    result_json: JSON.stringify({
      top: { cls: 'Red sores', conf: 0.92 },
      batch: { id: 'legacy-batch', n: 1, index: 1, fish_count: 1, seg_conf: 0.87, status: 'Flagged' },
      reasons: ['Screening model unavailable: fish counted but not screened.', '1 fish not screened.', qualityNote],
    }),
  });
  const snapshot = JSON.stringify({
    health: { status: refer, n: 1, refer_count: 1, screened_share: 1 },
    readiness: { status: 'Not Ready' },
    summary: { n_fish: 1, n_screened: 1, avg_weight_g: null, biomass_kg: null, status_counts: { [refer]: 1 } },
  });
  await db.update('rounds', round.id, {
    status: 'completed', sampled_at: '2025-01-02', completed_at: now(), snapshot_json: snapshot, tech_health: refer,
  });
  await db.initSchema();

  const view = await request('GET', `/api/rounds/${round.id}`);
  assertCountOnly(view.assessment, 1);
  assert.equal(view.fish[0].status, 'Counted');
  assert.deepEqual(view.batches[0].reasons, [qualityNote]);
  assert.ok(!('healthy_count' in view.batches[0]) && !('flagged_count' in view.batches[0]));
  const pond = await request('GET', pondPath);
  const { ponds } = await request('GET', '/api/dashboard');
  for (const brief of [pond.rounds[0], pond.latest, ponds[0].latest]) {
    assert.deepEqual([brief.id, brief.capture_mode, brief.health, brief.refer], [round.id, 'batch', 'Count only', 0]);
    assert.equal(brief.tech_health, null);
  }
  assertCountOnly(pond.latest.assessment, 1);
  assert.deepEqual([pond.rounds[1].id, pond.rounds[1].tech_health], [single.id, refer]);

  const roundsCsv = await fetchBlob('/api/export/rounds.csv');
  const [header, ...rows] = (await roundsCsv.text()).trimEnd().split('\r\n');
  const columns = header.split(',');
  assert.deepEqual(rows.map((row) => {
    const cells = row.split(',');
    return ['id', 'tech_health'].map((column) => cells[columns.indexOf(column)]);
  }), [[String(single.id), refer], [String(round.id), '']]);
  await assertBatchCsv(fetchBlob, round.id, [['batch', 'Tilapia', '0.87', 'Counted']]);

  const evaluation = await request('GET', '/api/evaluation?include_demo=false');
  assert.equal(evaluation.rounds_used, 2);
  assert.equal(evaluation.health.n, 0);
  assert.equal(evaluation.screening.n_reviewed, 0);
  assert.equal((await db.one('SELECT status FROM fish WHERE id = ?', [fishId])).status, refer);
  const stored = await db.one('SELECT snapshot_json, tech_health FROM rounds WHERE id = ?', [round.id]);
  assert.equal(stored.snapshot_json, snapshot);
  assert.equal(stored.tech_health, refer);
});

test('offline batch upload rolls back raw and annotated files when vision throws', async (t) => {
  const photoStore = createMemoryPhotoStore();
  const processBatchPhoto = async ({ photoPath, annotatedPath }) => {
    assert.ok(await photoStore.readPhotoBlob(photoPath));
    await photoStore.savePhoto(annotatedPath, jpegBytes);
    throw new Error('Batch processing failed after annotation');
  };
  const { request, db, round, batchPath } = await batchTestRound(t, { photoStore, processBatchPhoto });
  await assert.rejects(request('POST', batchPath, batchForm()),
    { status: 400, message: 'Batch processing failed after annotation' });
  assert.deepEqual(await db.all('SELECT id FROM fish WHERE round_id = ?', [round.id]), []);
  assert.deepEqual(await db.all('SELECT id FROM photos'), []);
  assert.equal(photoStore.files.size, 0);
});

test('offline batch uploads in the same millisecond keep independent IDs and media', async (t) => {
  const photoStore = createMemoryPhotoStore();
  const processBatchPhoto = async ({ annotatedPath }) => {
    await photoStore.savePhoto(annotatedPath, jpegBytes);
    return {
      ok: true, annotated: true, fish_count: 1, reasons: [], quality: null,
      fish: [{ index: 1, box: [0, 0, 24, 24], seg_conf: 0.95, cls: 'Tilapia', conf: 0.95, status: 'Counted' }],
    };
  };
  const { request, batchPath } = await batchTestRound(t, { photoStore, processBatchPhoto, clock: now });

  const first = await request('POST', batchPath, batchForm());
  const second = await request('POST', batchPath, batchForm());
  assert.notEqual(first.batch.id, second.batch.id);
  assert.deepEqual(second.round.batches.map(({ fish_count }) => fish_count), [1, 1]);
  assert.equal(photoStore.files.size, 4);
});

test('offline batch uploads reject single-fish and completed rounds before saving the photo', async (t) => {
  const photoStore = createMemoryPhotoStore();
  const processBatchPhoto = () => assert.fail('Rejected uploads must not reach vision');
  const { request, round, batchPath } = await batchTestRound(t, { photoStore, processBatchPhoto }, 'single');
  await assert.rejects(request('POST', batchPath, batchForm()), { status: 400, message: /single-fish photos/ });
  const batch = await request('POST', '/api/rounds', { pond_id: round.pond_id, capture_mode: 'batch' });
  const completed = await request('POST', `/api/rounds/${batch.id}/complete`);
  assertCountOnly(completed.assessment, 0);
  await assert.rejects(request('POST', `/api/rounds/${batch.id}/batch-photo`, batchForm()),
    { status: 400, message: /completed round/ });
  assert.equal(photoStore.files.size, 0);
});

test('offline photo upload deletes the raw file and commits no photo when vision throws', async (t) => {
  const db = await seededDb(t);
  const photoStore = createMemoryPhotoStore();
  const processPhoto = t.mock.fn(async ({ photoPath }) => {
    assert.equal(photoStore.files.has(photoPath), true);
    throw new Error('Vision failed');
  });
  const { request } = testApi(db, { photoStore, processPhoto });
  await login(request);
  const pond = await request('POST', '/api/ponds', { name: 'Photo cleanup pond' });
  const round = await request('POST', '/api/rounds', { pond_id: pond.id, sampled_at: '2025-01-01' });
  const fish = await request('POST', `/api/rounds/${round.id}/fish`, {});
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' }), 'fish.jpg');

  await assert.rejects(request('POST', `/api/fish/${fish.id}/photos/A`, form), { status: 400, message: 'Vision failed' });
  assert.equal(processPhoto.mock.callCount(), 1);
  assert.equal(photoStore.files.size, 0);
  assert.deepEqual(await db.all('SELECT id FROM photos'), []);
});

test('offline operator captures two sides, records verified labels, and exports only that round', async (t) => {
  const db = await seededDb(t);
  const photoStore = createMemoryPhotoStore();
  const rawBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const annotatedBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xfe, 0x00, 0x02, 0xff, 0xd9]);
  const detections = [
    { top: { cls: 'Healthy', conf: 0.95 }, reasons: ['Quality note: Photo is too dark.'] },
    { top: { cls: 'Skin erosion', conf: 0.78 }, reasons: [] },
  ];
  const processPhoto = t.mock.fn(async ({ annotatedPath }) => {
    await photoStore.savePhoto(annotatedPath, annotatedBytes);
    return { ok: true, annotated: true, board: null, outline: null, length_cm: null, area_cm2: null, ...detections.shift() };
  });
  const { request, fetchBlob } = testApi(db, { photoStore, processPhoto });

  await login(request);
  const pond = await request('POST', '/api/ponds', { name: 'Offline QA pond', stocked_count: 100 });
  const round = await request('POST', '/api/rounds', {
    pond_id: pond.id, sampled_at: '2025-01-01', days_of_culture: 120, board_mode: true,
  });
  assert.equal(round.status, 'draft');
  assert.equal(round.created_by, 'operator');
  assert.equal(round.board_mode, false);
  assert.equal((await db.one('SELECT board_mode FROM rounds WHERE id = ?', [round.id])).board_mode, 0);
  const edited = await request('PATCH', `/api/rounds/${round.id}`, { board_mode: true, notes: 'Checked' });
  assert.equal(edited.board_mode, false);
  await db.update('rounds', round.id, { board_mode: 1 });
  assert.equal((await request('PATCH', `/api/rounds/${round.id}`, { board_mode: false })).board_mode, true);
  const fish = await request('POST', `/api/rounds/${round.id}/fish`, {});
  assert.equal(fish.status, 'Not screened');

  const form = new FormData();
  form.append('file', new Blob([rawBytes], { type: 'image/jpeg' }), 'fish.jpg');
  const sideA = await request('POST', `/api/fish/${fish.id}/photos/A`, form);
  assert.equal(sideA.photo.ok, true);
  assert.deepEqual(sideA.photo.reasons, ['Quality note: Photo is too dark.']);
  assert.equal(sideA.fish.cls, 'Healthy');
  assert.equal(sideA.fish.status, 'Normal');
  const sideB = await request('POST', `/api/fish/${fish.id}/photos/B`, form);
  const merged = sideB.fish;
  assert.equal(merged.sides, 2);
  assert.equal(merged.cls, 'Skin erosion');
  assert.equal(merged.conf, 0.78);
  assert.equal(merged.length_cm, null);
  assert.equal(merged.area_cm2, null);
  assert.equal(merged.est_weight_g, null);
  assert.equal(merged.k, null);
  const weighed = await request('PATCH', `/api/fish/${fish.id}`, { scale_weight_g: 200 });
  assert.equal(weighed.k, null);
  const measured = await request('PATCH', `/api/fish/${fish.id}`, { ruler_length_cm: 24 });
  assert.equal(measured.k, 1.447);
  assert.equal(measured.status, 'Needs action');
  assert.equal(merged.status, refer);

  assert.equal(processPhoto.mock.callCount(), 2);
  for (const [index, { photo }] of [sideA, sideB].entries()) {
    const [options] = processPhoto.mock.calls[index].arguments;
    const { photoPath, annotatedPath } = options;
    const side = index === 0 ? 'A' : 'B';
    assert.equal(photo.side, side);
    assert.match(photoPath, new RegExp(`^uploads/round_${round.id}/fish_${fish.id}_${side}_\\d+\\.jpg$`));
    assert.equal(annotatedPath, photoPath.replace(/\.jpg$/, '_annotated.jpg'));
    assert.deepEqual(options, { photoPath, annotatedPath, detConf: 0.25 });
    for (const [kind, bytes] of [['raw', rawBytes], ['annotated', annotatedBytes]]) {
      const blob = await fetchBlob(`/api/photos/${photo.id}/${kind}`);
      assert.ok(blob instanceof Blob);
      assert.equal(blob.type, 'image/jpeg');
      assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), bytes);
    }
  }

  const completed = await request('POST', `/api/rounds/${round.id}/complete`);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.capture_mode, 'auto');
  assert.deepEqual(completed.batches, []);
  assert.equal(sideA.photo.batch, null);
  assert.equal(sideB.photo.batch, null);
  assert.equal(completed.assessment.health.status, refer);
  assert.equal(completed.assessment.summary.avg_weight_g, 200);
  assert.equal(completed.assessment.readiness.status, 'Not Ready');

  const review = await request('POST', `/api/fish/${fish.id}/review`, { signs: 'erosion', note: 'Erosion confirmed' });
  assert.equal(review.tech_signs, 'erosion');
  assert.equal(review.reviewed_by, 'operator');
  const assessed = await request('POST', `/api/rounds/${round.id}/assessment`, {
    tech_health: refer, tech_readiness: 'Not Ready',
  });
  assert.equal(assessed.tech_by, 'operator');
  assert.equal(assessed.tech_health, refer);
  assert.equal(assessed.tech_readiness, 'Not Ready');

  const dashboard = await request('GET', '/api/dashboard');
  assert.equal(dashboard.screener.name, modelInfo.name);
  assert.equal(dashboard.ponds.length, 1);
  const [summary] = dashboard.ponds;
  assert.equal(summary.pond.id, pond.id);
  assert.equal(summary.latest.id, round.id);
  assert.equal(summary.latest.health, refer);
  assert.equal(summary.latest.avg_weight_g, 200);
  assert.deepEqual(summary.drafts, []);
  const overview = await request('GET', `/api/ponds/${pond.id}`);
  assert.equal(overview.latest.assessment.health.status, refer);

  const evaluation = await request('GET', '/api/evaluation?include_demo=false');
  assert.equal(evaluation.rounds_used, 1);
  assert.equal(evaluation.health.n, 1);
  assert.equal(evaluation.health.refer_recall, 1);
  assert.equal(evaluation.readiness.accuracy, 1);
  assert.equal(evaluation.screening.n_reviewed, 1);
  assert.equal(evaluation.screening.accuracy, 1);
  assert.equal(evaluation.screening.fish_refer_recall, 1);
  assert.deepEqual(evaluation.length_error, { n: 0, mae: null, rmse: null, mare: null });
  assert.deepEqual(evaluation.weight_error, { n: 0, mae: null, rmse: null, mare: null });
  assert.deepEqual(evaluation.retakes, { total: 2, failed: 0, rate: 0 });

  const otherRound = await request('POST', '/api/rounds', { pond_id: pond.id, sampled_at: '2025-01-02' });
  await request('POST', `/api/rounds/${otherRound.id}/fish`, { code: 'Outside this export' });
  const csv = await fetchBlob(`/api/export/fish.csv?round_id=${round.id}`);
  assert.ok(csv instanceof Blob);
  assert.equal(csv.type, 'text/csv;charset=utf-8');
  const [header, row, ...additionalRows] = (await csv.text()).trimEnd().split('\r\n');
  assert.deepEqual(additionalRows, []);
  const values = row.split(',');
  const fields = Object.fromEntries(header.split(',').map((name, i) => [name, values[i]]));
  assert.equal(fields.pond, pond.name);
  assert.equal(fields.round_id, String(round.id));
  assert.equal(fields.capture_mode, 'auto');
  assert.equal(fields.code, fish.code);
  assert.equal(fields.cls, 'Skin erosion');
  assert.equal(fields.conf, '0.78');
  assert.equal(fields.est_weight_g, '');
  assert.equal(fields.scale_weight_g, '200');
  assert.equal(fields.ruler_length_cm, '24');
  assert.equal(fields.tech_signs, 'erosion');
  assert.equal(fields.tech_note, 'Erosion confirmed');
});

// ---------------------------------------------------------------------------------------------
// Automatic capture rounds (capture_mode = 'auto')
// ---------------------------------------------------------------------------------------------

function twoFishBatch() {
  return {
    ok: true, annotated: true, fish_count: 2, reasons: [], quality: null,
    fish: [
      { index: 1, box: [0, 0, 24, 24], seg_conf: 0.95, cls: 'Tilapia', conf: 0.95, status: 'Counted' },
      { index: 2, box: [30, 0, 54, 24], seg_conf: 0.9, cls: 'Tilapia', conf: 0.9, status: 'Counted' },
    ],
  };
}

function autoHarness(t, { clock = now } = {}) {
  const photoStore = createMemoryPhotoStore();
  const state = { next: 'single', cls: 'Healthy', conf: 0.9, batchFish: twoFishBatch(), failAfterAnnotation: false, calls: [] };
  const processAutoPhoto = async (options) => {
    state.calls.push(['auto', options]);
    assert.ok(await photoStore.readPhotoBlob(options.photoPath), 'raw photo must be stored before vision runs');
    if (state.next === 'batch') {
      await photoStore.savePhoto(options.annotatedPath, jpegBytes);
      if (state.failAfterAnnotation) throw new Error('Auto processing failed after annotation');
      return { mode: 'batch', batch: state.batchFish };
    }
    await photoStore.savePhoto(options.annotatedPath, jpegBytes);
    if (state.failAfterAnnotation) throw new Error('Auto processing failed after annotation');
    return {
      mode: 'single',
      single: { ok: true, annotated: true, reasons: [], detections: [], top: { cls: state.cls, conf: state.conf } },
    };
  };
  const processPhoto = async (options) => {
    state.calls.push(['photo', options]);
    await photoStore.savePhoto(options.annotatedPath, jpegBytes);
    return {
      ok: true, annotated: true, reasons: [], board: null, outline: null, length_cm: null, area_cm2: null,
      top: { cls: state.cls, conf: state.conf },
    };
  };
  const processBatchPhoto = async (options) => {
    state.calls.push(['batch', options]);
    await photoStore.savePhoto(options.annotatedPath, jpegBytes);
    return state.batchFish;
  };
  return { photoStore, state, options: { photoStore, processAutoPhoto, processPhoto, processBatchPhoto, clock } };
}

async function autoRound(t, harnessOptions, roundValues = {}) {
  const db = await seededDb(t);
  const api = testApi(db, harnessOptions);
  await login(api.request);
  const pond = await api.request('POST', '/api/ponds', { name: 'Auto QA pond' });
  const round = await api.request('POST', '/api/rounds', { pond_id: pond.id, ...roundValues });
  return { ...api, db, pond, round, autoPath: `/api/rounds/${round.id}/auto-photo` };
}

const fishCount = async (db) => (await db.one('SELECT COUNT(*) AS n FROM fish')).n;
const photoCount = async (db) => (await db.one('SELECT COUNT(*) AS n FROM photos')).n;

test('offline auto-photo single result creates one screened fish, then Side B is accepted on that fish', async (t) => {
  const { photoStore, state, options } = autoHarness(t);
  const { request, fetchBlob, db, round, autoPath } = await autoRound(t, options);
  assert.equal(round.capture_mode, 'auto');

  const single = await request('POST', autoPath, batchForm());
  assert.equal(single.mode, 'single');
  assert.equal(single.fish.cls, 'Healthy');
  assert.equal(single.fish.status, 'Normal');
  assert.equal(single.round.fish.length, 1);
  assert.deepEqual(single.round.batches, []);
  assert.equal(single.round.assessment.summary.single_fish_count, 1);
  assert.equal(single.round.assessment.summary.tilapia_count, 0);
  assert.equal(photoStore.files.size, 2);
  const [, autoOptions] = state.calls[0];
  assert.deepEqual(autoOptions, {
    photoPath: autoOptions.photoPath, annotatedPath: autoOptions.annotatedPath, detConf: 0.25, segConf: 0.45,
  });
  for (const kind of ['raw', 'annotated']) {
    const photoId = single.round.fish[0].photos[0].id;
    assert.deepEqual(new Uint8Array(await (await fetchBlob(`/api/photos/${photoId}/${kind}`)).arrayBuffer()), jpegBytes);
  }

  state.cls = 'Skin erosion';
  const sideB = await request('POST', `/api/fish/${single.fish.id}/photos/B`, batchForm());
  assert.equal(sideB.fish.sides, 2);
  assert.equal(sideB.fish.cls, 'Skin erosion');
  assert.equal(await fishCount(db), 1);
});

test('offline auto-photo batch result stores counted tilapia and rejects a single-fish photo on them', async (t) => {
  const { photoStore, state, options } = autoHarness(t);
  const { request, db, round, autoPath } = await autoRound(t, options);
  state.next = 'batch';
  const batch = await request('POST', autoPath, batchForm());
  assert.equal(batch.mode, 'batch');
  assert.equal(batch.batch.fish_count, 2);
  assert.deepEqual(batch.round.fish.map(({ status, photos }) => [status, photos[0].top]), [['Counted', null], ['Counted', null]]);
  assertCountOnly(batch.round.assessment, 2);
  assert.equal(batch.round.assessment.health.refer_count, 0);
  assert.equal(photoStore.files.size, 2);

  const counted = batch.round.fish[0].id;
  for (const side of ['A', 'B']) {
    await assert.rejects(request('POST', `/api/fish/${counted}/photos/${side}`, batchForm()),
      { status: 400, message: /batch-counted/ });
  }
  assert.equal((await db.one('SELECT status FROM fish WHERE id = ?', [counted])).status, 'Counted');
  assert.equal((await request('GET', `/api/rounds/${round.id}`)).fish.length, 2);
});

test('offline auto round mixes single and batch captures and keeps zero false alerts', async (t) => {
  const { state, options } = autoHarness(t);
  const { request, round, autoPath } = await autoRound(t, options);
  state.cls = 'Red sores';
  state.conf = 0.4; // below the referral confidence: a single fish that must not raise a refer alert
  await request('POST', autoPath, batchForm());
  state.next = 'batch';
  const mixed = await request('POST', autoPath, batchForm());
  const { summary, health } = mixed.round.assessment;
  assert.deepEqual([summary.n_fish, summary.n_screened, summary.single_fish_count, summary.tilapia_count], [3, 1, 1, 2]);
  assert.notEqual(health.status, 'Count only');
  assert.equal(health.refer_count, 0);
  assert.equal(health.n, 1);
  const completed = await request('POST', `/api/rounds/${round.id}/complete`);
  assert.equal(completed.capture_mode, 'auto');
  assert.equal(completed.assessment.summary.tilapia_count, 2);
  await assert.rejects(request('POST', autoPath, batchForm()), { status: 400, message: /completed round/ });
});

test('offline auto-photo rejects fixed-mode and completed rounds before touching the photo store', async (t) => {
  const { photoStore, options } = autoHarness(t);
  const base = await autoRound(t, { ...options, processAutoPhoto: () => assert.fail('Rejected uploads must not reach vision') });
  for (const capture_mode of ['single', 'batch']) {
    const fixed = await base.request('POST', '/api/rounds', { pond_id: base.pond.id, capture_mode });
    await assert.rejects(base.request('POST', `/api/rounds/${fixed.id}/auto-photo`, batchForm()),
      { status: 400, message: /fixed capture mode/ });
  }
  await base.request('POST', `/api/rounds/${base.round.id}/complete`);
  await assert.rejects(base.request('POST', base.autoPath, batchForm()), { status: 400, message: /completed round/ });
  assert.equal(photoStore.files.size, 0);
});

test('offline auto-photo rolls back rows and both files when vision throws after annotating', async (t) => {
  for (const next of ['single', 'batch']) {
    const { photoStore, state, options } = autoHarness(t);
    const { request, db, round, autoPath } = await autoRound(t, options);
    state.next = next;
    state.failAfterAnnotation = true;
    await assert.rejects(request('POST', autoPath, batchForm()),
      { status: 400, message: 'Auto processing failed after annotation' });
    assert.equal(await fishCount(db), 0);
    assert.equal(await photoCount(db), 0);
    assert.equal(photoStore.files.size, 0);
    assert.deepEqual((await request('GET', `/api/rounds/${round.id}`)).fish, []);
  }
});

test('offline auto-photo rolls back a half-written single fish and both files when persisting fails', async (t) => {
  const { photoStore, options } = autoHarness(t);
  const { request, db, autoPath } = await autoRound(t, options);
  const insert = db.insert.bind(db);
  db.insert = async (table, values) => {
    if (table === 'photos') throw new Error('Injected photo row failure');
    return insert(table, values);
  };
  await assert.rejects(request('POST', autoPath, batchForm()), /Injected photo row failure/);
  db.insert = insert;
  assert.equal(await fishCount(db), 0);
  assert.equal(await photoCount(db), 0);
  assert.equal(photoStore.files.size, 0);
});

test('offline switch-to-batch converts a single fish, swaps media and keeps it intact when nothing is found', async (t) => {
  const { photoStore, state, options } = autoHarness(t);
  const { request, db, round, autoPath } = await autoRound(t, options);
  const { fish } = await request('POST', autoPath, batchForm());
  await request('POST', `/api/fish/${fish.id}/photos/B`, batchForm());
  const oldFiles = new Set(photoStore.files.keys());
  assert.equal(oldFiles.size, 4);
  const before = await request('GET', `/api/rounds/${round.id}`);

  state.batchFish = { ok: true, annotated: true, fish_count: 0, reasons: [], quality: null, fish: [] };
  await assert.rejects(request('POST', `/api/fish/${fish.id}/switch-to-batch`),
    { status: 400, message: 'No multiple tilapia found in that photo to switch to batch.' });
  assert.deepEqual((await request('GET', `/api/rounds/${round.id}`)).fish, before.fish);
  assert.deepEqual(new Set(photoStore.files.keys()), oldFiles);

  state.batchFish = twoFishBatch();
  const switched = await request('POST', `/api/fish/${fish.id}/switch-to-batch`);
  assert.equal(switched.mode, 'batch');
  assert.equal(switched.batch.fish_count, 2);
  assert.ok(!switched.round.fish.some(({ id }) => id === fish.id));
  assertCountOnly(switched.round.assessment, 2);
  const newFiles = new Set(photoStore.files.keys());
  assert.equal(newFiles.size, 2);
  assert.ok([...newFiles].every((path) => !oldFiles.has(path)));
  assert.ok(!(await db.one('SELECT id FROM fish WHERE id = ?', [fish.id])));
});

test('offline switch-to-batch is rejected on batch fish, fixed rounds, completed rounds and missing fish', async (t) => {
  const { state, options } = autoHarness(t);
  const { request, db, pond, round, autoPath } = await autoRound(t, options);
  await assert.rejects(request('POST', '/api/fish/99999/switch-to-batch'), { status: 404 });
  state.next = 'batch';
  const { round: batchRound } = await request('POST', autoPath, batchForm());
  await assert.rejects(request('POST', `/api/fish/${batchRound.fish[0].id}/switch-to-batch`),
    { status: 400, message: /already part of a batch/ });
  const single = await request('POST', '/api/rounds', { pond_id: pond.id, capture_mode: 'single' });
  const manual = await request('POST', `/api/rounds/${single.id}/fish`, {});
  await assert.rejects(request('POST', `/api/fish/${manual.id}/switch-to-batch`),
    { status: 400, message: /only available in automatic/ });
  const noPhoto = await request('POST', `/api/rounds/${round.id}/fish`, {});
  await assert.rejects(request('POST', `/api/fish/${noPhoto.id}/switch-to-batch`),
    { status: 400, message: /No Side A photo/ });
  await request('POST', `/api/rounds/${round.id}/complete`);
  await assert.rejects(request('POST', `/api/fish/${noPhoto.id}/switch-to-batch`),
    { status: 400, message: /completed round/ });
  assert.equal(await fishCount(db), 4);
});

test('offline switch-to-batch rolls back its new files when batch vision throws', async (t) => {
  const { photoStore, state, options } = autoHarness(t);
  const { request, db, autoPath } = await autoRound(t, {
    ...options,
    processBatchPhoto: async ({ annotatedPath }) => {
      await photoStore.savePhoto(annotatedPath, jpegBytes);
      throw new Error('Batch switch failed');
    },
  });
  const { fish } = await request('POST', autoPath, batchForm());
  const files = new Set(photoStore.files.keys());
  await assert.rejects(request('POST', `/api/fish/${fish.id}/switch-to-batch`), { status: 400, message: 'Batch switch failed' });
  assert.deepEqual(new Set(photoStore.files.keys()), files);
  assert.equal(await fishCount(db), 1);
  assert.equal(state.calls.filter(([kind]) => kind === 'auto').length, 1);
});

test('offline switch-to-single replaces a batch with one screened fish and cleans the batch media', async (t) => {
  const { photoStore, state, options } = autoHarness(t);
  const { request, round, autoPath } = await autoRound(t, options);
  state.next = 'batch';
  const { batch } = await request('POST', autoPath, batchForm());
  const batchFiles = new Set(photoStore.files.keys());
  assert.equal(batchFiles.size, 2);

  state.cls = 'Red sores';
  state.conf = 0.9;
  const switched = await request('POST', `/api/rounds/${round.id}/batches/${batch.id}/switch-to-single`);
  assert.equal(switched.mode, 'single');
  assert.equal(switched.fish.cls, 'Red sores');
  assert.deepEqual(switched.round.fish.map(({ id }) => id), [switched.fish.id]);
  assert.deepEqual(switched.round.batches, []);
  assert.equal(switched.round.assessment.summary.tilapia_count, 0);
  assert.equal(switched.round.assessment.summary.single_fish_count, 1);
  const newFiles = new Set(photoStore.files.keys());
  assert.equal(newFiles.size, 2);
  assert.ok([...newFiles].every((path) => !batchFiles.has(path)));

  await assert.rejects(request('POST', `/api/rounds/${round.id}/batches/${batch.id}/switch-to-single`),
    { status: 404, message: /Batch photo not found/ });
});

test('offline switch-to-single leaves the batch intact when screening throws or the round is not auto', async (t) => {
  const { photoStore, state, options } = autoHarness(t);
  let failScreening = true;
  const { request, db, pond, round, autoPath } = await autoRound(t, {
    ...options,
    processPhoto: async ({ annotatedPath }) => {
      await photoStore.savePhoto(annotatedPath, jpegBytes);
      if (failScreening) throw new Error('Screening failed');
      return { ok: true, annotated: true, reasons: [], top: { cls: 'Healthy', conf: 0.9 } };
    },
  });
  state.next = 'batch';
  const { batch } = await request('POST', autoPath, batchForm());
  const files = new Set(photoStore.files.keys());
  await assert.rejects(request('POST', `/api/rounds/${round.id}/batches/${batch.id}/switch-to-single`),
    { status: 400, message: 'Screening failed' });
  assert.deepEqual(new Set(photoStore.files.keys()), files);
  assert.equal(await fishCount(db), 2);
  assert.equal((await request('GET', `/api/rounds/${round.id}`)).batches.length, 1);

  failScreening = false;
  const legacy = await request('POST', '/api/rounds', { pond_id: pond.id, capture_mode: 'batch' });
  await assert.rejects(request('POST', `/api/rounds/${legacy.id}/batches/${batch.id}/switch-to-single`),
    { status: 400, message: /only available in automatic/ });
  await request('POST', `/api/rounds/${round.id}/complete`);
  await assert.rejects(request('POST', `/api/rounds/${round.id}/batches/${batch.id}/switch-to-single`),
    { status: 400, message: /completed round/ });
});

test('offline auto rounds exclude batch fish and pure-count rounds from evaluation and export every mode to CSV', async (t) => {
  const { state, options } = autoHarness(t);
  const { request, fetchBlob, db, pond, round: mixed, autoPath } = await autoRound(t, options, { sampled_at: '2025-01-01' });
  const pure = await request('POST', '/api/rounds', { pond_id: pond.id, sampled_at: '2025-01-02' });
  const legacySingle = await request('POST', '/api/rounds', { pond_id: pond.id, sampled_at: '2025-01-03', capture_mode: 'single' });
  const legacyBatch = await request('POST', '/api/rounds', { pond_id: pond.id, sampled_at: '2025-01-04', capture_mode: 'batch' });

  const { fish } = await request('POST', autoPath, batchForm());
  state.next = 'batch';
  await request('POST', autoPath, batchForm());
  await request('POST', `/api/rounds/${pure.id}/auto-photo`, batchForm());
  await request('POST', `/api/rounds/${legacyBatch.id}/batch-photo`, batchForm());
  const manual = await request('POST', `/api/rounds/${legacySingle.id}/fish`, {});
  state.next = 'single';
  await request('POST', `/api/fish/${manual.id}/photos/A`, batchForm());

  for (const { id } of [mixed, pure, legacySingle, legacyBatch]) await request('POST', `/api/rounds/${id}/complete`);
  await request('POST', `/api/fish/${fish.id}/review`, { signs: 'none' });
  await request('POST', `/api/rounds/${mixed.id}/assessment`, { tech_health: 'Normal' });
  // Stale labels on pure-count rounds and counted rows must never reach agreement or screening metrics.
  await db.update('rounds', pure.id, { tech_health: refer });
  const [{ id: countedId }] = await db.all('SELECT id FROM fish WHERE round_id = ?', [pure.id]);
  await db.update('fish', countedId, { tech_signs: 'red_sores' });

  const evaluation = await request('GET', '/api/evaluation?include_demo=false');
  assert.equal(evaluation.health.n, 1);
  assert.equal(evaluation.screening.n_reviewed, 1);
  assert.equal(evaluation.screening.accuracy, 1);

  const fishCsv = await (await fetchBlob('/api/export/fish.csv')).text();
  const [fishHeader, ...fishRows] = fishCsv.trimEnd().split('\r\n');
  const fishColumns = fishHeader.split(',');
  const fishCells = fishRows.map((row) => ['capture_mode', 'cls', 'status'].map((c) => row.split(',')[fishColumns.indexOf(c)]));
  const countOf = (cells) => fishCells.filter((row) => row.join('|') === cells.join('|')).length;
  assert.equal(countOf(['auto', 'Healthy', 'Normal']), 1);
  assert.equal(countOf(['auto', 'Tilapia', 'Counted']), 4);
  assert.equal(countOf(['batch', 'Tilapia', 'Counted']), 2);
  assert.equal(countOf(['single', 'Healthy', 'Normal']), 1);
  assert.equal(fishRows.length, 8);

  const roundsCsv = await (await fetchBlob('/api/export/rounds.csv')).text();
  const [roundHeader, ...roundRows] = roundsCsv.trimEnd().split('\r\n');
  const roundColumns = roundHeader.split(',');
  const byId = Object.fromEntries(roundRows.map((row) => {
    const cells = row.split(',');
    return [cells[roundColumns.indexOf('id')], ['capture_mode', 'health', 'tech_health'].map((c) => cells[roundColumns.indexOf(c)])];
  }));
  assert.deepEqual(byId[mixed.id], ['auto', 'Normal', 'Normal']);
  assert.deepEqual(byId[pure.id], ['auto', 'Count only', '']);
  assert.deepEqual(byId[legacySingle.id], ['single', 'Normal', '']);
  assert.deepEqual(byId[legacyBatch.id], ['batch', 'Count only', '']);
});

test('offline legacy single and batch rounds still capture exactly as before', async (t) => {
  const { state, options } = autoHarness(t);
  const { request, pond } = await autoRound(t, {
    ...options,
    processAutoPhoto: () => assert.fail('Legacy rounds must not use auto vision'),
  });
  const single = await request('POST', '/api/rounds', { pond_id: pond.id, capture_mode: 'single' });
  const fish = await request('POST', `/api/rounds/${single.id}/fish`, {});
  const sideA = await request('POST', `/api/fish/${fish.id}/photos/A`, batchForm());
  assert.equal(sideA.fish.cls, 'Healthy');
  await assert.rejects(request('POST', `/api/rounds/${single.id}/batch-photo`, batchForm()), { status: 400, message: /single-fish photos/ });
  const batch = await request('POST', '/api/rounds', { pond_id: pond.id, capture_mode: 'batch' });
  const counted = await request('POST', `/api/rounds/${batch.id}/batch-photo`, batchForm());
  assert.equal(counted.batch.fish_count, 2);
  assertCountOnly(counted.round.assessment, 2);
  await assert.rejects(request('POST', `/api/fish/${counted.round.fish[0].id}/switch-to-batch`), { status: 400 });
  assert.equal(state.calls.filter(([kind]) => kind === 'auto').length, 0);
});

test('offline deleting one batch fish keeps the stored AI count', async (t) => {
  const processBatchPhoto = async () => ({
    ok: true, annotated: false, fish_count: 3, reasons: [], quality: null,
    fish: [
      { index: 1, box: [0, 0, 24, 24], seg_conf: 0.95 },
      { index: 2, box: [30, 0, 54, 24], seg_conf: 0.9 },
      { index: 3, box: [60, 0, 84, 24], seg_conf: 0.88 },
    ],
  });
  const { request, round, batchPath } = await batchTestRound(t, { processBatchPhoto });
  const uploaded = await request('POST', batchPath, batchForm());
  const deletedId = uploaded.round.fish[0].id;
  await request('DELETE', `/api/fish/${deletedId}`);
  const view = await request('GET', `/api/rounds/${round.id}`);
  assert.equal(view.fish.length, 2);
  assert.equal(view.batches[0].fish_count, 3);
  assert.equal(view.batches[0].effective_count, 3);
  assert.equal(view.assessment.summary.ai_tilapia_count, 3);
  assert.equal(view.assessment.summary.tilapia_count, 3);
});

test('offline invalid restored batch adjustment is ignored', async (t) => {
  const processBatchPhoto = async () => ({
    ok: true, annotated: false, fish_count: 2, reasons: [], quality: null,
    fish: [{ index: 1, box: [0, 0, 24, 24], seg_conf: 0.95 }, { index: 2, box: [30, 0, 54, 24], seg_conf: 0.9 }],
  });
  const { request, db, round, batchPath } = await batchTestRound(t, { processBatchPhoto });
  await request('POST', batchPath, batchForm());
  const rows = await db.all('SELECT id, result_json FROM photos WHERE fish_id IN (SELECT id FROM fish WHERE round_id = ?)', [round.id]);
  for (const row of rows) {
    const result = JSON.parse(row.result_json);
    result.batch.adjusted_count = 'garbage';
    await db.run('UPDATE photos SET result_json = ? WHERE id = ?', [JSON.stringify(result), row.id]);
  }
  const view = await request('GET', `/api/rounds/${round.id}`);
  assert.equal(view.batches[0].adjusted_count, null);
  assert.equal(view.batches[0].effective_count, 2);
  assert.equal(view.assessment.summary.tilapia_count, 2);
});
