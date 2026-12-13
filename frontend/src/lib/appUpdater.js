/**
 * Self-hosted, offline-safe app updates for the Android build.
 *
 * Source of truth: `version.json` attached to the latest GitHub Release of
 * Jomesly/Aqua_Scan_MOBILE. Two update kinds:
 *   - "ota":    a new web bundle (zip) applied in place by @capgo/capacitor-updater,
 *               which verifies its SHA-256 natively and rolls back if the new bundle
 *               never calls notifyAppReady().
 *   - "native": the release needs a newer APK (minNativeVersion > installed build);
 *               the verified GitHub Release APK URL is opened in the system browser
 *               for an in-place upgrade (same signing key, so SQLite data is kept).
 *
 * Everything here fails closed and silently: offline, desktop web, timeouts and
 * malformed manifests all mean "no update", never an error dialog on launch.
 *
 * Trust boundary / accepted risks:
 *   - version.json itself is not signed. Its first hop is pinned to github.com over TLS;
 *     GitHub then redirects to its asset CDN, which the native HTTP stack follows without
 *     a host check we control. The manifest contents are strictly validated either way.
 *   - Asset URLs inside it must equal this repository's release-download URL, and the OTA
 *     bundle must match the manifest SHA-256 (enforced natively by the updater), so a
 *     tampered redirect or CDN cannot swap the bundle bytes. The APK is handed to the system
 *     browser; Android's signature check on install guards the in-place upgrade.
 *   - None of this protects against a compromised GitHub account (keep 2FA on).
 */

/* global __APP_VERSION__ */

import { App } from '@capacitor/app';
import { CapacitorHttp } from '@capacitor/core';
import { CapacitorUpdater } from '@capgo/capacitor-updater';
import { isNativePlatform } from './mobile.js';

export const REPO_PATH = '/Jomesly/Aqua_Scan_MOBILE';
export const MANIFEST_URL = `https://github.com${REPO_PATH}/releases/latest/download/version.json`;
export const DISMISS_KEY = 'aquascan.update.dismissed';
export const CHECK_TIMEOUT_MS = 5000;
export const MAX_NOTES_LENGTH = 2000;
export const MAX_MANIFEST_BYTES = 16 * 1024;
const MAX_VERSION_CODE = 2_100_000_000; // Android's versionCode ceiling

const SEMVER_RE = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const SHA256_RE = /^[0-9a-f]{64}$/i;
const BUILD_RE = /^[1-9]\d{0,9}$/;

/** Byte length of a string as UTF-8. */
function utf8Length(text) {
  return typeof TextEncoder === 'function' ? new TextEncoder().encode(text).length : text.length * 3;
}

/** Android versionCode from App.getInfo().build: a whole decimal string or integer, else null. */
export function parseBuild(value) {
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string' || !BUILD_RE.test(text)) return null;
  const n = Number(text);
  return n <= MAX_VERSION_CODE ? n : null;
}

/** Strict MAJOR.MINOR.PATCH (no pre-release, build metadata or leading zeros) → [major, minor, patch] or null. */
export function parseSemver(value) {
  if (typeof value !== 'string') return null;
  const m = SEMVER_RE.exec(value);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** -1, 0 or 1. Throws TypeError when either side is not strict semver. */
export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) throw new TypeError('Invalid semantic version');
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

export function isSha256(value) {
  return typeof value === 'string' && SHA256_RE.test(value);
}

/** The only URL a release asset may have: this repository's release-download path, exact file name. */
export function expectedAssetUrl(kind, version) {
  if (!parseSemver(version)) return null;
  if (kind === 'bundle') return `https://github.com${REPO_PATH}/releases/download/v${version}/bundle-v${version}.zip`;
  if (kind === 'apk') return `https://github.com${REPO_PATH}/releases/download/v${version}/aquascan-v${version}.apk`;
  return null;
}

/**
 * Exact-match allowlist. Comparing against the one URL we would build ourselves rejects
 * other schemes, hosts (incl. look-alikes, userinfo, ports), repositories, query strings,
 * fragments, encoded or literal path traversal, and version/file-name mismatches.
 */
export function isAllowedAssetUrl(url, version, kind) {
  const expected = expectedAssetUrl(kind, version);
  if (!expected || typeof url !== 'string' || url !== expected) return false;
  try {
    const u = new URL(url);
    return u.href === expected && u.protocol === 'https:' && u.hostname === 'github.com' && !u.port
      && !u.username && !u.password && !u.search && !u.hash;
  } catch {
    return false;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isCode(value) {
  return Number.isInteger(value) && value >= 1 && value <= MAX_VERSION_CODE;
}

function validateAsset(asset, kind, version) {
  if (!isPlainObject(asset)) return `${kind} must be an object`;
  if (!isAllowedAssetUrl(asset.url, version, kind)) return `${kind}.url is not an allowed release URL`;
  if (!isSha256(asset.sha256)) return `${kind}.sha256 must be 64 hex characters`;
  return null;
}

/**
 * Validates a parsed (or raw JSON string) version.json.
 * → { ok: true, manifest } with a normalised copy, or { ok: false, reason }.
 */
export function validateManifest(input) {
  let raw = input;
  if (typeof raw === 'string') {
    if (utf8Length(raw) > MAX_MANIFEST_BYTES) return { ok: false, reason: 'manifest too large' };
    try { raw = JSON.parse(raw); } catch { return { ok: false, reason: 'manifest is not valid JSON' }; }
  } else if (raw !== null && typeof raw === 'object') {
    // The native HTTP layer may already have parsed a JSON content type: apply the same limit.
    let size;
    try { size = utf8Length(JSON.stringify(raw)); } catch { return { ok: false, reason: 'manifest is not serialisable' }; }
    if (size > MAX_MANIFEST_BYTES) return { ok: false, reason: 'manifest too large' };
  }
  if (!isPlainObject(raw)) return { ok: false, reason: 'manifest must be an object' };

  const { version, versionCode, minNativeVersion, notes = '', bundle, apk } = raw;
  if (!parseSemver(version)) return { ok: false, reason: 'version must be MAJOR.MINOR.PATCH' };
  if (!isCode(versionCode)) return { ok: false, reason: 'versionCode must be a positive integer' };
  if (!isCode(minNativeVersion) || minNativeVersion > versionCode) {
    return { ok: false, reason: 'minNativeVersion must be a positive integer no greater than versionCode' };
  }
  if (typeof notes !== 'string' || notes.length > MAX_NOTES_LENGTH) {
    return { ok: false, reason: `notes must be a string of at most ${MAX_NOTES_LENGTH} characters` };
  }
  const bundleError = validateAsset(bundle, 'bundle', version);
  if (bundleError) return { ok: false, reason: bundleError };
  if (apk !== undefined && apk !== null) {
    const apkError = validateAsset(apk, 'apk', version);
    if (apkError) return { ok: false, reason: apkError };
  }

  return {
    ok: true,
    manifest: {
      version,
      versionCode,
      minNativeVersion,
      notes,
      bundle: { url: bundle.url, sha256: bundle.sha256.toLowerCase() },
      apk: apk ? { url: apk.url, sha256: apk.sha256.toLowerCase() } : null,
    },
  };
}

/**
 * 'none' | 'ota' | 'native' for a validated manifest.
 * A version dismissed with "Later" is skipped by the automatic check only.
 */
export function decideUpdate(manifest, { currentVersion, currentBuild, dismissedVersion = null, manual = false }) {
  if (!manifest || !parseSemver(manifest.version) || !parseSemver(currentVersion) || !Number.isInteger(currentBuild)) {
    return 'none';
  }
  if (compareSemver(manifest.version, currentVersion) <= 0) return 'none';
  if (!manual && dismissedVersion === manifest.version) return 'none';
  if (manifest.minNativeVersion > currentBuild) return manifest.apk ? 'native' : 'none';
  return 'ota';
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function defaultStorage() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

function defaultIsOnline() {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

function defaultCurrentVersion() {
  return typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0';
}

function defaultOpenUrl(url) {
  // Capacitor hands navigation to a non-app host to the system browser (ACTION_VIEW).
  window.location.href = url;
}

/**
 * Factory with injectable dependencies (tests pass fakes; the app uses the defaults).
 */
export function createAppUpdater({
  isNative = isNativePlatform,
  http = CapacitorHttp,
  updater = CapacitorUpdater,
  getAppInfo = () => App.getInfo(),
  storage = defaultStorage(),
  isOnline = defaultIsOnline,
  currentVersion = defaultCurrentVersion(),
  openUrl = defaultOpenUrl,
  manifestUrl = MANIFEST_URL,
  timeoutMs = CHECK_TIMEOUT_MS,
} = {}) {
  const readDismissed = () => {
    try { return storage?.getItem(DISMISS_KEY) ?? null; } catch { return null; }
  };

  async function installedInfo() {
    let build = null;
    if (isNative()) {
      try {
        const info = await withTimeout(Promise.resolve().then(() => getAppInfo()), timeoutMs);
        build = parseBuild(info?.build);
      } catch {
        build = null;
      }
    }
    return { version: currentVersion, build };
  }

  let inFlight = null;
  /**
   * → { status: 'unsupported' | 'offline' | 'error' | 'none' | 'ota' | 'native', manifest?, installed?, reason? }
   * Never throws.
   */
  function check({ manual = false } = {}) {
    if (!isNative()) return Promise.resolve({ status: 'unsupported' });
    if (!isOnline()) return Promise.resolve({ status: 'offline' });
    // One request at a time; a manual check while the automatic one runs gets its own pass
    // afterwards so "Later" never hides a version the user explicitly asked about.
    const run = () => runCheck(manual);
    const next = inFlight ? inFlight.then(run, run) : run();
    const tracked = next.finally(() => { if (inFlight === tracked) inFlight = null; });
    inFlight = tracked;
    return tracked;
  }

  async function runCheck(manual) {
    try {
      const installed = await installedInfo();
      if (!installed.build) return { status: 'error', reason: 'unknown installed build' };
      const res = await withTimeout(
        http.get({
          url: manifestUrl,
          headers: { Accept: 'application/json' },
          responseType: 'text',
          connectTimeout: timeoutMs,
          readTimeout: timeoutMs,
        }),
        timeoutMs,
      );
      if (!res || res.status !== 200) return { status: 'error', reason: `HTTP ${res?.status ?? 'no response'}` };
      const result = validateManifest(res.data);
      if (!result.ok) return { status: 'error', reason: result.reason };
      const status = decideUpdate(result.manifest, {
        currentVersion: installed.version,
        currentBuild: installed.build,
        dismissedVersion: readDismissed(),
        manual,
      });
      if (status === 'none') {
        const { manifest } = result;
        const stranded = !manifest.apk && manifest.minNativeVersion > installed.build
          && compareSemver(manifest.version, installed.version) > 0;
        // Never report "up to date" to a phone that needs an APK the release does not carry.
        return stranded ? { status: 'error', reason: 'native update required but no APK published', installed } : { status, installed };
      }
      return { status, manifest: result.manifest, installed };
    } catch (e) {
      return { status: 'error', reason: e?.message === 'timeout' ? 'timeout' : 'request failed' };
    }
  }

  /** "Later": suppress the automatic prompt for this version only. */
  function dismiss(version) {
    if (!parseSemver(version)) return;
    try { storage?.setItem(DISMISS_KEY, version); } catch { /* storage unavailable */ }
  }

  /** Download, verify and switch to an OTA bundle. The plugin reloads the WebView on success. */
  async function applyOta(manifest) {
    const { version, bundle } = manifest ?? {};
    if (!isAllowedAssetUrl(bundle?.url, version, 'bundle') || !isSha256(bundle?.sha256)) {
      throw new Error('Refusing an update that failed validation.');
    }
    const info = await updater.download({ url: bundle.url, version, checksum: bundle.sha256 });
    if (!info?.id) throw new Error('The update could not be downloaded.');
    if (info.checksum && info.checksum.toLowerCase() !== bundle.sha256.toLowerCase()) {
      throw new Error('The downloaded update did not match its checksum.');
    }
    await updater.set({ id: info.id });
  }

  /** Open the pinned GitHub Release APK in the system browser. */
  function openApkDownload(manifest) {
    const { version, apk } = manifest ?? {};
    if (!isAllowedAssetUrl(apk?.url, version, 'apk') || !isSha256(apk?.sha256)) {
      throw new Error('Refusing a download link that failed validation.');
    }
    openUrl(apk.url);
  }

  return { check, dismiss, applyOta, openApkDownload, installedInfo };
}

let sharedUpdater = null;
/** Lazily created app-wide instance. */
export function getAppUpdater() {
  sharedUpdater ??= createAppUpdater();
  return sharedUpdater;
}

/**
 * Must run early on every native start: confirms the current bundle booted so the
 * plugin does not roll it back after appReadyTimeout.
 */
export function notifyAppReady({ isNative = isNativePlatform, updater = CapacitorUpdater } = {}) {
  if (!isNative()) return;
  Promise.resolve()
    .then(() => updater.notifyAppReady())
    .catch(() => { /* builtin bundle or plugin unavailable: nothing to confirm */ });
}
