import assert from 'node:assert/strict';
import { pbkdf2Sync } from 'node:crypto';
import test from 'node:test';
import { verifyPassword } from './crypto.js';
import { OfflineDatabase } from './db.js';
import { createLocalApi, csvEscape, OFFLINE_SESSION_SETTING_KEY, OFFLINE_SESSION_STORAGE_KEY } from './localApi.js';
import { createNodeSqliteAdapter } from './nodeSqliteAdapter.js';
import { createMemoryPhotoStore } from './photoStore.js';
import { DEMO_ACCOUNTS, seedOfflineDb } from './seed.js';

const seedOptions = { iterations: 10_000 };
const now = () => 1_735_689_600;
const modelInfo = { name: 'test-screener', available: true };
const refer = 'Refer to technician';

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

function login(request, role) {
  const { username, password } = DEMO_ACCOUNTS.find((account) => account.role === role);
  return request('POST', '/api/auth/login', { username, password });
}

test('offline seed preserves stored users and edits and uses salted PBKDF2-SHA256 hashes', async (t) => {
  const db = await seededDb(t);
  const usersSql = 'SELECT id, username, role, pw_hash FROM users ORDER BY username';
  const users = await db.all(usersSql);
  assert.equal(users.length, 3);
  const salts = new Set();
  for (const { username, password, role } of DEMO_ACCOUNTS) {
    const user = users.find((row) => row.username === username);
    assert.equal(user?.role, role);
    assert.notEqual(user.pw_hash, password);
    assert.match(user.pw_hash, /^pbkdf2_sha256\$10000\$[a-f0-9]{32}\$[a-f0-9]{64}$/);
    const [, , salt, digest] = user.pw_hash.split('$');
    salts.add(salt);
    assert.equal(digest, pbkdf2Sync(password, salt, seedOptions.iterations, 32, 'sha256').toString('hex'));
    assert.equal(await verifyPassword(password, user.pw_hash), true);
    assert.equal(await verifyPassword(`${password}-wrong`, user.pw_hash), false);
    assert.equal(await verifyPassword(password, password), false);
  }
  assert.equal(salts.size, users.length);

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

test('offline API authenticates local users, enforces roles, and clears the session on logout', async (t) => {
  const { request, storage } = testApi(await seededDb(t));
  await assert.rejects(request('GET', '/api/dashboard'), { status: 401 });
  await assert.rejects(request('POST', '/api/auth/login', { username: 'admin', password: 'wrong' }), { status: 401 });
  await assert.rejects(request('GET', '/api/auth/me'), { status: 401 });

  const admin = await login(request, 'admin');
  assert.equal(admin.role, 'admin');
  assert.equal(Object.hasOwn(admin, 'pw_hash'), false);
  assert.deepEqual(await request('GET', '/api/auth/me'), admin);
  const adminToken = storage.getItem(OFFLINE_SESSION_STORAGE_KEY);
  assert.match(adminToken, /^[a-f0-9]{64}$/);
  assert.notEqual(adminToken, String(admin.id));
  const pond = await request('POST', '/api/ponds', { name: 'Authorized pond' });
  assert.equal(pond.name, 'Authorized pond');

  assert.equal((await login(request, 'caretaker')).role, 'caretaker');
  await assert.rejects(request('POST', '/api/ponds', { name: 'Denied pond' }), { status: 403 });
  await assert.rejects(request('PUT', '/api/thresholds', { values: { target_weight_g: 350 } }), { status: 403 });
  assert.deepEqual((await request('GET', '/api/ponds')).map(({ id }) => id), [pond.id]);
  assert.equal((await request('GET', '/api/thresholds')).values.target_weight_g, 300);

  assert.equal((await login(request, 'technician')).role, 'technician');
  await assert.rejects(request('POST', '/api/rounds', { pond_id: pond.id }), { status: 403 });
  assert.deepEqual(await request('POST', '/api/auth/logout'), { ok: true });
  assert.equal(storage.getItem(OFFLINE_SESSION_STORAGE_KEY), null);
  await assert.rejects(request('GET', '/api/auth/me'), { status: 401 });
});

test('offline session expiry clears both storage and the database record', async (t) => {
  const db = await seededDb(t);
  const sessionTtlSeconds = 60;
  let seconds = now();
  const { request, storage } = testApi(db, { clock: () => seconds, sessionTtlSeconds });
  const admin = await login(request, 'admin');

  seconds += sessionTtlSeconds - 1;
  assert.deepEqual(await request('GET', '/api/auth/me'), admin);
  seconds += 2;
  await assert.rejects(request('GET', '/api/auth/me'), { status: 401 });
  assert.equal(storage.getItem(OFFLINE_SESSION_STORAGE_KEY), null);
  assert.equal(await db.getSetting(OFFLINE_SESSION_SETTING_KEY, null), null);
});

test('offline logout revokes a copied session token in the database', async (t) => {
  const db = await seededDb(t);
  const { request, storage } = testApi(db);
  await login(request, 'admin');
  const firstToken = storage.getItem(OFFLINE_SESSION_STORAGE_KEY);
  const admin = await login(request, 'admin');
  const copiedToken = storage.getItem(OFFLINE_SESSION_STORAGE_KEY);
  assert.match(copiedToken, /^[a-f0-9]{64}$/);
  assert.notEqual(copiedToken, firstToken);
  assert.deepEqual(await request('GET', '/api/auth/me'), admin);

  await request('POST', '/api/auth/logout');
  assert.equal(await db.getSetting(OFFLINE_SESSION_SETTING_KEY, null), null);
  storage.setItem(OFFLINE_SESSION_STORAGE_KEY, copiedToken);
  await assert.rejects(request('GET', '/api/auth/me'), { status: 401 });
  assert.equal(storage.getItem(OFFLINE_SESSION_STORAGE_KEY), null);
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
  await login(request, 'admin');
  const pond = await request('POST', '/api/ponds', { name: '=1+1' });
  const round = await request('POST', '/api/rounds', { pond_id: pond.id, sampled_at: '2025-01-01' });
  for (const [note] of formulaCells) {
    const fish = await request('POST', `/api/rounds/${round.id}/fish`, { scale_weight_g: 25 });
    await request('POST', `/api/fish/${fish.id}/review`, { signs: 'none', note });
    // Populate a stored negative estimate to exercise the exporter with numeric data.
    await db.update('fish', fish.id, { est_weight_g: -12.5 });
  }

  const csv = await fetchBlob('/api/export/fish.csv');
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
  await login(request, 'admin');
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

test('offline API completes a two-photo sampling round, technician review, and CSV export', async (t) => {
  const db = await seededDb(t);
  const photoStore = createMemoryPhotoStore();
  const rawBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const annotatedBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xfe, 0x00, 0x02, 0xff, 0xd9]);
  const detections = [
    { top: { cls: 'Healthy', conf: 0.95 }, length_cm: 24, area_cm2: 120 },
    { top: { cls: 'Skin erosion', conf: 0.78 }, length_cm: 24.4, area_cm2: 124 },
  ];
  const processPhoto = t.mock.fn(async ({ annotatedPath }) => {
    await photoStore.savePhoto(annotatedPath, annotatedBytes);
    return { ok: true, annotated: true, ...detections.shift() };
  });
  const { request, fetchBlob } = testApi(db, { photoStore, processPhoto });

  await login(request, 'admin');
  const pond = await request('POST', '/api/ponds', { name: 'Offline QA pond', stocked_count: 100 });
  await login(request, 'caretaker');
  const round = await request('POST', '/api/rounds', {
    pond_id: pond.id, sampled_at: '2025-01-01', days_of_culture: 120,
  });
  assert.equal(round.status, 'draft');
  assert.equal(round.created_by, 'caretaker');
  const fish = await request('POST', `/api/rounds/${round.id}/fish`, { scale_weight_g: 200, ruler_length_cm: 24 });
  assert.equal(fish.status, 'Not screened');

  const form = new FormData();
  form.append('file', new Blob([rawBytes], { type: 'image/jpeg' }), 'fish.jpg');
  const sideA = await request('POST', `/api/fish/${fish.id}/photos/A`, form);
  assert.equal(sideA.fish.cls, 'Healthy');
  assert.equal(sideA.fish.status, 'Normal');
  const sideB = await request('POST', `/api/fish/${fish.id}/photos/B`, form);
  const merged = sideB.fish;
  assert.equal(merged.sides, 2);
  assert.equal(merged.cls, 'Skin erosion');
  assert.equal(merged.conf, 0.78);
  assert.equal(merged.length_cm, 24.2);
  assert.equal(merged.area_cm2, 122);
  assert.equal(merged.est_weight_g, 199.8);
  assert.equal(merged.k, 1.41);
  assert.equal(merged.status, refer);

  assert.equal(processPhoto.mock.callCount(), 2);
  for (const [index, { photo }] of [sideA, sideB].entries()) {
    const [{ photoPath, annotatedPath, boardMode, boardWidthCm, boardHeightCm, detConf }] = (
      processPhoto.mock.calls[index].arguments
    );
    const side = index === 0 ? 'A' : 'B';
    assert.equal(photo.side, side);
    assert.match(photoPath, new RegExp(`^uploads/round_${round.id}/fish_${fish.id}_${side}_\\d+\\.jpg$`));
    assert.equal(annotatedPath, photoPath.replace(/\.jpg$/, '_annotated.jpg'));
    assert.deepEqual({ boardMode, boardWidthCm, boardHeightCm, detConf }, {
      boardMode: true, boardWidthCm: 32, boardHeightCm: 20, detConf: 0.25,
    });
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
  assert.equal(completed.assessment.readiness.status, 'Not Ready');

  await login(request, 'technician');
  const queue = await request('GET', '/api/review/queue');
  assert.deepEqual(queue.fish.map(({ id, status }) => [id, status]), [[fish.id, refer]]);
  assert.deepEqual(queue.rounds.map(({ id, status }) => [id, status]), [[round.id, 'completed']]);
  const review = await request('POST', `/api/fish/${fish.id}/review`, { signs: 'erosion', note: 'Erosion confirmed' });
  assert.equal(review.tech_signs, 'erosion');
  assert.equal(review.reviewed_by, 'technician');
  const assessed = await request('POST', `/api/rounds/${round.id}/assessment`, {
    tech_health: refer, tech_readiness: 'Not Ready',
  });
  assert.equal(assessed.tech_by, 'technician');
  assert.equal(assessed.tech_health, refer);
  assert.equal(assessed.tech_readiness, 'Not Ready');
  assert.deepEqual(await request('GET', '/api/review/queue'), { fish: [], rounds: [] });

  const dashboard = await request('GET', '/api/dashboard');
  assert.equal(dashboard.review_count, 0);
  assert.equal(dashboard.screener.name, modelInfo.name);
  assert.equal(dashboard.ponds.length, 1);
  const [summary] = dashboard.ponds;
  assert.equal(summary.pond.id, pond.id);
  assert.equal(summary.latest.id, round.id);
  assert.equal(summary.latest.health, refer);
  assert.equal(summary.latest.avg_weight_g, 199.8);
  assert.deepEqual(summary.drafts, []);

  const evaluation = await request('GET', '/api/evaluation?include_demo=false');
  assert.equal(evaluation.rounds_used, 1);
  assert.equal(evaluation.health.n, 1);
  assert.equal(evaluation.health.refer_recall, 1);
  assert.equal(evaluation.readiness.accuracy, 1);
  assert.equal(evaluation.screening.n_reviewed, 1);
  assert.equal(evaluation.screening.accuracy, 1);
  assert.equal(evaluation.screening.fish_refer_recall, 1);
  assert.deepEqual(evaluation.length_error, { n: 1, mae: 0.2, rmse: 0.2, mare: 0.83 });
  assert.deepEqual(evaluation.weight_error, { n: 1, mae: 0.2, rmse: 0.2, mare: 0.1 });
  assert.deepEqual(evaluation.retakes, { total: 2, failed: 0, rate: 0 });

  const csv = await fetchBlob('/api/export/fish.csv');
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
  assert.equal(fields.est_weight_g, '199.8');
  assert.equal(fields.tech_signs, 'erosion');
  assert.equal(fields.tech_note, 'Erosion confirmed');
});
