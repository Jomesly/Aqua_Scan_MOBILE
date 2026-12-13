import { useEffect, useState } from 'react';
import { fetchApiBlob, isOfflineMode } from '../lib/api.js';
import { getApiBaseUrl } from '../lib/serverConfig.js';

/**
 * Renders an API-hosted image.
 * - On same-origin web (`getApiBaseUrl() === ""`), renders a normal `<img>` tag.
 * - On cross-origin mobile, fetches the image with the Bearer session header and
 *   binds a managed object URL so authenticated photos work over LAN HTTP.
 */
export function ApiImage({ src, alt = '', ...props }) {
  const baseUrl = getApiBaseUrl();
  const useBlobFetch = Boolean(baseUrl) || isOfflineMode();
  const [blobUrl, setBlobUrl] = useState(null);

  useEffect(() => {
    setBlobUrl(null);
    if (!useBlobFetch || !src) {
      return undefined;
    }
    const controller = new AbortController();
    let objectUrl = null;
    fetchApiBlob(src, { signal: controller.signal })
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setBlobUrl(objectUrl);
      })
      .catch(() => {
        if (!controller.signal.aborted) setBlobUrl(null);
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [useBlobFetch, src]);

  if (!useBlobFetch) {
    return <img src={src} alt={alt} {...props} />;
  }
  return <img src={blobUrl || undefined} alt={alt} {...props} />;
}

/**
 * Renders a link to an authenticated API resource (PDF, PNG, CSV, ZIP, photo).
 * On same-origin web, behaves as a normal anchor. On cross-origin mobile or
 * offline mode, fetches via `fetchApiBlob` and opens or downloads the blob cleanly.
 */
export function ApiLink({ href, download, children, onClick, ...props }) {
  const baseUrl = getApiBaseUrl();
  const useBlobFetch = Boolean(baseUrl) || isOfflineMode();
  const [busy, setBusy] = useState(false);

  if (!useBlobFetch) {
    return (
      <a href={href} download={download} onClick={onClick} {...props}>
        {children}
      </a>
    );
  }

  const handleClick = async (e) => {
    e.preventDefault();
    if (onClick) onClick(e);
    if (busy || !href) return;
    setBusy(true);
    try {
      const blob = await fetchApiBlob(href);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      if (download) {
        a.download = typeof download === 'string' ? download : '';
      } else {
        a.target = '_blank';
        a.rel = 'noreferrer';
      }
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      /* network/auth failure handled by caller or session expiry */
    } finally {
      setBusy(false);
    }
  };

  return (
    <a href={href} onClick={handleClick} aria-busy={busy || undefined} {...props}>
      {children}
    </a>
  );
}
