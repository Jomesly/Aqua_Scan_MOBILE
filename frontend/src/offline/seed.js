/**
 * Idempotent first-start seeding for offline Android SQLite storage.
 * Seeds default thresholds, FAQ & About content, and the single operator account
 * using a salted WebCrypto PBKDF2 password hash (never plaintext).
 */

import { DEFAULT_ITERATIONS, hashPassword } from './crypto.js';
import { LEGACY_REFER, REFER } from './rules/health.js';
import { DEFAULT_THRESHOLDS } from './rules/thresholds.js';

export const FAQS_MD = `## Setting up the sampling station
1. Fix the phone on a stand, or hold it steady, so it points straight down at the fish.
2. Lay each sampled fish on a plain, matte surface in good, even light.
3. Keep the facility scale and a ruler next to the station.

## Taking the photographs
- Photograph **both sides** of every sampled fish: Side A and Side B.
- Fill most of the frame with the fish, **including the tail fin**.
- Avoid deep shade, direct glare and motion blur. If a photo has a quality problem, the app notes it under the result; retake it while the fish is still out.
- After the photos, weigh the fish on the facility scale and measure its total length with the ruler, then enter both values. Weight, length and the condition factor K come only from these values.

## Reading the Health status
- **Normal**: no visible defect was flagged and the condition factor is in range.
- **Watch**: a possible defect below the referral cutoff, or a condition factor outside the range.
- **Needs action**: a visible skin defect flagged at or above the referral cutoff. Set the fish apart and check it closely.
- Screening is **not a diagnosis** and does not name a disease. A confirmed diagnosis needs laboratory tests.

## What the defect flags mean
- **Skin erosion**: worn or eroded skin, missing scales or pale patches.
- **Red sores**: red, bleeding sores, ulcers or reddened fins.
- **Healthy**: no visible defect was flagged on the photographed sides.

## Reading the Harvest readiness status
- The status combines five indicators: the share of fish at the target size, weight uniformity (CV), growth, condition factor K, and days of culture.
- **Ready** is shown only when all five are met **and** the pond Health status is Normal. Otherwise the status reads *"Size reached - health review needed"*.
- The status describes the pond at the sampling round. It is not a harvest-date forecast, and the harvest decision stays with the caretaker.

## What do "provisional" and "demo data" mean?
- **Provisional cutoff**: the value has not been confirmed with BFAR yet.
- **Demo data**: example records created for presentations. They are never mixed into real results unless you choose to.`;

export const ABOUT_MD = `**Tilapiers** is a smart, hybrid framework of YOLO detectors, regression models and rule-based logic. It supports health monitoring, weight tracking and harvest readiness assessment in outdoor Nile tilapia (*Oreochromis niloticus*) ponds.

It turns the caretaker's routine inspection into a standardized, recorded process. The only equipment it needs is a smartphone and the facility's scale and ruler. No sensors are installed at the ponds.

### Modules
- **Fish Health Monitoring**: flags visible skin defects on each sampled fish (skin erosion, red sores) and gives the fish and the pond a status: Normal, Watch or Needs action.
- **Fish Weight Tracking**: records each fish's scale weight and ruler length, computes the condition factor K, and gives the sample's average weight and the pond's biomass.
- **Harvest Readiness Assessment**: combines size, uniformity, growth, condition and days of culture into Not Ready, Approaching or Ready, with health as a clearance check.

### Researchers
John Lawrence S. Castillo · Nick Jamesly M. Figuracion · Ferdinand T. Masi Jr. · Julian J. Urbano
College of Computer Studies, Technological Institute of the Philippines, Quezon City
CS 307 Thesis · Adviser: Ms. Janice Capule · in cooperation with BFAR

*Tilapiers supports, and does not replace, the decisions of the caretaker.*`;

// SHA-256 of the FAQ/About copy seeded by earlier versions (sampling board, "Refer to technician"), from both
// the server and the offline app. A stored page that matches exactly was never edited and is replaced with the
// current copy; an edited page keeps its text (the schema migration only swaps the old status label).
const LEGACY_SEED_SHA256 = new Set([
  'b7178177894b46995292d55b7ff3a54b656fb81c6a735bb04ebdd6e0a6692fc1', // server FAQs
  '6416e55f36532aae3aa18e47d53146c10f33dd3966172ca9add666a8688e0988', // server About
  '5ed13c54a36769c549e2ace39e380cd94f5d7b79070d737ff6e79a7bd98a41d9', // offline FAQs
  '7b41e90578dfd73e378b71a9f62058fa54fd25da0028766bb1136f2e5b0a8d89', // offline About
]);

async function isLegacySeed(body) {
  // The label migration (schema.js `migrateLegacy`) runs first and swaps the status label inside stored pages; undo it.
  const original = (body || '').replaceAll(REFER, LEGACY_REFER);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(original));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return LEGACY_SEED_SHA256.has(hex);
}

const LEGACY_DEMO_USERNAMES = Object.freeze(['caretaker', 'technician', 'admin']);
const OFFLINE_SESSION_SETTING_KEY = 'offline_session';

export const DEMO_ACCOUNTS = Object.freeze([
  { username: 'operator', password: 'operator123', full_name: 'Operator' },
]);

export async function seedOfflineDb(db, { iterations = DEFAULT_ITERATIONS } = {}) {
  const existingThresholds = await db.getSetting('thresholds', null);
  if (!existingThresholds) {
    await db.setSetting('thresholds', { ...DEFAULT_THRESHOLDS });
  }

  for (const acc of DEMO_ACCOUNTS) {
    const existing = await db.one('SELECT id FROM users WHERE username = ?', [acc.username]);
    if (!existing) {
      const pwHash = await hashPassword(acc.password, iterations);
      await db.insert('users', {
        username: acc.username,
        full_name: acc.full_name,
        role: 'operator',
        pw_hash: pwHash,
        active: 1,
      });
    }
  }

  // Offline is always demo mode: deactivate legacy demo accounts and clear any stored session for them.
  const legacyIds = new Set();
  for (const username of LEGACY_DEMO_USERNAMES) {
    const row = await db.one('SELECT id, active FROM users WHERE username = ?', [username]);
    if (row) {
      legacyIds.add(row.id);
      if (row.active) {
        await db.run('UPDATE users SET active = 0 WHERE id = ?', [row.id]);
      }
    }
  }
  if (legacyIds.size > 0) {
    const rec = await db.getSetting(OFFLINE_SESSION_SETTING_KEY, null);
    if (rec && legacyIds.has(rec.user_id)) {
      await db.run('DELETE FROM settings WHERE key = ?', [OFFLINE_SESSION_SETTING_KEY]);
    }
  }

  const now = db.now();
  const pages = [
    ['faqs', 'Frequently asked questions', FAQS_MD],
    ['about', 'About Tilapiers', ABOUT_MD],
  ];
  for (const [key, title, body] of pages) {
    const row = await db.one('SELECT body_md FROM content WHERE key = ?', [key]);
    if (!row) {
      await db.insert('content', { key, title, body_md: body, updated_at: now });
    } else if (await isLegacySeed(row.body_md)) {
      await db.run('UPDATE content SET title = ?, body_md = ?, updated_at = ? WHERE key = ?', [title, body, now, key]);
    }
  }
}
