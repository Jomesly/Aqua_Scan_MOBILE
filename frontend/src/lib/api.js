import { useCallback, useEffect, useRef, useState } from 'react';
import { isNativePlatform } from './mobile.js';
import {
  clearSessionToken,
  getApiBaseUrl,
  getSessionToken,
  normalizeServerUrl,
  resolveApiUrl,
  setSessionToken,
} from './serverConfig.js';

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/**
 * Native Android runs 100% offline by default whenever no external Server URL is set.
 * Desktop browsers (and Android with an explicit Server URL) use HTTP requests.
 */
export function isOfflineMode() {
  return isNativePlatform() && !getApiBaseUrl();
}

function unreachableMessage(baseUrl) {
  if (baseUrl) {
    return `Cannot reach server at ${baseUrl}. Check Wi-Fi, the server IP/port, and that the backend is running.`;
  }
  return 'Cannot reach the Tilapiers server. Check that the backend is running.';
}

function buildAuthInit(baseUrl, headers = {}) {
  const nextHeaders = { ...headers };
  if (baseUrl) {
    const token = getSessionToken();
    if (token) nextHeaders.Authorization = `Bearer ${token}`;
    return { headers: nextHeaders, credentials: 'omit' };
  }
  return { headers: nextHeaders, credentials: 'same-origin' };
}

function maybeRedirectOn401(path) {
  if (path === '/api/auth/login' || path === '/api/auth/me') return;
  if (typeof window === 'undefined' || !window.location) return;
  const here = window.location.pathname + window.location.search;
  if (!window.location.pathname.startsWith('/login')) {
    window.location.assign(`/login?next=${encodeURIComponent(here)}`);
  }
}

async function offlineRequest(method, path, body) {
  const { getDefaultLocalApi } = await import('../offline/localApi.js');
  const localApi = await getDefaultLocalApi();
  try {
    return await localApi.request(method, path, body);
  } catch (err) {
    const status = typeof err?.status === 'number' ? err.status : 500;
    if (status === 401) maybeRedirectOn401(path);
    throw new ApiError(err?.message || `Request failed (${status})`, status);
  }
}

async function request(method, path, body, isForm = false) {
  if (isOfflineMode()) {
    return offlineRequest(method, path, body);
  }

  const baseUrl = getApiBaseUrl();
  const url = resolveApiUrl(path, baseUrl);
  const authInit = buildAuthInit(baseUrl);
  const init = { method, cache: 'no-store', ...authInit };

  if (path === '/api/auth/logout') {
    // Clear stored token before the network call so offline logout cannot leave
    // an active session behind on a shared device.
    clearSessionToken();
  }

  if (body !== undefined) {
    if (isForm) init.body = body;
    else {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
  }

  let res;
  try {
    res = await fetch(url, init);
  } catch {
    throw new ApiError(unreachableMessage(baseUrl), 0);
  }

  if (res.ok && path === '/api/auth/login' && baseUrl) {
    const token = res.headers.get('X-Session-Token');
    if (token) setSessionToken(token);
  }

  if (res.status === 204) return null;
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON */
  }
  if (res.status === 401) {
    if (baseUrl) clearSessionToken();
    maybeRedirectOn401(path);
  }
  if (!res.ok) {
    let detail = data?.detail;
    if (Array.isArray(detail)) detail = detail.map((d) => `${d.loc?.slice(-1)[0]}: ${d.msg}`).join('; ');
    throw new ApiError(detail || `Request failed (${res.status})`, res.status);
  }
  return data;
}

/**
 * Fetch an authenticated binary resource (photo, chart, PDF, CSV, backup) as a Blob.
 */
export async function fetchApiBlob(path, { signal } = {}) {
  if (isOfflineMode()) {
    const { getDefaultLocalApi } = await import('../offline/localApi.js');
    const localApi = await getDefaultLocalApi();
    try {
      return await localApi.fetchBlob(path);
    } catch (err) {
      const status = typeof err?.status === 'number' ? err.status : 500;
      throw new ApiError(err?.message || `Request failed (${status})`, status);
    }
  }

  const baseUrl = getApiBaseUrl();
  const url = resolveApiUrl(path, baseUrl);
  const authInit = buildAuthInit(baseUrl);
  let res;
  try {
    res = await fetch(url, { method: 'GET', cache: 'no-store', signal, ...authInit });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError(unreachableMessage(baseUrl), 0);
  }
  if (res.status === 401 && baseUrl) {
    clearSessionToken();
  }
  if (!res.ok) {
    throw new ApiError(`Request failed (${res.status})`, res.status);
  }
  return res.blob();
}

/**
 * Probe a candidate server URL's `/api/system` endpoint with a short timeout
 * so the Login screen can verify connectivity immediately.
 */
export async function probeServerConnection(candidateUrl, { timeoutMs = 5000 } = {}) {
  const checked = normalizeServerUrl(candidateUrl);
  if (!checked.ok) {
    throw new ApiError(checked.error, 0);
  }
  const baseUrl = checked.value;
  if (!baseUrl && isNativePlatform()) {
    return offlineRequest('GET', '/api/system');
  }

  const url = resolveApiUrl('/api/system', baseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      credentials: baseUrl ? 'omit' : 'same-origin',
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new ApiError(`Server responded with HTTP ${res.status}.`, res.status);
    }
    const data = await res.json().catch(() => null);
    if (!data || typeof data !== 'object' || !('screener' in data)) {
      throw new ApiError('Server responded, but does not look like a Tilapiers API.', 0);
    }
    return data;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err?.name === 'AbortError') {
      throw new ApiError(`Timed out connecting to ${baseUrl || 'the server'} (${Math.round(timeoutMs / 1000)}s).`, 0);
    }
    throw new ApiError(unreachableMessage(baseUrl), 0);
  } finally {
    clearTimeout(timer);
  }
}

export const api = {
  get: (p) => request('GET', p),
  post: (p, b) => request('POST', p, b ?? {}),
  put: (p, b) => request('PUT', p, b),
  patch: (p, b) => request('PATCH', p, b),
  del: (p) => request('DELETE', p),
  form: (p, formData) => request('POST', p, formData, true),
};

/**
 * Fetch a resource and optionally re-poll it. Returns { data, error, loading, reload }.
 * Polling pauses while the tab is hidden.
 */
export function useResource(path, { interval = 0, deps = [] } = {}) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const alive = useRef(true);

  const reload = useCallback(async () => {
    if (!path) return;
    try {
      const data = await api.get(path);
      if (alive.current) setState({ data, error: null, loading: false });
    } catch (error) {
      if (alive.current) setState((s) => ({ ...s, error, loading: false }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ...deps]);

  useEffect(() => {
    alive.current = true;
    setState((s) => ({ ...s, loading: true }));
    reload();
    if (!interval) return () => { alive.current = false; };
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') reload();
    }, interval);
    return () => {
      alive.current = false;
      clearInterval(id);
    };
  }, [reload, interval]);

  return { ...state, reload };
}
