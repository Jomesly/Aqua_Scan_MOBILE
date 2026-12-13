/**
 * Centralized API base URL and cross-origin session token configuration.
 *
 * Resolution priority for API base URL:
 *   1. Runtime override in localStorage (`aquascan.serverUrl`)
 *   2. Build-time default from `VITE_API_BASE_URL`
 *   3. Empty string `""` (relative same-origin web behavior)
 */

export const SERVER_URL_STORAGE_KEY = 'aquascan.serverUrl';
export const SESSION_TOKEN_STORAGE_KEY = 'aquascan.sessionToken';

const SCHEME_RE = /^https?:\/\//i;

function hasControlOrSpace(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

function hasParentDirSegment(rawUrl) {
  const afterScheme = rawUrl.replace(SCHEME_RE, '');
  const slashIdx = afterScheme.indexOf('/');
  if (slashIdx === -1) return false;
  const rawPath = afterScheme.slice(slashIdx);
  for (const seg of rawPath.split('/')) {
    if (seg === '..') return true;
    try {
      if (decodeURIComponent(seg) === '..') return true;
    } catch {
      return true;
    }
  }
  return false;
}

function getDefaultStorage() {
  try {
    return typeof globalThis !== 'undefined' && globalThis.localStorage ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

function getDefaultEnv() {
  try {
    return (typeof import.meta !== 'undefined' && import.meta.env) ? import.meta.env : {};
  } catch {
    return {};
  }
}

/**
 * Validate and normalize a user- or env-supplied server base URL.
 * Empty input is valid and resets to same-origin relative mode (`""`).
 */
export function normalizeServerUrl(raw) {
  if (raw == null) return { ok: true, value: '' };
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Server URL must be a string.' };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: '' };

  if (hasControlOrSpace(trimmed)) {
    return { ok: false, error: 'Server URL cannot contain spaces or control characters.' };
  }
  if (!SCHEME_RE.test(trimmed)) {
    return { ok: false, error: 'Server URL must start with http:// or https://.' };
  }
  if (trimmed.includes('\\')) {
    return { ok: false, error: 'Server URL cannot contain backslashes.' };
  }
  if (trimmed.includes('?') || trimmed.includes('#')) {
    return { ok: false, error: 'Server URL must not include query parameters or fragments.' };
  }
  if (hasParentDirSegment(trimmed)) {
    return { ok: false, error: 'Server URL path cannot contain parent directory segments.' };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Enter a valid server URL, such as http://192.168.1.50:8000.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http:// and https:// server URLs are supported.' };
  }
  if (!parsed.hostname) {
    return { ok: false, error: 'Server URL must include a hostname or IP address.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Server URL must not include embedded credentials.' };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, error: 'Server URL must not include query parameters or fragments.' };
  }

  const cleanPath = (parsed.pathname || '').replace(/\/+$/, '');
  const normalized = `${parsed.origin}${cleanPath === '/' ? '' : cleanPath}`;
  return { ok: true, value: normalized };
}

export function getStoredServerUrl(storage = getDefaultStorage()) {
  if (!storage) return '';
  try {
    const raw = storage.getItem(SERVER_URL_STORAGE_KEY);
    if (!raw) return '';
    const res = normalizeServerUrl(raw);
    return res.ok ? res.value : '';
  } catch {
    return '';
  }
}

export function getEnvApiBaseUrl(env = getDefaultEnv()) {
  const raw = env?.VITE_API_BASE_URL;
  if (!raw) return '';
  const res = normalizeServerUrl(String(raw));
  return res.ok ? res.value : '';
}

export function getApiBaseUrl({ storage = getDefaultStorage(), env = getDefaultEnv() } = {}) {
  return getStoredServerUrl(storage) || getEnvApiBaseUrl(env) || '';
}

export function setStoredServerUrl(raw, storage = getDefaultStorage()) {
  const res = normalizeServerUrl(raw);
  if (!res.ok) return res;
  if (!storage) return res;

  try {
    const previous = getStoredServerUrl(storage);
    if (previous !== res.value) {
      // Remove any existing session token BEFORE switching servers so a failed
      // removal can never leave the new server paired with an old token.
      storage.removeItem(SESSION_TOKEN_STORAGE_KEY);
    }
    if (res.value) {
      storage.setItem(SERVER_URL_STORAGE_KEY, res.value);
    } else {
      storage.removeItem(SERVER_URL_STORAGE_KEY);
    }
  } catch {
    return { ok: false, error: 'Unable to save server URL in local storage.' };
  }
  return res;
}

export function clearStoredServerUrl(storage = getDefaultStorage()) {
  return setStoredServerUrl('', storage);
}

/**
 * Resolve a relative API path (e.g. `/api/dashboard`) against the active base URL.
 * Rejects protocol-relative URLs and non-relative schemes to prevent URL redirection.
 */
export function resolveApiUrl(path, baseUrl = getApiBaseUrl()) {
  if (typeof path !== 'string' || !path) {
    throw new Error('API path must be a non-empty string.');
  }
  if (path.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(path)) {
    throw new Error('API path must be a relative path.');
  }
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  if (!baseUrl) return normalizedPath;
  const cleanBase = normalizeServerUrl(baseUrl);
  if (!cleanBase.ok) {
    throw new Error(cleanBase.error);
  }
  return cleanBase.value ? `${cleanBase.value}${normalizedPath}` : normalizedPath;
}

export function getSessionToken(storage = getDefaultStorage()) {
  if (!storage) return null;
  try {
    const token = storage.getItem(SESSION_TOKEN_STORAGE_KEY);
    return token || null;
  } catch {
    return null;
  }
}

export function setSessionToken(token, storage = getDefaultStorage()) {
  if (!storage) return;
  try {
    if (token) storage.setItem(SESSION_TOKEN_STORAGE_KEY, token);
    else storage.removeItem(SESSION_TOKEN_STORAGE_KEY);
  } catch {
    /* private/restricted storage */
  }
}

export function clearSessionToken(storage = getDefaultStorage()) {
  if (!storage) return;
  try {
    storage.removeItem(SESSION_TOKEN_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}
