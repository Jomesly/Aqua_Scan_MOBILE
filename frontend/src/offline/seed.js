/**
 * Idempotent first-start seeding for offline Android SQLite storage.
 * Seeds default thresholds, FAQ & About content, and the single operator account
 * using a salted WebCrypto PBKDF2 password hash (never plaintext).
 */

import { DEFAULT_ITERATIONS, hashPassword } from './crypto.js';
import { DEFAULT_THRESHOLDS } from './rules/thresholds.js';

export const FAQS_MD = `## Setting up the sampling station
1. Print the sampling board from **Maintenance \u2192 Board**, or from the link on the sampling page. Print it at **100 % scale**; do not use "fit to page".
2. Glue the print onto a flat, matte board. Measure the inner rectangle between the markers with a ruler. If it differs from the printed size, enter the measured size in Maintenance.
3. Fix the phone on a stand so it points straight down at the board.

## Taking the photographs
- Photograph **both sides** of every sampled fish: Side A and Side B.
- All **four corner markers** must be visible and uncovered.
- The whole fish, **including the tail fin**, must lie inside the markers.
- Avoid deep shade, direct glare and motion blur. If a photo fails the check, the app tells you why. Retake it while the fish is still on the board.
- After the photos, weigh the fish on the facility scale and measure its total length with the ruler, then enter both values.

## Reading the Health status
- **Normal**: no visible defect was flagged and the condition factor is in range.
- **Watch**: a possible defect below the referral cutoff, or a condition factor outside the range.
- **Refer to technician**: a visible skin defect flagged at or above the referral cutoff. Set the fish apart until the technician checks it.
- Screening is **not a diagnosis** and does not name a disease. A confirmed diagnosis needs laboratory tests.

## What the defect flags mean
- **Skin erosion**: worn or eroded skin, missing scales or pale patches.
- **Red sores**: red, bleeding sores, ulcers or reddened fins.
- **Healthy**: no visible defect was flagged on the photographed sides.

## Reading the Harvest readiness status
- The status combines five indicators: the share of fish at the target size, weight uniformity (CV), growth, condition factor K, and days of culture.
- **Ready** is shown only when all five are met **and** the pond Health status is Normal. Otherwise the status reads *"Size reached - health review needed"*.
- The status describes the pond at the sampling round. It is not a harvest-date forecast, and the harvest decision stays with the caretaker and the technician.

## What do "provisional" and "demo data" mean?
- **Provisional cutoff**: the value has not been confirmed with the BFAR technician yet.
- **Provisional weight model**: weights come from a standard length-weight curve until enough fish with scale weights are recorded and you fit the regression.
- **Demo data**: example records created for presentations. They are never mixed into real results unless you choose to.`;

export const ABOUT_MD = `**Tilapiers** is a smart, hybrid framework of YOLO detectors, image-analysis measurements, regression models and rule-based logic. It supports health monitoring, weight estimation and harvest readiness assessment in outdoor Nile tilapia (*Oreochromis niloticus*) ponds.

It turns the caretaker's routine inspection into a standardized, recorded process. The only equipment it needs is a smartphone on a stand, a sampling board with four corner markers, and the facility's scale and ruler. No sensors are installed at the ponds.

### Modules
- **Fish Health Monitoring**: flags visible skin defects on each sampled fish (skin erosion, red sores) and gives the fish and the pond a status: Normal, Watch or Refer to technician.
- **Fish Weight Estimation**: measures length and area on the corrected board photo, estimates weight by regression, and gives the sample's average weight and the pond's biomass.
- **Harvest Readiness Assessment**: combines size, uniformity, growth, condition and days of culture into Not Ready, Approaching or Ready, with health as a clearance check.

### Researchers
John Lawrence S. Castillo \u00b7 Nick Jamesly M. Figuracion \u00b7 Ferdinand T. Masi Jr. \u00b7 Julian J. Urbano
College of Computer Studies, Technological Institute of the Philippines, Quezon City
CS 307 Thesis \u00b7 Adviser: Ms. Janice Capule \u00b7 in cooperation with BFAR

*Tilapiers supports, and does not replace, the decisions of the caretaker and the technician.*`;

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
  const hasFaqs = await db.one('SELECT key FROM content WHERE key = ?', ['faqs']);
  if (!hasFaqs) {
    await db.insert('content', {
      key: 'faqs',
      title: 'Frequently asked questions',
      body_md: FAQS_MD,
      updated_at: now,
    });
  }

  const hasAbout = await db.one('SELECT key FROM content WHERE key = ?', ['about']);
  if (!hasAbout) {
    await db.insert('content', {
      key: 'about',
      title: 'About Tilapiers',
      body_md: ABOUT_MD,
      updated_at: now,
    });
  }
}
