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

function testApi(db, { photoStore = createMemoryPhotoStore(), processPhoto, clock = now, sessionTtlSeconds } = {}) {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
  const api = createLocalApi({
    db, photoStore, storage, now: clock, sessionTtlSeconds, vision: { getModelInfo: () => modelInfo, processPhoto },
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
  assert.equal(fields.code, fish.code);
  assert.equal(fields.cls, 'Skin erosion');
  assert.equal(fields.conf, '0.78');
  assert.equal(fields.est_weight_g, '');
  assert.equal(fields.scale_weight_g, '200');
  assert.equal(fields.ruler_length_cm, '24');
  assert.equal(fields.tech_signs, 'erosion');
  assert.equal(fields.tech_note, 'Erosion confirmed');
});
