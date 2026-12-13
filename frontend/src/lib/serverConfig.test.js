import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SERVER_URL_STORAGE_KEY,
  SESSION_TOKEN_STORAGE_KEY,
  clearStoredServerUrl,
  getApiBaseUrl,
  normalizeServerUrl,
  resolveApiUrl,
  setStoredServerUrl,
} from './serverConfig.js';

const LAN_URL = 'http://192.168.1.50:8000';
const BUILD_URL = 'https://192.168.1.60:8443/tilapiers';

function makeStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

test('normalizeServerUrl resets blank input and normalizes HTTP and HTTPS LAN URLs', () => {
  for (const [raw, value] of [
    ['', ''],
    [null, ''],
    [undefined, ''],
    ['   ', ''],
    [`${LAN_URL}///`, LAN_URL],
    [`${LAN_URL}/tilapiers/`, `${LAN_URL}/tilapiers`],
    [`  ${BUILD_URL}///  `, BUILD_URL],
  ]) {
    assert.deepEqual(normalizeServerUrl(raw), { ok: true, value });
  }
});

test('normalizeServerUrl rejects unsupported schemes, bare hosts and disallowed URL components', () => {
  for (const raw of [
    'javascript:void(0)',
    'data:text/plain,example',
    'file:///example',
    'ftp://192.168.1.50',
    '192.168.1.50:8000',
    'tilapiers.local',
    'http://user:password@192.168.1.50:8000',
    `${LAN_URL}/demo?mode=test`,
    `${LAN_URL}/demo#section`,
    `${LAN_URL}/demo?`,
    `${LAN_URL}/demo#`,
    `${LAN_URL}/demo\\`,
    `${LAN_URL}/demo path`,
    `${LAN_URL}/demo\tpath`,
    `${LAN_URL}/demo\u0000path`,
  ]) {
    assert.equal(normalizeServerUrl(raw).ok, false, JSON.stringify(raw));
  }
});

test('normalizeServerUrl rejects parent directory segments', () => {
  const paths = ['/api/../demo', '/api/%2e%2e/demo'];
  assert.deepEqual(paths.map((path) => normalizeServerUrl(`${LAN_URL}${path}`).ok), [false, false]);
});

test('getApiBaseUrl prefers the runtime override, then the build default, then relative mode', () => {
  const storage = makeStorage();
  const env = { VITE_API_BASE_URL: `${BUILD_URL}/` };
  storage.setItem(SERVER_URL_STORAGE_KEY, `${LAN_URL}/`);
  assert.equal(getApiBaseUrl({ storage, env }), LAN_URL);

  storage.setItem(SERVER_URL_STORAGE_KEY, 'not a URL');
  assert.equal(getApiBaseUrl({ storage, env }), BUILD_URL);

  env.VITE_API_BASE_URL = 'not a URL';
  assert.equal(getApiBaseUrl({ storage, env }), '');
  assert.equal(getApiBaseUrl({ storage: null, env: {} }), '');
});

test('setting or clearing a different server persists the override and clears the session token', () => {
  const storage = makeStorage();
  storage.setItem(SESSION_TOKEN_STORAGE_KEY, 'default-session');
  assert.deepEqual(setStoredServerUrl(`${LAN_URL}/`, storage), { ok: true, value: LAN_URL });
  assert.equal(storage.getItem(SERVER_URL_STORAGE_KEY), LAN_URL);
  assert.equal(storage.getItem(SESSION_TOKEN_STORAGE_KEY), null);

  storage.setItem(SESSION_TOKEN_STORAGE_KEY, 'lan-session');
  assert.equal(setStoredServerUrl(`${LAN_URL}///`, storage).ok, true);
  assert.equal(storage.getItem(SESSION_TOKEN_STORAGE_KEY), 'lan-session');
  assert.deepEqual(setStoredServerUrl(BUILD_URL, storage), { ok: true, value: BUILD_URL });
  assert.equal(storage.getItem(SERVER_URL_STORAGE_KEY), BUILD_URL);
  assert.equal(storage.getItem(SESSION_TOKEN_STORAGE_KEY), null);

  storage.setItem(SESSION_TOKEN_STORAGE_KEY, 'build-session');
  assert.deepEqual(clearStoredServerUrl(storage), { ok: true, value: '' });
  assert.equal(storage.getItem(SERVER_URL_STORAGE_KEY), null);
  assert.equal(storage.getItem(SESSION_TOKEN_STORAGE_KEY), null);
  assert.equal(getApiBaseUrl({ storage, env: { VITE_API_BASE_URL: LAN_URL } }), LAN_URL);
});

test('setStoredServerUrl leaves the override and token intact after a validation error', () => {
  const storage = makeStorage();
  storage.setItem(SERVER_URL_STORAGE_KEY, LAN_URL);
  storage.setItem(SESSION_TOKEN_STORAGE_KEY, 'lan-session');

  assert.equal(setStoredServerUrl('tilapiers.local', storage).ok, false);
  assert.equal(storage.getItem(SERVER_URL_STORAGE_KEY), LAN_URL);
  assert.equal(storage.getItem(SESSION_TOKEN_STORAGE_KEY), 'lan-session');
});

test('blocked storage falls back to the build default and returns errors on writes', () => {
  const blocked = () => { throw new Error('Storage is unavailable'); };
  const storage = { getItem: blocked, setItem: blocked, removeItem: blocked };
  const env = { VITE_API_BASE_URL: BUILD_URL };

  assert.equal(getApiBaseUrl({ storage, env }), BUILD_URL);
  assert.equal(setStoredServerUrl(LAN_URL, storage).ok, false);
  assert.equal(clearStoredServerUrl(storage).ok, false);
});

test('a failed token removal cannot pair a new server with the old session', () => {
  const storage = makeStorage();
  storage.setItem(SERVER_URL_STORAGE_KEY, LAN_URL);
  storage.setItem(SESSION_TOKEN_STORAGE_KEY, 'lan-session');
  const removeItem = storage.removeItem;
  storage.removeItem = (key) => {
    if (key === SESSION_TOKEN_STORAGE_KEY) throw new Error('Unable to remove session token');
    removeItem(key);
  };

  assert.equal(setStoredServerUrl(BUILD_URL, storage).ok, false);
  assert.equal(getApiBaseUrl({ storage, env: {} }), LAN_URL);
  assert.equal(storage.getItem(SESSION_TOKEN_STORAGE_KEY), 'lan-session');
});

test('resolveApiUrl joins API paths in same-origin mode and under a LAN base path', () => {
  for (const path of ['api/system?mode=test', '/api/system?mode=test']) {
    assert.equal(resolveApiUrl(path, ''), '/api/system?mode=test');
    assert.equal(resolveApiUrl(path, `${BUILD_URL}/`), `${BUILD_URL}/api/system?mode=test`);
  }
});

test('resolveApiUrl rejects protocol-relative, absolute and other scheme paths', () => {
  for (const base of ['', BUILD_URL]) {
    for (const path of ['//example.test/api', 'http://example.test/api', 'https://example.test/api', 'data:text/plain,example']) {
      assert.throws(() => resolveApiUrl(path, base), /relative path/);
    }
  }
});
