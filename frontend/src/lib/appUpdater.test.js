import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import {
  compareSemver, createAppUpdater, decideUpdate, DISMISS_KEY, expectedAssetUrl,
  isAllowedAssetUrl, isSha256, MANIFEST_URL, MAX_MANIFEST_BYTES, notifyAppReady,
  parseSemver, validateManifest,
} from './appUpdater.js';

const version = '1.10.0';
const bundleUrl = 'https://github.com/Jomesly/Aqua_Scan_MOBILE/releases/download/v1.10.0/bundle-v1.10.0.zip';
const apkUrl = 'https://github.com/Jomesly/Aqua_Scan_MOBILE/releases/download/v1.10.0/aquascan-v1.10.0.apk';
const bundleHash = 'ab'.repeat(32);
const apkHash = 'cd'.repeat(32);
const manifest = {
  version,
  versionCode: 12,
  minNativeVersion: 10,
  notes: 'Improved offline screening.',
  bundle: { url: bundleUrl, sha256: bundleHash },
  apk: { url: apkUrl, sha256: apkHash },
};

function makeUpdater(overrides = {}) {
  return createAppUpdater({
    isNative: () => true,
    isOnline: () => true,
    currentVersion: '1.9.9',
    getAppInfo: async () => ({ build: '10' }),
    http: { get: async () => ({ status: 200, data: JSON.stringify(manifest) }) },
    storage: null,
    ...overrides,
  });
}

test('semver compares numeric components in major, minor, patch order', () => {
  assert.deepEqual(parseSemver('0.10.2'), [0, 10, 2]);
  assert.equal(compareSemver('2.0.0', '1.99.99'), 1);
  assert.equal(compareSemver('1.10.0', '1.9.9'), 1);
  assert.equal(compareSemver('1.10.0', '1.10.1'), -1);
  assert.equal(compareSemver('1.10.0', '1.10.0'), 0);
});

test('semver rejects malformed versions on either side of a comparison', () => {
  for (const invalid of ['01.0.0', '1.00.0', '1.0.01', '1.0.0-rc.1', '1.0.0+build', 'v1.0.0', '1.0', 1, null, {}, undefined]) {
    const label = String(invalid);
    assert.equal(parseSemver(invalid), null, label);
    assert.throws(() => compareSemver(invalid, version), TypeError, label);
    assert.throws(() => compareSemver(version, invalid), TypeError, label);
  }
});

test('release asset URLs match the exact repository, version, and kind', () => {
  assert.equal(expectedAssetUrl('bundle', version), bundleUrl);
  assert.equal(expectedAssetUrl('apk', version), apkUrl);
  assert.equal(expectedAssetUrl('bundle', 'v1.10.0'), null);
  assert.equal(expectedAssetUrl('unknown', version), null);
  assert.equal(isAllowedAssetUrl(bundleUrl, version, 'bundle'), true);
  assert.equal(isAllowedAssetUrl(apkUrl, version, 'apk'), true);
  assert.equal(isAllowedAssetUrl(apkUrl, version, 'bundle'), false);
  assert.equal(isAllowedAssetUrl(bundleUrl, '1.10.1', 'bundle'), false);
});

test('release asset allowlist rejects noncanonical URLs', () => {
  const invalid = {
    'insecure scheme': bundleUrl.replace('https:', 'http:'),
    'other host': bundleUrl.replace('github.com', 'example.invalid'),
    'lookalike host': bundleUrl.replace('github.com', 'github.com.evil.com'),
    'host as path component': bundleUrl.replace('github.com', 'evil.com/github.com'),
    userinfo: bundleUrl.replace('github.com', 'x@github.com'),
    'explicit default port': bundleUrl.replace('github.com', 'github.com:443'),
    'uppercase host': bundleUrl.replace('github.com', 'GITHUB.COM'),
    'other owner': bundleUrl.replace('Jomesly', 'OtherOwner'),
    'other repository': bundleUrl.replace('Aqua_Scan_MOBILE', 'OtherRepo'),
    'literal parent segment': bundleUrl.replace('/releases/', '/extra/../releases/'),
    'encoded parent segment': bundleUrl.replace('/releases/', '/extra/%2e%2e/releases/'),
    'encoded path separator': bundleUrl.replace('/releases/', '/extra%2F..%2Freleases/'),
    backslash: bundleUrl.replace('/releases/', '\\releases/'),
    query: `${bundleUrl}?download=1`,
    fragment: `${bundleUrl}#asset`,
    'trailing slash': `${bundleUrl}/`,
    'incorrect filename': bundleUrl.replace('bundle-v1.10.0.zip', 'other.zip'),
    'incorrect filename version': bundleUrl.replace('bundle-v1.10.0.zip', 'bundle-v1.10.1.zip'),
  };
  for (const [label, url] of Object.entries(invalid)) {
    assert.equal(isAllowedAssetUrl(url, version, 'bundle'), false, label);
  }
});

test('SHA-256 expects exactly 64 hexadecimal characters', () => {
  assert.equal(isSha256(bundleHash), true);
  assert.equal(isSha256(bundleHash.toUpperCase()), true);
  for (const invalid of [bundleHash.slice(1), `${bundleHash}a`, `g${bundleHash.slice(1)}`, 123, null, undefined]) {
    assert.equal(isSha256(invalid), false, String(invalid));
  }
});

test('manifest validation accepts objects and JSON text and normalizes both checksums', () => {
  const uppercase = {
    ...manifest,
    bundle: { url: bundleUrl, sha256: bundleHash.toUpperCase() },
    apk: { url: apkUrl, sha256: apkHash.toUpperCase() },
  };
  assert.deepEqual(validateManifest(uppercase), { ok: true, manifest });
  assert.deepEqual(validateManifest(JSON.stringify(uppercase)), { ok: true, manifest });
});

test('manifest validation rejects invalid payloads and fields', () => {
  const invalid = {
    'malformed JSON': '{',
    array: [],
    null: null,
    'oversized JSON text': JSON.stringify(manifest).padEnd(MAX_MANIFEST_BYTES + 1),
    'fractional versionCode': { ...manifest, versionCode: 12.5 },
    'zero versionCode': { ...manifest, versionCode: 0 },
    'negative versionCode': { ...manifest, versionCode: -1 },
    'minimum native build exceeds versionCode': { ...manifest, minNativeVersion: 13 },
    'non-string notes': { ...manifest, notes: 123 },
    'oversized notes': { ...manifest, notes: 'x'.repeat(2001) },
    'missing bundle': { ...manifest, bundle: undefined },
    'missing bundle checksum': { ...manifest, bundle: { url: bundleUrl } },
    'invalid APK URL': { ...manifest, apk: { url: bundleUrl, sha256: apkHash } },
    'invalid APK checksum': { ...manifest, apk: { url: apkUrl, sha256: 'bad' } },
  };
  for (const [label, input] of Object.entries(invalid)) {
    const result = validateManifest(input);
    assert.equal(result.ok, false, label);
    assert.ok(result.reason, label);
  }
});

test('manifest validation permits an omitted APK', () => {
  const { version, versionCode, minNativeVersion, notes, bundle } = manifest;
  const input = { version, versionCode, minNativeVersion, notes, bundle };
  assert.deepEqual(validateManifest(input), { ok: true, manifest: { ...input, apk: null } });
});

test('update decisions respect version, minimum native build, and APK availability', () => {
  const installed = { currentVersion: '1.9.9', currentBuild: 10 };
  assert.equal(decideUpdate(manifest, { ...installed, currentVersion: '2.0.0' }), 'none');
  assert.equal(decideUpdate(manifest, { ...installed, currentVersion: version }), 'none');
  assert.equal(decideUpdate(manifest, installed), 'ota');
  assert.equal(decideUpdate(manifest, { ...installed, currentBuild: 11 }), 'ota');
  assert.equal(decideUpdate(manifest, { ...installed, currentBuild: 9 }), 'native');
  assert.equal(decideUpdate({ ...manifest, apk: null }, { ...installed, currentBuild: 9 }), 'none');
});

test('only an automatic check suppresses the dismissed version', () => {
  const installed = { currentVersion: '1.9.9', currentBuild: 10, dismissedVersion: version };
  assert.equal(decideUpdate(manifest, installed), 'none');
  assert.equal(decideUpdate(manifest, { ...installed, manual: true }), 'ota');
  assert.equal(decideUpdate(manifest, { ...installed, dismissedVersion: '1.9.8' }), 'ota');
});

test('web and offline checks return without sending HTTP requests', async (t) => {
  const http = { get: t.mock.fn() };
  assert.deepEqual(await makeUpdater({ http, isNative: () => false }).check(), { status: 'unsupported' });
  assert.deepEqual(await makeUpdater({ http, isOnline: () => false }).check(), { status: 'offline' });
  assert.equal(http.get.mock.callCount(), 0);
});

test('an unresponsive manifest request times out', { timeout: 1000 }, async (t) => {
  const get = t.mock.fn(() => new Promise(() => {}));
  const result = await makeUpdater({ http: { get }, timeoutMs: 5 }).check();
  assert.deepEqual(result, { status: 'error', reason: 'timeout' });
  assert.equal(get.mock.callCount(), 1);
});

test('HTTP failures and malformed manifests return error statuses', async () => {
  const responses = [
    async () => ({ status: 404, data: JSON.stringify(manifest) }),
    async () => ({ status: 200, data: '{' }),
    async () => { throw new Error('HTTP transport unavailable'); },
  ];
  for (const get of responses) {
    assert.equal((await makeUpdater({ http: { get } }).check()).status, 'error');
  }
});

test('unknown installed builds return an error without requesting the manifest', async (t) => {
  const get = t.mock.fn();
  const appInfoProviders = [
    async () => { throw new Error('Native app info unavailable'); },
    async () => ({ build: 'unknown' }),
  ];
  for (const getAppInfo of appInfoProviders) {
    assert.equal((await makeUpdater({ getAppInfo, http: { get } }).check()).status, 'error');
  }
  assert.equal(get.mock.callCount(), 0);
});

// Regression: parseInt currently accepts a numeric prefix in a malformed native build.
test('a malformed installed build with a numeric prefix returns an error', async () => {
  const app = makeUpdater({ getAppInfo: async () => ({ build: '10-invalid' }) });
  assert.equal((await app.check()).status, 'error');
});

test('a successful check uses the default manifest URL and returns the OTA or APK offer', async (t) => {
  const get = t.mock.fn(async () => ({ status: 200, data: JSON.stringify(manifest) }));
  for (const [build, status] of [[10, 'ota'], [9, 'native']]) {
    const app = makeUpdater({ http: { get }, getAppInfo: async () => ({ build: String(build) }) });
    assert.deepEqual(await app.check(), { status, manifest, installed: { version: '1.9.9', build } });
  }
  assert.deepEqual(get.mock.calls.map(({ arguments: [request] }) => request.url), [MANIFEST_URL, MANIFEST_URL]);
  assert.equal(MANIFEST_URL, 'https://github.com/Jomesly/Aqua_Scan_MOBILE/releases/latest/download/version.json');
});

test('dismiss writes only a valid version and manual checks still offer it', async (t) => {
  const entries = new Map();
  const storage = { getItem: (key) => entries.get(key), setItem: t.mock.fn((key, value) => entries.set(key, value)) };
  const app = makeUpdater({ storage });
  app.dismiss('v1.10.0');
  app.dismiss(null);
  app.dismiss(version);
  assert.deepEqual(storage.setItem.mock.calls.map((call) => call.arguments), [[DISMISS_KEY, version]]);
  assert.equal((await app.check()).status, 'none');
  assert.equal((await app.check({ manual: true })).status, 'ota');
});

test('unavailable storage cannot throw from dismiss or suppress a check', async () => {
  const unavailable = () => { throw new Error('Storage unavailable'); };
  const app = makeUpdater({ storage: { getItem: unavailable, setItem: unavailable } });
  assert.doesNotThrow(() => app.dismiss(version));
  assert.equal((await app.check()).status, 'ota');
});

test('applyOta downloads with the pinned URL and checksum before activating the returned ID', async (t) => {
  const { promise, resolve } = Promise.withResolvers();
  const updater = { download: t.mock.fn(() => promise), set: t.mock.fn(async () => {}) };
  const applying = makeUpdater({ updater }).applyOta(manifest);
  assert.equal(updater.download.mock.callCount(), 1);
  assert.deepEqual(updater.download.mock.calls[0].arguments, [{ url: bundleUrl, version, checksum: bundleHash }]);
  assert.equal(updater.set.mock.callCount(), 0);
  resolve({ id: 'downloaded-bundle', checksum: bundleHash.toUpperCase() });
  await applying;
  assert.equal(updater.set.mock.callCount(), 1);
  assert.deepEqual(updater.set.mock.calls[0].arguments, [{ id: 'downloaded-bundle' }]);
});

test('applyOta rejects a tampered URL or checksum before calling the native downloader', async (t) => {
  const updater = { download: t.mock.fn(), set: t.mock.fn() };
  const app = makeUpdater({ updater });
  await assert.rejects(app.applyOta({ ...manifest, bundle: { ...manifest.bundle, url: apkUrl } }), /failed validation/i);
  await assert.rejects(app.applyOta({ ...manifest, bundle: { ...manifest.bundle, sha256: 'bad' } }), /failed validation/i);
  assert.equal(updater.download.mock.callCount(), 0);
  assert.equal(updater.set.mock.callCount(), 0);
});

test('applyOta never activates a download with no ID or a checksum mismatch', async (t) => {
  const set = t.mock.fn();
  const missingId = makeUpdater({ updater: { download: async () => ({ checksum: bundleHash }), set } });
  const mismatch = makeUpdater({ updater: { download: async () => ({ id: 'downloaded-bundle', checksum: apkHash }), set } });
  await assert.rejects(missingId.applyOta(manifest), /could not be downloaded/i);
  await assert.rejects(mismatch.applyOta(manifest), /did not match its checksum/i);
  assert.equal(set.mock.callCount(), 0);
});

test('openApkDownload opens only the validated APK URL', (t) => {
  const openUrl = t.mock.fn();
  const app = makeUpdater({ openUrl });
  app.openApkDownload(manifest);
  assert.throws(() => app.openApkDownload({ ...manifest, apk: { ...manifest.apk, url: bundleUrl } }), /failed validation/i);
  assert.deepEqual(openUrl.mock.calls.map((call) => call.arguments), [[apkUrl]]);
});

test('notifyAppReady skips the native plugin on web', async (t) => {
  const updater = { notifyAppReady: t.mock.fn() };
  notifyAppReady({ isNative: () => false, updater });
  await setImmediate();
  assert.equal(updater.notifyAppReady.mock.callCount(), 0);
});

test('notifyAppReady calls the native plugin and handles a rejected acknowledgment', async (t) => {
  const updater = { notifyAppReady: t.mock.fn(async () => { throw new Error('Plugin unavailable'); }) };
  assert.doesNotThrow(() => notifyAppReady({ isNative: () => true, updater }));
  await setImmediate(); // node:test fails the test if the rejection escapes on this turn.
  assert.equal(updater.notifyAppReady.mock.callCount(), 1);
});
