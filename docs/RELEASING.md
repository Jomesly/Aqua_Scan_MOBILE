# Releasing Aqua Scan (Android)

Updates are self-hosted on this repository's **GitHub Releases**. The app checks
`https://github.com/Jomesly/Aqua_Scan_MOBILE/releases/latest/download/version.json`
about 3 seconds after sign-in (once per launch), and whenever someone taps
**Settings → App updates → Check for updates**. Offline, nothing happens and the app keeps working.

| Change | Mode | What users see |
|---|---|---|
| Web code only (`frontend/src`, styles, copy, JS rules) | `ota` | "Update available (vX.Y.Z)": **Update now** downloads the bundle, verifies its SHA-256, and restarts. A bundle that fails to start rolls back automatically. |
| Native code (Capacitor plugins, Gradle, `android/`, models in assets) | `apk` | "New app version required (vX.Y.Z)": **Download update** opens the signed APK from GitHub. It installs over the old app and keeps all data. |

**Later** hides that version's automatic prompt; a manual check still offers it.

Every release (both modes) carries the web bundle **and** a signed APK. This means a phone below
`minNativeVersion`, or a fresh install, can always get a working APK from the *latest* release.

## Release signing key (one-time; already done)

- Keystore: `C:\Users\james\.aquascan-keys\aquascan-release.jks` (alias `aquascan`, RSA 4096, valid 10 000 days). It is kept outside the repository.
- Certificate SHA-256 (public, pinned in `scripts/release-mobile.ps1`): `abab2c5f4e9a1c694da06c2eddbb870303e35976308c3be656f6f49163ec86aa`. The script refuses any APK signed by another key.
- Credentials: `frontend/android/keystore.properties` (gitignored), with keys `storeFile`, `storePassword`, `keyAlias` and `keyPassword`. Gradle reads it; a release build fails with a clear message if it is missing.
- **Back up both files** (keystore + the password inside `keystore.properties`) to a password manager or an encrypted drive.
  - If the key is lost, installed apps can never be upgraded in place. Users would have to uninstall, which deletes their on-device data.
  - Never commit either file, and never paste the password anywhere.

On a new machine, copy the keystore somewhere outside the repository and recreate `keystore.properties`:

```properties
storeFile=C:/path/to/aquascan-release.jks
storePassword=<from your password manager>
keyAlias=aquascan
keyPassword=<from your password manager>
```

## Version numbers

`frontend/package.json` is the single source of truth:

- `"version"` is the semver shown in Settings and used as `versionName`.
- `"aquascan": { "versionCode": N }` is Android's integer build number.

Gradle reads both, and the release script bumps them. Do not edit versions in `build.gradle`.

## Publishing an OTA update (example: v1.0.1)

```powershell
# 1. Build (dry run: bumps package.json to 1.0.1, builds the zip and signed APK, writes frontend/release/v1.0.1/)
.\scripts\release-mobile.ps1 -Version 1.0.1 -Mode ota -Notes "Faster pond list. Clearer harvest hints."

# 2. Review frontend/release/v1.0.1/version.json, then commit the bump
git add frontend/package.json
git commit -m "release: v1.0.1"
git push origin main

# 3. Publish (validates version.json with the app's own validator, re-checks hashes and the
#    APK signing key, asks you to type 'yes', then runs gh release create --latest)
.\scripts\release-mobile.ps1 -Version 1.0.1 -Publish
```

To abandon a dry run, run `git checkout frontend/package.json`.

## Publishing a native (APK) update

Same three steps with `-Mode apk`. The difference from `ota`: the script increments `versionCode` and sets `minNativeVersion` to the new code, so older installs get "New app version required".

Install the APK on a test phone over the previous version before publishing.

## What the app accepts

`version.json` must match this schema exactly, or the app ignores it:

```json
{
  "version": "1.0.1",
  "versionCode": 1,
  "minNativeVersion": 1,
  "notes": "Plain text, at most 2000 characters",
  "bundle": { "url": "https://github.com/Jomesly/Aqua_Scan_MOBILE/releases/download/v1.0.1/bundle-v1.0.1.zip", "sha256": "<64 hex>" },
  "apk":    { "url": "https://github.com/Jomesly/Aqua_Scan_MOBILE/releases/download/v1.0.1/aquascan-v1.0.1.apk", "sha256": "<64 hex>" }
}
```

- Asset URLs must be exactly this repository's release-download URL for that version.
- `apk` is optional for the app, but the release script always includes it.
- `minNativeVersion` must not exceed `versionCode`.

**Security note:** `version.json` is not signed.
- The app's request starts at github.com over TLS. GitHub's CDN redirects are followed by the native HTTP stack.
- Asset URLs are pinned exactly, and the bundle's SHA-256 is enforced natively. The APK is opened in the browser, and Android's signature check guards the upgrade.
- Anyone who controls the GitHub account could still publish an update. Keep 2FA on the account.
