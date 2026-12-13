/**
 * Salted PBKDF2-SHA256 password hashing using WebCrypto (compatible with Android WebView & Node 24).
 * Stored format matches backend/tilapiers/auth.py:
 *   pbkdf2_sha256$<iterations>$<hex_salt>$<hex_digest>
 */

export const ROLES = Object.freeze(['caretaker', 'technician', 'admin']);
export const DEFAULT_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const HASH_BITS = 256;

const encoder = new TextEncoder();

function toHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i += 1) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

export function generateSessionToken() {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return toHex(bytes);
}

export async function sha256Hex(value) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('WebCrypto SubtleCrypto is required for session hashing.');
  }
  const digest = await subtle.digest('SHA-256', encoder.encode(String(value)));
  return toHex(new Uint8Array(digest));
}

async function deriveHex(password, saltHex, iterations) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('WebCrypto SubtleCrypto is required for password hashing.');
  }
  const keyMaterial = await subtle.importKey(
    'raw',
    encoder.encode(String(password)),
    { name: 'PBKDF2' },
    false,
    ['deriveBits'],
  );
  const bits = await subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: encoder.encode(saltHex),
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    HASH_BITS,
  );
  return toHex(new Uint8Array(bits));
}

export async function hashPassword(password, iterations = DEFAULT_ITERATIONS) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('Password must be a non-empty string.');
  }
  const saltBytes = new Uint8Array(SALT_BYTES);
  globalThis.crypto.getRandomValues(saltBytes);
  const saltHex = toHex(saltBytes);
  const digestHex = await deriveHex(password, saltHex, iterations);
  return `pbkdf2_sha256$${iterations}$${saltHex}$${digestHex}`;
}

export async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') return false;
  const iterations = Number(parts[1]);
  const saltHex = parts[2];
  const expectedDigest = parts[3];
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 2_000_000) return false;
  if (!saltHex || !expectedDigest) return false;
  try {
    const actualDigest = await deriveHex(password, saltHex, iterations);
    return timingSafeEqualHex(actualDigest, expectedDigest);
  } catch {
    return false;
  }
}
