/**
 * App-private photo storage compatible with Android `PathGuard.kt`.
 *
 * Saves uploaded photos under `Directory.Data` (`filesDir/uploads/...`) and returns
 * relative paths (`uploads/round_<rid>/fish_<fid>_<side>_<stamp>.jpg`) so `PathGuard.kt`
 * resolves them strictly inside `context.filesDir`.
 */

import { Directory, Filesystem } from '@capacitor/filesystem';

const SAFE_REL_PATH_RE = /^uploads\/[a-zA-Z0-9._/-]+$/;

export function assertSafeUploadPath(relPath) {
  if (typeof relPath !== 'string' || !SAFE_REL_PATH_RE.test(relPath) || relPath.includes('..')) {
    throw new Error('Invalid photo storage path.');
  }
  return relPath;
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8Array(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function fileToUint8Array(fileOrBytes) {
  if (fileOrBytes instanceof Uint8Array) return fileOrBytes;
  if (fileOrBytes instanceof ArrayBuffer) return new Uint8Array(fileOrBytes);
  if (fileOrBytes && typeof fileOrBytes.arrayBuffer === 'function') {
    return new Uint8Array(await fileOrBytes.arrayBuffer());
  }
  throw new Error('Unsupported photo file payload.');
}

export function buildPhotoPaths(roundId, fishId, side, stamp) {
  const cleanSide = String(side).toUpperCase();
  const base = `uploads/round_${roundId}/fish_${fishId}_${cleanSide}_${stamp}`;
  return {
    rawPath: assertSafeUploadPath(`${base}.jpg`),
    annotatedPath: assertSafeUploadPath(`${base}_annotated.jpg`),
  };
}

export function buildBatchPhotoPaths(roundId, stamp) {
  const base = `uploads/round_${roundId}/batch_${stamp}`;
  return {
    rawPath: assertSafeUploadPath(`${base}.jpg`),
    annotatedPath: assertSafeUploadPath(`${base}_annotated.jpg`),
  };
}

export function buildAutoPhotoPaths(roundId, stamp) {
  const base = `uploads/round_${roundId}/auto_${stamp}`;
  return {
    rawPath: assertSafeUploadPath(`${base}.jpg`),
    annotatedPath: assertSafeUploadPath(`${base}_annotated.jpg`),
  };
}

/**
 * Native Android photo store backed by `@capacitor/filesystem` (`Directory.Data` = `filesDir`).
 */
export function createCapacitorPhotoStore() {
  return {
    async savePhoto(relPath, fileOrBytes) {
      const clean = assertSafeUploadPath(relPath);
      const bytes = await fileToUint8Array(fileOrBytes);
      await Filesystem.writeFile({
        path: clean,
        data: bytesToBase64(bytes),
        directory: Directory.Data,
        recursive: true,
      });
      return clean;
    },

    async readPhotoBlob(relPath) {
      const clean = assertSafeUploadPath(relPath);
      const res = await Filesystem.readFile({
        path: clean,
        directory: Directory.Data,
      });
      if (res.data instanceof Blob) return res.data;
      return new Blob([base64ToUint8Array(String(res.data || ''))], { type: 'image/jpeg' });
    },

    async deletePhoto(relPath) {
      const clean = assertSafeUploadPath(relPath);
      try {
        await Filesystem.deleteFile({
          path: clean,
          directory: Directory.Data,
        });
      } catch {
        // File may already be removed or never created.
      }
    },

    async deleteRoundDir(roundId) {
      const dir = assertSafeUploadPath(`uploads/round_${roundId}`);
      try {
        await Filesystem.rmdir({
          path: dir,
          directory: Directory.Data,
          recursive: true,
        });
      } catch {
        // Directory may not exist yet for a draft with no photos.
      }
    },
  };
}

/**
 * In-memory photo store for deterministic Node unit & integration tests.
 */
export function createMemoryPhotoStore() {
  const files = new Map();
  return {
    files,
    async savePhoto(relPath, fileOrBytes) {
      const clean = assertSafeUploadPath(relPath);
      const bytes = await fileToUint8Array(fileOrBytes);
      files.set(clean, new Uint8Array(bytes));
      return clean;
    },
    async readPhotoBlob(relPath) {
      const clean = assertSafeUploadPath(relPath);
      const bytes = files.get(clean);
      if (!bytes) return null;
      return new Blob([bytes], { type: 'image/jpeg' });
    },
    async deletePhoto(relPath) {
      const clean = assertSafeUploadPath(relPath);
      files.delete(clean);
    },
    async deleteRoundDir(roundId) {
      const prefix = `uploads/round_${roundId}/`;
      for (const key of files.keys()) {
        if (key.startsWith(prefix)) files.delete(key);
      }
    },
  };
}
