# In-app updater + permanent release signing — Plan

Branch: `feat/in-app-updater` (from `main` @ `cabeb29`). Nothing pushed.

**Goal:** a signed v1.0.0 release APK, plus an offline-safe update pop-up. It delivers web-bundle (OTA) updates through `@capgo/capacitor-updater` and native APK updates through GitHub Releases. No secrets ever go into git.

**Architecture:** GitHub Releases on `Jomesly/Aqua_Scan_MOBILE` is the only update server. Each release carries `version.json`, a web-bundle zip, and optionally a signed APK. The app checks `releases/latest/download/version.json` and validates it strictly, then either:
- applies the zip through capgo with SHA-256 verification and rollback, or
- opens the pinned APK URL.

## 1. Signing (outside git)

- The keystore lives at `C:\Users\james\.aquascan-keys\aquascan-release.jks`: RSA 4096, 10 000-day validity, alias `aquascan`. It is created with `keytool -genkeypair` using `-storepass:env` / `-keypass:env`, so the password never appears on a command line or in a log.
- `frontend/android/keystore.properties` is gitignored and holds `storeFile`, `storePassword`, `keyAlias` and `keyPassword`. It is created by the same one-off step and never printed.
- `app/build.gradle`:
  - loads `rootProject.file('keystore.properties')` when it exists and defines `signingConfigs.release`;
  - `release.signingConfig` uses it;
  - if the task graph contains a `*Release` task and the file or keystore is missing, `GradleException` fails with: "Release signing not configured: create frontend/android/keystore.properties (see docs/RELEASING.md)".
  - Debug builds are unaffected.
- `frontend/android/.gitignore` gains `keystore.properties`, `*.jks` and `*.keystore`. The root `.gitignore` gains `frontend/release/`.

## 2. ProGuard (`app/proguard-rules.pro`)

Capacitor and capgo already ship consumer rules. These explicit keeps are added on top as belt-and-braces:

```
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod
-keep class com.aquascan.mobile.** { *; }                 # MainActivity, AquaVisionPlugin
-keep class com.getcapacitor.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keep class com.capacitorjs.plugins.** { *; }             # camera, filesystem, share, app
-keep class com.getcapacitor.community.database.sqlite.** { *; }
-keep class net.zetetic.** { *; }                         # sqlcipher JNI
-keep class ee.forgr.capacitor_updater.** { *; }
-keep class org.opencv.** { *; }                          # OpenCV JNI
-keep class ai.onnxruntime.** { *; }                      # ONNX Runtime JNI
-keepclasseswithmembernames class * { native <methods>; }
-dontwarn org.opencv.**
-dontwarn ai.onnxruntime.**
```

The release APK is checked with `apksigner verify --print-certs` and by grepping `mapping.txt` for the kept classes. If a device or emulator is attached, a smoke install also checks that the app opens, SQLite is seeded and screening runs.

## 3. Version source of truth

- `frontend/package.json`: `"version": "1.0.0"` (was `2.0.0`) plus `"aquascan": { "versionCode": 1 }`.
- Gradle reads `versionName` and `versionCode` from `package.json` with JsonSlurper, so the two can't drift.
- Vite `define`: `__APP_VERSION__` comes from `package.json`.
- On native, the current build comes from `App.getInfo().build` (`@capacitor/app` is already a dependency).

## 4. capgo — manual, self-hosted, no telemetry

Add `@capgo/capacitor-updater@^9.1.1` (peer `@capacitor/core ^9`, already satisfied).

`capacitor.config.ts`:

```ts
plugins: { CapacitorUpdater: {
  autoUpdate: false, statsUrl: '', channelUrl: '', updateUrl: '',
  resetWhenUpdate: true,      // a new APK discards old OTA bundles
  appReadyTimeout: 10000,     // no notifyAppReady within 10 s → automatic rollback
  autoDeleteFailed: true, autoDeletePrevious: true,
}}
```

`main.jsx`: on native, call `CapacitorUpdater.notifyAppReady()` right after the first render. It is fire-and-forget and errors are swallowed.

## 5. `version.json` contract and validation

```json
{
  "version": "1.0.1",
  "versionCode": 2,
  "minNativeVersion": 1,
  "notes": "Plain-text release notes (<= 2000 chars)",
  "bundle": { "url": "https://github.com/Jomesly/Aqua_Scan_MOBILE/releases/download/v1.0.1/bundle-v1.0.1.zip",
              "sha256": "<64 hex>" },
  "apk":    { "url": "https://github.com/Jomesly/Aqua_Scan_MOBILE/releases/download/v1.0.1/aquascan-v1.0.1.apk",
              "sha256": "<64 hex>" }
}
```

`src/lib/appUpdater.js` exports pure functions so they can be tested:

- **`parseSemver` and `compareSemver`:** strict `MAJOR.MINOR.PATCH` only. No pre-release tags and no leading zeros.
- **`isAllowedAssetUrl(url, version)`:**
  - `protocol === 'https:'`;
  - `host === 'github.com'` exactly, with no port and no userinfo;
  - path matches `^/Jomesly/Aqua_Scan_MOBILE/releases/download/v<version>/[A-Za-z0-9._-]+\.(zip|apk)$`;
  - the raw string has no `..`, `%2e`, `%2f`, `\`, query or fragment.
- **`isSha256`:** `/^[0-9a-f]{64}$/i`.
- **`validateManifest(json)`:**
  - returns `{ ok, manifest | reason }`;
  - `versionCode` and `minNativeVersion` must be positive integers;
  - `bundle` (url + sha256) is required;
  - `apk` is required for the native branch.
- **`decideUpdate(manifest, { currentVersion, currentBuild, dismissedVersion, manual })`** returns `none | ota | native`:
  - `none` if not newer, or if the version was dismissed and this isn't a manual check;
  - `native` if `minNativeVersion > currentBuild`;
  - otherwise `ota`.
- **`checkForUpdate({ manual })`:**
  - not `Capacitor.isNativePlatform()` → `{ status: 'unsupported' }`, a silent no-op;
  - `navigator.onLine === false` → `{ status: 'offline' }`, with no request made;
  - fetches with `CapacitorHttp.get` (native, so no CORS issue with GitHub's redirect) and a 5 s timeout;
  - any error → `{ status: 'error' }`. The silent auto-check shows nothing; a manual check shows a toast.
- **Current OTA version:** comes from `CapacitorUpdater.current()`, falling back to `__APP_VERSION__`.
- **"Later":** stores `aquascan.update.dismissed = <version>` in `localStorage`. It suppresses only that version's auto pop-up.

## 6. UI

- **`components/UpdatePrompt.jsx`:**
  - a modal with `role="dialog"`, `aria-modal`, focus on the primary button, and all buttons ≥ 44 px;
  - notes are rendered as plain text, never as HTML;
  - mounted once in `Shell`, which is authenticated only. `Landing.jsx` and `Login.jsx` are untouched.
- **OTA:**
  - title "Update available (vX.Y.Z)", notes, buttons **Update now** / **Later**;
  - Update now → `CapacitorUpdater.download({ url, version, checksum })`, where capgo checks SHA-256 natively and rejects a mismatch → `set({ id })`, which reloads;
  - shows a busy state, and an error toast on failure;
  - capgo rolls back automatically if the new bundle doesn't call `notifyAppReady`.
- **Native:**
  - title "New app version required (vX.Y.Z)", notes, buttons **Download update** / **Later**;
  - Download update opens the validated APK URL in the system browser;
  - same signing key, so the in-place upgrade keeps SQLite data.
- **Auto-check:** once per launch, about 3 s after the Shell mounts.
- **Settings (`Maintenance.jsx`):** a new "App updates" section showing `v1.0.0 (build 1)` and a **Check for updates** button. Statuses shown: up to date, offline, or "Android app only" on the web.

## 7. `scripts/release-mobile.ps1`

`-Version 1.0.1 -Mode ota|apk [-Notes "..."] [-Publish]`

- **Dry run is the default.** `gh release create` only runs with `-Publish`, and even then only after a typed `yes` confirmation. Otherwise the exact command is printed.
- Validates semver and that the version is greater than the current one. Refuses to publish from a dirty git tree or with an unauthenticated `gh`.
- Bumps `package.json` `version`. In `apk` mode it also increments `aquascan.versionCode` and sets `minNativeVersion` to the new code.
- Output goes to the gitignored `frontend/release/v<ver>/`:
  - `bundle-v<ver>.zip` (the contents of `dist/`, with `index.html` at the zip root);
  - in `apk` mode: `cap sync` → `assembleRelease` → `aquascan-v<ver>.apk` → `apksigner verify`;
  - `Get-FileHash` SHA-256 values → `version.json`.
- Never reads or prints `keystore.properties` (Gradle reads it).
- `docs/RELEASING.md` covers the keystore backup, the v1.0.1 OTA steps and the APK steps.

## 8. Codex test matrix (TEST FILES ONLY)

New file `frontend/src/lib/__tests__/appUpdater.test.js`; Capacitor modules are mocked. It covers:

- **semver:** order, invalid input, leading zeros, pre-release rejected.
- **URL allowlist:**
  - the good URL;
  - wrong host, `github.com.evil.com`, `evil.com/github.com`, userinfo, port;
  - `http:`;
  - other owner or repo, `/../` and `%2e%2e`, backslash, query or fragment;
  - a version mismatch between the path and the manifest.
- **sha256:** 63 or 65 chars, non-hex, upper-case accepted.
- **`validateManifest`:** missing or extra-typed fields, non-integer codes, notes too long.
- **`decideUpdate`:** none / ota / native / dismissed (auto) / dismissed but manual.
- **`checkForUpdate`:** web → unsupported, offline → no request, timeout → error, malformed JSON → error.

Codex also runs `npm test`, lint, typecheck and `npm run e2e`, plus a read-only review covering security, ProGuard and signing.

## 9. Accepted risks

- `version.json` is unsigned. Someone who takes over the GitHub account could ship a malicious OTA bundle; SHA-256 plus host pinning only protects transport and redirect targets. Mitigations:
  - 2FA on GitHub;
  - capgo `publicKey` bundle signing can be added later.
- APK upgrades are protected by Android's signature match. **If the keystore is lost, installed apps can't be upgraded in place.** Back it up.
- The repo is public, so release assets are public. There are no secrets in the bundle.
