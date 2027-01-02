<div align="center">
  <img src="frontend/public/icon-192.png" alt="Aqua Scan Pond Drop brand mark" width="72" height="72" />
  <h1>Aqua Scan (Tilapiers)</h1>
  <p>
    <strong>Offline AI Nile tilapia health screening, batch counting, manual weight tracking, and harvest-readiness support for outdoor ponds.</strong><br />
    <sub>CS 307 Thesis Prototype · Technological Institute of the Philippines, Quezon City</sub>
  </p>

  <p>
    <a href="https://github.com/Jomesly/Aqua_Scan_MOBILE/releases/tag/v2.7.0"><img src="https://img.shields.io/badge/Release-v2.7.0-00756b?style=flat-square" alt="Release v2.7.0" /></a>
    <img src="https://img.shields.io/badge/Platform-Android%20Offline%20(APK)%20%2B%20Web-0b5f59?style=flat-square" alt="Platform: Android Offline (APK) + Web" />
    <img src="https://img.shields.io/badge/AI-YOLOv8s%20%2B%20YOLO11s--seg%20v4-1c6b64?style=flat-square" alt="AI: YOLOv8s + YOLO11s-seg v4" />
    <img src="https://img.shields.io/badge/Tests-618%20Passing%20(5%20Suites)-13703a?style=flat-square" alt="Tests: 618 Passing (5 Suites)" />
  </p>

  <p>
    <a href="https://github.com/Jomesly/Aqua_Scan_MOBILE/releases/latest"><strong>Download Latest APK (v2.7.0)</strong></a>
    &nbsp;·&nbsp;
    <a href="#visual-tour">Screenshots</a>
    &nbsp;·&nbsp;
    <a href="#ai-models-training-data--honest-ablation-history">AI Training &amp; Benchmarks</a>
    &nbsp;·&nbsp;
    <a href="#quick-start-for-teammates">Quick Start</a>
  </p>

  <br />
  <img src="docs/screenshots/07-hero-strip.png" alt="Aqua Scan v2.7.0 mobile showcase: Home Light, Auto Single-Fish Screening, Batch Count Adjuster, and OLED Dark Mode" width="100%" />
</div>

---

## Visual Tour

Real captures from the live `v2.7.0` build running both deployed YOLO models on `docs/demo-photos/` (mobile `390×844` @ 2× DPI, Allo variable typography, logged in as demo `operator`):

<table>
  <tr>
    <td align="center" width="33%">
      <img src="docs/screenshots/01-home-light.png" alt="Home screen in Light mode" width="100%" /><br />
      <sub><strong>Home (Light):</strong> Sickest-pond-first cards, Allo typography, and one-handed thumb-dock CTA.</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/screenshots/02-home-dark.png" alt="Home screen in OLED Dark mode" width="100%" /><br />
      <sub><strong>Home (OLED Dark):</strong> Pure black surfaces with vibrant aqua (<code>#40d0be</code>) accents for bright sun or dusk.</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/screenshots/03-auto-single-result.png" alt="Automatic single-fish health screening result" width="100%" /><br />
      <sub><strong>Auto Single-Fish Screening:</strong> Ambient status glow, bounding box, plain-English verdict, guidance, and 1-tap batch override.</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="33%">
      <img src="docs/screenshots/04-auto-batch-adjuster.png" alt="Automatic batch tilapia count and farmer adjuster on a 4-fish demo montage" width="100%" /><br />
      <sub><strong>Auto Batch Count &amp; Adjuster:</strong> 4-fish demo montage with aqua (<code>#40E0D0</code>) masks, <code>#1..#4</code> tags, and honest <code>− / +</code> adjustment preserving raw AI count.</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/screenshots/05-pond-detail.png" alt="Pond detail view with ambient status wash and past checks timeline" width="100%" /><br />
      <sub><strong>Pond Detail:</strong> Ambient status wash, current pond health &amp; harvest readiness card, and Past checks timeline.</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/screenshots/06-evaluation-benchmarks.png" alt="Results and accuracy page showing deployed YOLOv8s caveats and 100-epoch training curve" width="100%" /><br />
      <sub><strong>Results &amp; Accuracy:</strong> Deployed YOLOv8s caveats and the 100-epoch validation training curve (Paper Tables 10–11 also live on this page).</sub>
    </td>
  </tr>
</table>

---

## What Aqua Scan Does

Built first for a **tilapia farmer or caretaker at the pond edge** holding a phone in one hand, with zero internet required on Android:

- **Automatic Single-Fish vs. Batch Capture (`v2.2.0`):** No manual mode toggle. Snap one photo and the app runs both offline models, automatically routing single-fish photos to lesion screening and group photos to batch counting — with a 1-tap override (`Multiple fish? Count as batch` / `Only 1 fish? Check health`) whenever you want the other view.
- **Single-Fish Health Screening:** Screens visible external skin defects (**Healthy**, **Skin erosion**, **Red sores**), computes Fulton's condition factor (`K = 100 · W / L³`) from manual scale weight and ruler length entries, rolls fish results up into pond health (**Healthy**, **Watch**, **Needs care**), and checks five harvest-readiness indicators (**Not ready**, **Approaching**, **Ready**, with pond health as a clearance gate).
- **Batch Tilapia Identification & Counting:** Outlines each detected Nile tilapia with aqua (`#40E0D0`) segmentation masks and centered `#1..#N` tags, reporting `N tilapia counted` plus an honest `− / +` farmer count adjuster (`AI counted X · Adjusted +1` with 1-tap **Reset**) that never erases the original AI count.
- **Offline Storage, History & Exports:** Stores ponds, check snapshots, cutoffs history, and CSV exports (`Fish CSV`, `Rounds CSV`) locally in SQLite with full backup/restore and optional independent verification checks.

> **Important Scope Disclaimer:** Aqua Scan screens **visible external skin defects only**. It does **not** diagnose diseases, prescribe treatments, replace BFAR or veterinary inspection, or make the final harvest decision. No pond water sensors are installed; cutoffs remain marked provisional until confirmed with BFAR in Settings.

---

## UI, Typography & Brand Evolution (`v1.1.0 → v2.7.0`)

- **One-handed iOS flagship clarity** (`frontend/src/app-ios.css`, [`docs/DESIGN.md`](docs/DESIGN.md)): Calm grouped cards on `#f2f2f7` light / `#000000` OLED dark surfaces, sickest pond listed first, and thumb-zone primary controls.
- **Self-hosted Allo variable typography** (`frontend/src/assets/fonts/allo/`, SIL OFL 1.1, 100% offline): Five calibrated voices (`Display`, `Metric`, `UI`, `Body`, `Label`) paired with `Geist Mono` for benchmark tables and formulas.
- **Tactile feedback & motion** (`frontend/src/components/Motion.jsx`, `frontend/src/lib/soundFx.js`): Ambient status washes, CSS frosted vibrancy glass + fine SVG grain, synthesized offline Web Audio API UI cues (toggleable in Settings), floating notification pills, and GPU-composited (`transform`/`opacity`) Framer Motion springs that respect `prefers-reduced-motion`.
- **Pond Drop brand identity (`v2.7.0`):** Single-path 45° geometric water drop with a Nile tilapia carved cleanly in negative space across the app, dedicated 16px pixel-aligned browser favicons & PWA manifest, Android branded splash screen, and Android 13+ Material You monochrome adaptive launcher icons.
- **Self-hosted in-app updater** (`frontend/src/lib/appUpdater.js`, [`docs/RELEASING.md`](docs/RELEASING.md)): Checks GitHub Releases automatically after sign-in and on demand in **Settings → App updates → Check for updates** — applying web-only OTA zip bundles verified by pinned URL allowlists and native SHA-256 checksums, or opening signed native APK upgrades verified by Android's release-certificate signature check (with the release script enforcing the pinned certificate SHA-256 before publish).

| Version | Release Milestone |
|---|---|
| `v1.1.0` | Initial Batch Photo Mode with on-device fish segmentation and per-fish screening (`v1.1.1` refined batch mode to tilapia identification & counting with centered tags). |
| `v2.0.0` | Upgraded batch segmentation to sharp-background `YOLO11s-seg v2` (`conf 0.45`, `NMS IoU 0.55`, opset 17 ONNX) synced across Android, Python, and JS. |
| `v2.1.0 / v2.1.1` | Tested `YOLO11s-seg v3` + giant-blob guard (`v2.1.0`); reverted weights to `v2.0.0` as `v2.1.1` after field recall regression. |
| `v2.2.0` | Automatic single-fish vs. batch-photo capture pipeline with 1-tap mode override (mirrored 1:1 in Kotlin, Python, and JS). |
| `v2.3.0` | Farmer-first plain-English copy and motion overhaul across all routes. |
| `v2.3.1` | Bundled offline **Allo** variable font across five typographic voices + `Geist Mono`. |
| `v2.4.0` | Shipped locked champion **`YOLO11s-seg v4` (`640px`)** sharp batch model + Allo typography in native Android build 8. |
| `v2.5.0` | One-handed iOS redesign (`app-ios.css`), spring motion grammar, `PhotoZoom`, and the honest `− / +` batch count adjuster. |
| `v2.6.0` | Ambient status washes, frosted vibrancy glass + fine grain, offline Web Audio UI sound effects, and floating notification capsules. |
| `v2.7.0` | **Pond Drop** geometric negative-space brand mark across web/app, pixel-aligned 16px favicons, splash screen, and Android 13+ Material You adaptive icons (build 9). |

---

## AI Models, Training Data & Honest Ablation History

Aqua Scan ships **two distinct offline vision models** bundled directly inside the Android APK (`frontend/android/app/src/main/assets/models/`, stored uncompressed for direct ONNX Runtime loading) and mirrored in PyTorch for the local FastAPI demo server (`backend/models/`).

### Model 1 — Single-Fish Lesion Screener (`yolov8s_best`)

- **Files:** `backend/models/yolov8s_best.pt` (22.5 MB) · `frontend/android/app/src/main/assets/models/yolov8s_best.onnx` (44.7 MB)
- **Classes (mapped to plain-English visible defects):** `Healthy`, `Skin erosion` *(trained as TiLV)*, `Red sores` *(trained as Aeromonas)*

Exact held-out comparison from [`backend/tilapiers/benchmarks.py`](backend/tilapiers/benchmarks.py) (Paper Tables 10 & 11 — one training run per model, 100 epochs, 640 px, batch 16, seed 0, Google Colab NVIDIA T4, evaluated on **33 held-out unique photographs**):

| Metric (Paper Table 10) | **YOLOv8s (Deployed)** | YOLO11s | YOLO26s |
|---|---:|---:|---:|
| Precision | 0.897 | 0.748 | **0.904** |
| Recall | **0.675** | 0.612 | 0.594 |
| F1-score | **0.770** | 0.673 | 0.717 |
| mAP50 | **0.683** | 0.637 | 0.641 |
| mAP50-95 | **0.470** | 0.406 | 0.440 |
| AP50 — Healthy | **0.995** | 0.984 | **0.995** |
| AP50 — Red sores *(trained as Aeromonas)* | **0.302** | 0.298 | 0.260 |
| AP50 — Skin erosion *(trained as TiLV)* | **0.751** | 0.631 | 0.667 |
| CPU time per image (ms) | 294.7 | 265.6 | **259.1** |
| Model size (`.pt`, MB) | 22.5 | **19.2** | 20.3 |

| Weighted Scoring Profile — `P / R / mAP50 / CPU` (Paper Table 11) | **YOLOv8s (Deployed)** | YOLO11s | YOLO26s |
|---|---:|---:|---:|
| Balanced (`0.25 / 0.25 / 0.25 / 0.25`) | **0.968** | 0.911 | 0.955 |
| Precision focus (`0.40 / 0.20 / 0.20 / 0.20`) | **0.973** | 0.894 | 0.964 |
| Recall focus (`0.20 / 0.40 / 0.20 / 0.20`) | **0.974** | 0.910 | 0.940 |
| mAP50 focus (`0.20 / 0.20 / 0.40 / 0.20`) | **0.974** | 0.915 | 0.951 |
| CPU speed focus (`0.20 / 0.20 / 0.20 / 0.40`) | 0.950 | 0.924 | **0.964** |

> **Why YOLOv8s is deployed:** Although the thesis framework explores YOLO26, **YOLOv8s ranked #1 in 4 of 5 weighted scoring profiles** in Table 11 and achieved the highest Recall, F1, mAP50, and mAP50-95. `Red sores` remains the weakest class (`AP50 = 0.302`) and is the #1 target for additional field data collection.

---

### Model 2 — Batch Tilapia Instance Segmentation (`yolo11s_batch_seg` · `v4 @ 640px` Locked Champion)

- **Files:** `backend/models/yolo11s_batch_seg.pt` (20.5 MB) · `frontend/android/app/src/main/assets/models/yolo11s_batch_seg.onnx` (40.5 MB, ONNX opset 17, fixed `1×3×640×640`, `conf = 0.45`, `NMS IoU = 0.55`)
- **Teacher–Student Distillation Pipeline (External Colab / Roboflow Workflow):** Raw pond/crate videos were sampled into sharp frames, auto-labeled with **SAM 3**, cleaned in our Roboflow/Colab dataset pipeline to remove giant blobs, edge artifacts, and duplicates, and distilled into a fast offline **YOLO11s-seg** student model for mobile inference. In this repository, `scripts/batch_dataset/` (`pipeline.py`, `postprocess.py`) houses the frame-sampling, background-blur, rotation, and ONNX parity helpers alongside `scripts/colab_*.ipynb` and `scripts/export_seg_onnx.py`.
- **Team-Reported Training Corpus & Schedule (`v4`; training hyperparameters verified in the committed `yolo11s_batch_seg.pt` checkpoint):**
  - **Base sharp dataset (`tilapia-segmentation-sgl7w` v2):** **2,786 high-resolution sharp frames** (`1,851` train / `469` valid / `466` held-out test — **100% of all 1,851 sharp train frames kept**, zero downsampling).
  - **Real-world hard-negative & pile add-on (`tilapia-v4-net-addon` v1):** **61 clean frames** (`35` hand-vetted adult tilapia crate/table frames + `10` SAM 3-labeled net/pile frames + `16` empty-net & murky-water 0-fish negatives), weighted `2×` → **`1,973` merged training images**.
  - **Unique corpus & split (`0x` static Roboflow export):** **2,847 unique original photos** (`1,912` train / `469` valid / `466` test = **67.2% / 16.5% / 16.4%**; base sharp set is **66.4% / 16.8% / 16.7%**), grouped by whole video/recording session rather than random frame shuffling to prevent frame leakage into the unseen test set.
  - **Fine-tuning run:** Initialized from sharp `v2` weights for **40 epochs** (`imgsz=640`, cosine LR, `lr0=0.002`, `copy_paste=0.25`, `degrees=180`, `mosaic=1.0`, NVIDIA L4) = **78,920 live-augmented training views (~79k)** building on top of the ~74k-view sharp base.
- **Team-Reported Held-Out Test Metrics (466 unseen sharp crate test frames, `5,594` fish — recorded from external Colab evaluation; raw external dataset is not stored in git):**

| Box mAP50 | Mask mAP50 | Mask mAP50-95 | Precision | Recall |
|---:|---:|---:|---:|---:|
| **0.9959** | **0.9892** | **0.9311** | **0.9769** | **0.9905** |

> **Honest Field Caveat:** Held-out crate test scores reflect clear, mostly single-layer crate scenes. Densely piled fish inside dark pond nets can still occlude buried tilapia — which is why Aqua Scan provides the `− / +` farmer count adjuster while preserving the raw AI count alongside every saved adjustment.

#### 5-Version Batch Model Ablation History (Team Training Log)

| Version | Training Setup & Resolution | Outcome & Why Kept / Rejected |
|---|---|---|
| **`v1`** (`v1.1.0`) | Initial batch-segmentation prototype (`640px`, `conf 0.65`, `IoU 0.45`). | Proved on-device segmentation end-to-end, but over-segmented backgrounds and missed overlapping fish in field lighting. |
| **`v2`** (`v2.0.0`) | Sharp-background `YOLO11s-seg` (`640px`, `conf 0.45`, `IoU 0.55`; team-reported unseen sharp Mask mAP50 `0.9875`, peak F1 `98.1%`). | Major leap on sharp crate imagery and PyTorch↔ONNX parity, but still triggered occasional false positives on pond nets, hands, and loose tails. |
| **`v3`** (`v2.1.0` → reverted `v2.1.1`) | Added net/hard-negative samples alongside downsampled base training frames + giant-blob guard (`640px`). | **Reverted:** Downsampling the sharp base dataset hurt field recall; `v2.1.1` cleanly reverted to exact `v2.0.0` weights and code. |
| **`v4` (Locked Champion, `v2.4.0+`)** | Kept **100% of all 1,851 sharp base frames** + `2×`-weighted 61-frame net/pile/0-fish add-on (`1,973` merged, 40 epochs @ **`640px`**). | **Shipped & Locked:** Eliminated net, hand, and loose-tail false positives in the field photographs checked while lifting team-reported crate Mask mAP50 to `0.9892` and Recall to `0.9905` with verified PyTorch↔ONNX parity. |
| **`v5` (`960px`, Rejected)** | High-resolution `imgsz=960` retrain experiment on the `v4` corpus (external Colab experiment, never shipped). | **Rejected:** Overfit to 1080p crate texture details, slower on mobile CPU, and re-introduced net false positives on real field photos. |

---

## Architecture & Repository Map

```mermaid
flowchart LR
  subgraph Android["Offline Android App (APK — Zero Internet Required)"]
    AUI["React + Vite WebView<br/>(Allo · iOS UI · Offline SQLite)"]
    AKot["Capacitor Kotlin Plugin<br/>(AquaVision)"]
    AOnnx["ONNX Runtime + OpenCV<br/>yolov8s_best.onnx (44.7 MB)<br/>yolo11s_batch_seg.onnx (40.5 MB)"]
    AUI <--> AKot <--> AOnnx
  end

  subgraph Local["Local Demo & Web Server (Laptop / Panelist Browser)"]
    WUI["React + Vite SPA<br/>(frontend/dist)"]
    WAPI["FastAPI Backend<br/>(backend/tilapiers/)"]
    WPy["PyTorch + Ultralytics<br/>yolov8s_best.pt (22.5 MB)<br/>yolo11s_batch_seg.pt (20.5 MB)"]
    WDB["SQLite (WAL) + uploads/"]
    WUI <--> WAPI
    WAPI <--> WPy
    WAPI <--> WDB
  end

  GH["GitHub Releases (Optional Online)<br/>version.json · bundle.zip · signed APK"] -.->|"OTA SHA-256 / signed APK check"| AUI
```

| Path | Purpose |
|---|---|
| `frontend/src/` | React 18 SPA, `app-ios.css`, Allo fonts, offline SQLite store, auto-capture logic, and in-app updater |
| `frontend/public/` | Pond Drop favicons (`favicon.svg`, `favicon.ico`, 16/32px), Apple/PWA icons, and `site.webmanifest` |
| `frontend/android/` | Capacitor 9 Android project, Kotlin ONNX/OpenCV vision plugin, adaptive & Material You launcher icons |
| `backend/tilapiers/` | FastAPI demo/web server, PyTorch vision pipeline, pure health/weight/harvest rules, and paper benchmarks |
| `scripts/` | Signed release builder (`release-mobile.ps1`), ONNX exporters, Colab notebooks, and dataset/parity helpers (`batch_dataset/`) |
| `docs/` | Architecture, iOS design system, release runbook, walkthrough, demo photos, and live screenshots |

---

## Quick Start for Teammates

### 1. Install on Android (Recommended for Pond Testing)

1. Download **`aquascan-v2.7.0.apk`** from the [Latest GitHub Release](https://github.com/Jomesly/Aqua_Scan_MOBILE/releases/latest) and install it on an Android phone (Android 8.0 / API 26+).
2. Already installed an earlier build? Open **Settings → App updates → Check for updates** inside the app (OTA web bundles verify SHA-256 checksums natively; native APK upgrades open the signed GitHub Release APK and rely on Android's release-certificate signature check).

### 2. Run Locally on Windows (Demo Server for Panelists & Web Testing)

Requirements: **Windows**, **Python 3.12**, **Node 20+** for `vite build` (**Node 24+** recommended for full development, `node:sqlite` tests, and Capacitor 9 CLI). Both PyTorch weights (`yolov8s_best.pt` and `yolo11s_batch_seg.pt`) are included in the repository.

```powershell
powershell -ExecutionPolicy Bypass -File .\run-demo.ps1          # add -Reset for a fresh demo database
```

- Open `http://127.0.0.1:8000` (the script also prints your LAN IP for testing from a phone on the same Wi-Fi).
- Sign in using **Use demo account** (`operator` / `operator123`).
- Upload sample tilapia photos from [`docs/demo-photos/`](docs/demo-photos/) to test single-fish lesion screening live.

### 3. Development & Verification Commands

Additional dev prerequisites for running all test suites: **Node 24+**, `npx playwright install chromium` (for E2E), `pytest` + `httpx` inside `backend\.venv` (for backend & script tests), and **JDK 21 + Android SDK** (for Gradle Android builds/tests).

| Suite | Command | Verified Scope (618 passing / 619 total) |
|---|---|---|
| **Frontend unit tests** | `cd frontend; npm test` | 202 tests (`node --test`, requires `node:sqlite`) |
| **Frontend lint & typecheck** | `cd frontend; npm run lint; npm run typecheck` | ESLint + `tsc --noEmit` |
| **Frontend production build** | `cd frontend; npm run build` | Vite bundle into `frontend/dist/` |
| **Playwright E2E (light/dark, a11y, frozen pages)** | `cd frontend; npm run e2e` | 137 browser E2E tests |
| **Backend tests (API, rules, vision pipeline)** | `cd backend; .venv\Scripts\python.exe -m pytest` | 164 tests *(163 passing; 1 known single-photo threshold edge case on `fish4-red-sores-sideB.jpg`)* |
| **Dataset & export script tests** | `backend\.venv\Scripts\python.exe -m pytest scripts` | 102 tests |
| **Android unit tests & resource compilation** | `cd frontend\android; .\gradlew.bat testDebugUnitTest` | 14 JVM unit tests (`13` `AutoPipelineTest` parity tests + `1` template test) |

---

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — Server pipeline, rules engine, and SQLite schema *(includes historical notes on the retired sampling-board flow)*
- [`docs/DESIGN.md`](docs/DESIGN.md) — iOS design system, Allo type voices, motion grammar, and sound cues
- [`docs/RELEASING.md`](docs/RELEASING.md) — OTA bundle vs. signed native APK release & verification runbook
- [`docs/PRESENTATION-WALKTHROUGH.md`](docs/PRESENTATION-WALKTHROUGH.md) — Timed CS 307 thesis demo script and cues
