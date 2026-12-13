/**
 * Native Android export/share helper backed by `@capacitor/filesystem` + `@capacitor/share`.
 * Writes exported Blobs (CSV, PDF, PNG, JPEG, backup) into app-private cache (`Directory.Cache`)
 * and opens the Android share sheet via FileProvider URI.
 */

import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

const EXT_BY_MIME = Object.freeze({
  'text/csv': '.csv',
  'application/pdf': '.pdf',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'application/zip': '.zip',
});

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function sanitizeExportFilename(rawName, mimeType = '') {
  const base = String(rawName || '')
    .split(/[\\/]/)
    .pop()
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^\.+/, '')
    .replace(/\.{2,}/g, '.');
  let clean = base || 'aquascan-export';
  if (!/\.[a-zA-Z0-9]{2,5}$/.test(clean)) {
    const cleanMime = String(mimeType || '').split(';')[0].trim().toLowerCase();
    const ext = Object.hasOwn(EXT_BY_MIME, cleanMime) ? EXT_BY_MIME[cleanMime] : '';
    clean += ext;
  }
  return clean;
}

export function createNativeSharer({ filesystem = Filesystem, share = Share, now = () => Date.now() } = {}) {
  return {
    async shareBlob({ blob, filename, title }) {
      if (!(blob instanceof Blob)) {
        throw new TypeError('A valid Blob is required to share.');
      }
      const safeName = sanitizeExportFilename(filename, blob.type);
      const cachePath = `exports/${now()}_${safeName}`;
      const bytes = new Uint8Array(await blob.arrayBuffer());

      await filesystem.writeFile({
        path: cachePath,
        data: bytesToBase64(bytes),
        directory: Directory.Cache,
        recursive: true,
      });

      const { uri } = await filesystem.getUri({
        path: cachePath,
        directory: Directory.Cache,
      });

      await share.share({
        title: title || safeName,
        url: uri,
        dialogTitle: title || `Share ${safeName}`,
      });
      return { path: cachePath, uri };
    },
  };
}

export const nativeSharer = createNativeSharer();
export default nativeSharer;
