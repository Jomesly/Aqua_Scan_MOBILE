import { useEffect, useState } from 'react';
import { fetchApiBlob, isOfflineMode } from '../lib/api.js';
import { isNativePlatform } from '../lib/mobile.js';
import { nativeSharer } from '../lib/nativeShare.js';
import { getApiBaseUrl } from '../lib/serverConfig.js';
import { playError } from '../lib/soundFx.js';
import { Download } from 'lucide-react';
import { useToast } from './ui';

/**
 * Renders an API-hosted image.
 * - On same-origin web (`!useBlobFetch`), renders a normal `<img>` tag.
 * - On cross-origin mobile or Offline Mode, fetches the image via `fetchApiBlob`
 *   and binds a managed object URL.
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

function inferFilename(href, download) {
  if (typeof download === 'string' && download.trim()) return download.trim();
  const clean = String(href || '').split('?')[0];
  const segs = clean.split('/').filter(Boolean);
  return segs[segs.length - 1] || 'aquascan-export';
}

/**
 * Renders a link to an authenticated API resource (PDF, PNG, CSV, ZIP, photo).
 * - On same-origin web: standard `<a href>` download/navigation.
 * - On native Android: writes fetched Blob to app cache via `@capacitor/filesystem`
 *   and opens Android's native share sheet via `@capacitor/share`.
 * `doneMessage`: what to say once a file has been handed over.
 * - On cross-origin web: fetches via `fetchApiBlob` and triggers browser object-URL download.
 */
export function ApiLink({ href, download, children, onClick, doneMessage, ...props }) {
  const baseUrl = getApiBaseUrl();
  const native = isNativePlatform();
  const useBlobFetch = Boolean(baseUrl) || isOfflineMode() || native;
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  if (!useBlobFetch) {
    return (
      // The browser takes over from here, so all we can say is that the download has started.
      <a href={href} download={download} {...props}
        onClick={(e) => { onClick?.(e); if (doneMessage) toast('Download started', { icon: Download }); }}>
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
      const filename = inferFilename(href, download);
      if (native) {
        await nativeSharer.shareBlob({ blob, filename, title: filename });
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        if (download) {
          a.download = typeof download === 'string' ? download : filename;
        } else {
          a.target = '_blank';
          a.rel = 'noreferrer';
        }
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
      if (doneMessage) toast(doneMessage);
    } catch (err) {
      if (/cancel/i.test(String(err?.message || err || ''))) return;
      if (toast) { toast(err?.message || 'Unable to export or open this file.', { tone: 'alert' }); playError(); }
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
