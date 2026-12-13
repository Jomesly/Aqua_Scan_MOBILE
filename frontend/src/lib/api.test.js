import assert from 'node:assert/strict';
import test, { afterEach, beforeEach, mock } from 'node:test';
import { ApiError, api, fetchApiBlob, probeServerConnection } from './api.js';
import { SERVER_URL_STORAGE_KEY, SESSION_TOKEN_STORAGE_KEY } from './serverConfig.js';

const SERVER_URL = 'http://192.168.1.50:8000/tilapiers';
const TOKEN = 'test-session-token';
const USER = { id: 1, username: 'caretaker' };
const SYSTEM = {
  demo: false,
  screener: { name: 'test-screener', available: true, error: null, classes: [], path: null },
  segmentation: 'yolo-seg',
  demo_accounts: [],
};

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
let storage;
let fetchStub;

beforeEach(() => {
  const values = new Map();
  storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  fetchStub = mock.method(globalThis, 'fetch', async () => {
    throw new Error('Unexpected fetch call');
  });
});

afterEach(() => {
  mock.restoreAll();
  if (originalStorage) {
    Object.defineProperty(globalThis, 'localStorage', originalStorage);
  } else {
    delete globalThis.localStorage;
  }
});

for (const { mode, baseUrl, credentials, authorization, savedToken } of [
  { mode: 'cross-origin', baseUrl: SERVER_URL, credentials: 'omit', authorization: `Bearer ${TOKEN}`, savedToken: TOKEN },
  { mode: 'same-origin', baseUrl: '', credentials: 'same-origin', authorization: null, savedToken: null },
]) {
  test(`POST /api/auth/login handles the session token in ${mode} mode`, async () => {
    if (baseUrl) storage.setItem(SERVER_URL_STORAGE_KEY, baseUrl);
    fetchStub.mock.mockImplementation(async () => Response.json(USER, {
      headers: { 'X-Session-Token': TOKEN },
    }));
    const body = { username: USER.username, password: 'test-password' };

    assert.deepEqual(await api.post('/api/auth/login', body), USER);
    assert.equal(storage.getItem(SESSION_TOKEN_STORAGE_KEY), savedToken);
    assert.equal(fetchStub.mock.callCount(), 1);
    const [url, init] = fetchStub.mock.calls[0].arguments;
    assert.equal(url, `${baseUrl}/api/auth/login`);
    assert.equal(init.method, 'POST');
    assert.deepEqual(JSON.parse(init.body), body);
  });

  test(`GET /api/auth/me sends ${mode} credentials`, async () => {
    if (baseUrl) storage.setItem(SERVER_URL_STORAGE_KEY, baseUrl);
    storage.setItem(SESSION_TOKEN_STORAGE_KEY, TOKEN);
    fetchStub.mock.mockImplementation(async () => Response.json(USER));

    assert.deepEqual(await api.get('/api/auth/me'), USER);
    assert.equal(fetchStub.mock.callCount(), 1);
    const [url, init] = fetchStub.mock.calls[0].arguments;
    assert.equal(url, `${baseUrl}/api/auth/me`);
    assert.equal(init.method, 'GET');
    assert.equal(init.credentials, credentials);
    assert.equal(new Headers(init.headers).get('Authorization'), authorization);
  });
}

test('POST /api/auth/logout clears the stored session token', async () => {
  storage.setItem(SERVER_URL_STORAGE_KEY, SERVER_URL);
  storage.setItem(SESSION_TOKEN_STORAGE_KEY, TOKEN);
  fetchStub.mock.mockImplementation(async () => Response.json({ ok: true }));

  assert.deepEqual(await api.post('/api/auth/logout'), { ok: true });
  assert.equal(storage.getItem(SESSION_TOKEN_STORAGE_KEY), null);
});

test('POST /api/auth/logout clears the stored session token when offline', async () => {
  storage.setItem(SERVER_URL_STORAGE_KEY, SERVER_URL);
  storage.setItem(SESSION_TOKEN_STORAGE_KEY, TOKEN);
  fetchStub.mock.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });

  await assert.rejects(api.post('/api/auth/logout'), (error) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 0);
    return true;
  });
  assert.equal(fetchStub.mock.callCount(), 1);
  assert.equal(storage.getItem(SESSION_TOKEN_STORAGE_KEY), null);
});

test('a 401 from GET /api/auth/me clears the stored session token', async () => {
  storage.setItem(SERVER_URL_STORAGE_KEY, SERVER_URL);
  storage.setItem(SESSION_TOKEN_STORAGE_KEY, TOKEN);
  fetchStub.mock.mockImplementation(async () => Response.json({ detail: 'Login required.' }, { status: 401 }));

  await assert.rejects(api.get('/api/auth/me'), { status: 401, message: 'Login required.' });
  assert.equal(storage.getItem(SESSION_TOKEN_STORAGE_KEY), null);
});

test('a cross-origin 401 from fetchApiBlob clears the stored session token', async () => {
  storage.setItem(SERVER_URL_STORAGE_KEY, SERVER_URL);
  storage.setItem(SESSION_TOKEN_STORAGE_KEY, TOKEN);
  fetchStub.mock.mockImplementation(async () => new Response(null, { status: 401 }));

  await assert.rejects(fetchApiBlob('/api/photo.jpg'), (error) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 401);
    return true;
  });
  assert.equal(storage.getItem(SESSION_TOKEN_STORAGE_KEY), null);
});

test('probeServerConnection returns the Tilapiers system response', async () => {
  fetchStub.mock.mockImplementation(async () => Response.json(SYSTEM));

  assert.deepEqual(await probeServerConnection(`${SERVER_URL}/`), SYSTEM);
  assert.equal(fetchStub.mock.callCount(), 1);
  const [url, init] = fetchStub.mock.calls[0].arguments;
  assert.equal(url, `${SERVER_URL}/api/system`);
  assert.equal(init.method, 'GET');
  assert.equal(init.credentials, 'omit');
});

test('probeServerConnection rejects non-Tilapiers JSON', async () => {
  fetchStub.mock.mockImplementation(async () => Response.json({ status: 'ok' }));

  await assert.rejects(probeServerConnection(SERVER_URL), {
    status: 0,
    message: /does not look like a Tilapiers API/,
  });
});

test('probeServerConnection rejects an HTTP error response', async () => {
  fetchStub.mock.mockImplementation(async () => Response.json(SYSTEM, { status: 503 }));

  await assert.rejects(probeServerConnection(SERVER_URL), { status: 503, message: /HTTP 503/ });
});

test('probeServerConnection reports a network failure as an ApiError', async () => {
  fetchStub.mock.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });

  await assert.rejects(probeServerConnection(SERVER_URL), (error) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 0);
    assert.ok(error.message.includes(`Cannot reach server at ${SERVER_URL}`));
    return true;
  });
});

test('probeServerConnection rejects an invalid URL before fetching', async () => {
  await assert.rejects(probeServerConnection('tilapiers.local'), { status: 0, message: /must start with http/ });
  assert.equal(fetchStub.mock.callCount(), 0);
});
