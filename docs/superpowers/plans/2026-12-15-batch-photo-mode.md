# Batch Photo Mode Implementation Plan

> **Superseded defaults (v2.0.0):** the sharp-background YOLO11s-seg v2 model ships with batch seg confidence **0.45** (was 0.65 / 65%) and batch NMS IoU **0.55** (was 0.45). Single-fish NMS IoU stays 0.45. Values below are historical.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (Native: Claude builds every task; Codex writes tests + read-only review afterwards). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a second round type, **Batch photo**. One photo of many tilapia is segmented by `YOLO11s-seg`. Each fish is cropped, the area outside its mask is blurred, and the crop is screened by the existing `yolov8s_best` model. **Single fish** mode stays exactly as it is.

**Architecture:** Stage 1 is a new `OnnxBatchSegmenter` (Kotlin) / `Segmenter` (Python), with a letterbox 640 input and `[1,37,8400]` + `[1,32,160,160]` outputs. Stage 2 reuses the untouched `OnnxScreener.predict()` / `Screener.predict()` on each masked crop. Each batch fish is stored as an ordinary `fish` row with one `photos` row (side `A`) whose `result_json` has the single-photo shape plus a `batch` block. Because of that, status derivation, the assessment, CSV, review and backup all work without changes.

**Tech Stack:** Kotlin, OpenCV 4 Android, ONNX Runtime Android, Capacitor 9, React 18, FastAPI and Ultralytics 8.3.226 (local: torch 2.9 CPU, ORT 1.31.1, onnx 1.23.2).

**Spec:** the task message of 2026-12-15 (Batch Photo Mode). Parts 1–5 of its "DONE WHEN" list are the acceptance criteria.

## Global Constraints

- Branch `feat/batch-mode` (created from clean `main` @ `475484c`). No push, no GitHub Release, never touch `upstream`.
- `VisionPipeline.processPhoto()`, `OnnxScreener.kt`, `pipeline.process_photo()`, `Landing.jsx`, `Login.jsx`: behaviour byte-identical. `Landing`/`Login` are also checked by `e2e/frozen-pages.spec.js`.
- Seg model: `yolo11s_batch_seg.onnx`, opset 17, static `[1,3,640,640]`, 1 class `tilapia`.
- Defaults: `segConf = 0.65`, seg NMS IoU `0.45`, max **50** fish per photo, crop pad **6%** per side, Gaussian blur `ksize = 31` outside the mask, `detConf` = thresholds `det_conf` (0.25).
- Defect labels are exactly `Healthy` / `Skin erosion` / `Red sores`. Per-fish `status` ∈ `Healthy` | `Flagged` | `Not screened`.
- Native result: `{ ok, fish_count, healthy_count, flagged_count, fish: [{ index, box, seg_conf, cls, conf, status }], annotated, reasons, quality }`.
- UI: ≥44 px touch targets, no horizontal overflow at 390 px, axe clean at 390 and 1280.
- Never print `.env` or `keystore.properties`.

## Key decisions (please confirm)

1. **DB: one additive column.** `rounds.capture_mode TEXT NOT NULL DEFAULT 'single'` goes into `CREATE TABLE` (new DBs) and an idempotent `ALTER TABLE … ADD COLUMN`, guarded by `PRAGMA table_info`, for existing DBs and restored backups (Python `Database.migrate_legacy()`, JS `migrateSchema()`). Old rows read as `single`. Old app versions ignore the extra column in a newer backup, because every `INSERT` names its columns. I rejected re-using the legacy `board_mode` int because it is still exposed as a boolean.
2. **Batch fish = normal fish.** Each detected fish becomes `fish` code `B{n}-{ii}` (for example `B1-03`), `sides = 1`. Its `photos` row has `side 'A'`, `path` = the shared raw batch JPEG and `annotated_path` = the shared annotated batch JPEG. `result_json` = `{ ok, reasons, quality, top:{cls,conf}|null, detections:[…crop dets in photo coords], board:null, outline:null, length_cm:null, area_cm2:null, annotated, batch:{ id, index, box, seg_conf, status, fish_count } }`. `mergeSides` → `deriveFish` → `fishStatus` then run unchanged. K/weight stay "not measured" until the operator types a weight/length, which is allowed exactly as today.
3. **A batch round can take several batch photos** (`B1`, `B2`, …). Each capture appends fish and never replaces earlier ones. `getRound` adds `batches: [{ id, n, annotated_url, raw_url, fish_count, healthy_count, flagged_count, reasons }]`. A batch can be deleted as a unit through `DELETE /api/rounds/{id}/batches/{batchId}` (draft only).
4. **Letterbox for seg, stretch for screening.** The seg model uses the Ultralytics letterbox (pad 114, centred) so it matches PyTorch `predict()`. The screener keeps its existing stretch-to-640 inside `predict()`, unchanged.
5. **Model files on device.** The seg model is loaded lazily on the first batch call, so single-fish users never pay for its RAM. The APK grows by about 40 MB (the size of the seg ONNX).
6. **Shared asset cache, OnnxScreener untouched.** The new `ModelAssetCache.kt` holds the SHA-256 sidecar extraction, copied from `OnnxScreener` and parameterised by asset path. `OnnxScreener.kt` keeps its own copy, so it stays byte-identical.
7. **ProGuard:** `-keep class com.aquascan.mobile.** { *; }` already covers both new classes. Only a comment line is added. The build is verified via `mapping.txt` and `dexdump`.

## Review Focus

1. **0 fish found** (empty pond, net only, segConf too high): returns `ok:true, fish_count:0`, the reason "No tilapia found above 65%…", an annotated copy of the photo, and no fish rows inserted.
2. **More than 50 fish**: keep the 50 highest `seg_conf` after NMS, plus the reason "Showing the 50 clearest fish of N found." Memory stays bounded: masks exist only at crop size.
3. **Fish touching the photo edge / a tiny box** (< 16 px after clamp): the padded crop is clamped to the image. A box under 16 px gets status `Not screened` with a reason, and no screener call.
4. **Batch upload into a single-mode round, or a completed round**: 400 "This round takes single-fish photos." / "A completed round cannot be edited." On a failed insert, rows and files written so far are rolled back.
5. **Restore of a pre-batch backup or open of a v1.0.0 DB**: `capture_mode` is added, every round reads `single`, and the single-fish UI/API is unchanged.

---

### Task 1: ONNX export + parity script

**Files:**
- Create: `scripts/export_seg_onnx.py`
- Create: `frontend/android/app/src/main/assets/models/yolo11s_batch_seg.onnx` (generated)
- Test: `scripts/tests/test_export_seg_onnx.py` (Codex, Task 8)

**Interfaces — Produces:** `letterbox(img, size=640) -> (tensor[1,3,640,640] float32 RGB/255, gain, pad_x, pad_y)` and `decode_seg(out0, out1, gain, pad, img_hw, conf=0.65, iou=0.45, max_det=50) -> list[{box:[x1,y1,x2,y2], seg_conf, mask: np.bool_[H,W]}]`. This is the NumPy reference the Kotlin decoder mirrors line-for-line.

- [ ] Export: `YOLO(pt).export(format="onnx", opset=17, imgsz=640, dynamic=False, simplify=True, nms=False, half=False)`. Assert `names == {0: 'tilapia'}`, input `[1,3,640,640]`, outputs `[1,37,8400]` and `[1,32,160,160]` (choose them by shape, not by order). Then move the file into the assets folder.
- [ ] Parity on `docs/demo-photos/*sideA.jpg` (single fish) **and** a generated 2×3 montage of six demo photos (multi-fish): PyTorch `predict(conf=0.65, iou=0.45, max_det=50, retina_masks=True)` vs ORT + `decode_seg`. Match fish greedily by box IoU. Pass = equal counts, every matched box IoU ≥ 0.85, every mask IoU ≥ 0.80. Print a table and exit non-zero on failure.
- [ ] Run: `python scripts/export_seg_onnx.py --check`. Expected: `PARITY PASS` for every image.

### Task 2: Kotlin `ModelAssetCache` + `OnnxBatchSegmenter`

**Files:**
- Create: `frontend/android/app/src/main/java/com/aquascan/mobile/vision/ModelAssetCache.kt`
- Create: `frontend/android/app/src/main/java/com/aquascan/mobile/vision/OnnxBatchSegmenter.kt`
- Modify: `VisionModels.kt` (additive: constants + `SegFish`, `BatchFish`, `BatchResult`)

**Interfaces — Produces:**
- `internal object ModelAssetCache { fun extract(context: Context, assetPath: String): File }` (same tmp-file + `.sha256` sidecar semantics as `OnnxScreener.extractModelAsset`).
- `internal class OnnxBatchSegmenter(context: Context) : Closeable { fun isAvailable(): Boolean; fun loadError(): String?; fun segment(imgBgr: Mat, segConf: Double): SegOutput }`
- `internal class SegFish(val box: DoubleArray /*photo px*/, val segConf: Double, val cropRect: org.opencv.core.Rect, val cropMask: Mat /*CV_8U 0/255, crop size, caller releases*/)`
- `internal class SegOutput(val fish: List<SegFish>, val foundBeforeCap: Int) : Closeable` (`close()` releases every `cropMask`).
- Constants: `SEG_MODEL_NAME="yolo11s_batch_seg"`, `SEG_MODEL_ASSET_PATH="models/yolo11s_batch_seg.onnx"`, `DEFAULT_SEG_CONF=0.65`, `SEG_NMS_IOU=0.45`, `MAX_BATCH_FISH=50`, `SEG_PRE_NMS_MAX=300`, `CROP_PAD=0.06`, `BLUR_KSIZE=31`, `MIN_CROP_PX=16`, `STATUS_COLORS` (Healthy = existing green, Flagged = existing red, Not screened = grey).

**Decode algorithm** (mirrors `decode_seg`):
1. Letterbox: `gain = min(640/H, 640/W)`, resize to `round(W·gain)×round(H·gain)` with INTER_LINEAR, then `copyMakeBorder` centred with value 114. BGR→RGB, /255, CHW `FloatArray`.
2. `out0` is `[1,37,8400]` channels-first: rows 0–3 hold `cx,cy,w,h` (letterbox px), row 4 the score, rows 5–36 the 32 coefficients. Keep anchors with `score ≥ segConf`. Keep the top 300 by score, then greedy NMS (IoU 0.45), then the top 50. Record `foundBeforeCap` = the post-NMS count.
3. Unletterbox each box: `x = (x − padX) / gain`, clamped to the image.
4. Per fish: padded crop rect (6% of box w/h per side, clamped). Map the crop rect into proto space (`×gain + pad`, `/4`). Compute `sigmoid(coeffs · protos)` **only over that proto ROI** (≤ 160×160×32 MACs). `resize` the ROI to crop size (INTER_LINEAR). Threshold > 0.5 → CV_8U. Zero everything outside the un-padded box (Ultralytics `crop_mask`).
5. Session: `intraOpNumThreads(2)`, `ALL_OPT`. The input shape is checked like `OnnxScreener`. Every `OnnxTensor`/`Result` is in `use {}`, and every temporary `Mat` is released in `try/finally`. On an exception after masks were created, `SegOutput.close()` runs before rethrow.

- [ ] Implement, then `./gradlew :app:compileReleaseKotlin`. Expected: BUILD SUCCESSFUL.

### Task 3: Kotlin `BatchPipeline` + plugin method

**Files:**
- Create: `frontend/android/app/src/main/java/com/aquascan/mobile/vision/BatchPipeline.kt`
- Modify: `VisionPipeline.kt`: `loadBgrWithExif` and `assessQuality` change from `private` to `internal`. **Visibility only, no body changes.**
- Modify: `AquaVisionPlugin.kt`: add the `segmenter` field (created in `load()`, closed in `handleOnDestroy()`) and `@PluginMethod processBatchPhoto`. `processPhoto`/`getModelInfo` stay untouched.
- Modify: `proguard-rules.pro`: comment naming `OnnxBatchSegmenter`/`BatchPipeline` under the existing keep.

**Interfaces — Produces:** `BatchPipeline.processBatchPhoto(photoFile: File, annotatedFile: File, segConf: Double, detConf: Double, segmenter: OnnxBatchSegmenter, screener: OnnxScreener): BatchResult`. `BatchResult.toJSObject()` gives exactly the Global Constraints shape. `fish[].box` is in photo px, rounded to 0.1. `index` is 1-based.

Flow:
1. `loadBgrWithExif` (applies the EXIF rotation). `assessQuality` produces `"Quality note: …"` reasons and never rejects.
2. Segmenter unavailable → `ok:true, fish_count:0`, reason "Batch model unavailable: fish not counted." Screener unavailable → every fish `Not screened` plus one reason.
3. **Reading order:** sort by row band `floor(cy / (H/6))`, then `cx`. Assign `index` 1..N.
4. Per fish: `crop = img.submat(cropRect)`, then `blurred = GaussianBlur(crop, 31×31, 0)`, then `crop.copyTo(blurred, cropMask)`, then `screener.predict(blurred, detConf)`. Defect beats Healthy (same rule as `processPhoto`) → `cls/conf`, mapped to `status` (`Healthy` / `Flagged` / no dets → `Not screened`). Crop detections are offset back into photo coordinates. Release `crop`, `blurred` and `cropMask` per fish in `finally`.
5. Annotate: same 960–1280 long-side scale as single mode. `findContours(cropMask, RETR_EXTERNAL, CHAIN_APPROX_SIMPLE)` is offset by the crop origin and scaled. Draw it with `polylines` in the status colour, thickness 3. The tag `#i` uses the existing `drawTag` style (copied into `BatchPipeline`, 20 lines). Save JPEG q85 to `annotatedFile`.
6. Plugin validation: `segConf`, `detConf` finite in (0,1]. Paths go through `PathGuard.resolveReadablePhoto` / `resolveWritableOutput`. The error codes are the same as `processPhoto`. The call runs on the same single `worker` thread, so the two sessions never run at once.

- [ ] `./gradlew assembleDebug`. Expected: BUILD SUCCESSFUL.

### Task 4: Python backend mirror

**Files:**
- Create: `backend/tilapiers/vision/segmentation.py`: `class Segmenter(weights_path)` with `.available/.error/.name`, `predict(img_bgr, conf=0.65) -> list[{box, seg_conf, crop_rect:(x,y,w,h), crop_mask: np.uint8}]`. It uses Ultralytics `predict(conf, iou=0.45, max_det=50, retina_masks=True)` under a lock, and reports `found` (pre-cap count).
- Modify: `backend/tilapiers/vision/pipeline.py`: **append** `process_batch_photo(img, t, segmenter, screener, annotated_path, seg_conf=0.65) -> dict`, same flow, ordering, statuses and result shape as Task 3. `process_photo` is not touched.
- Modify: `backend/tilapiers/config.py`: add `seg_weights` (env `TILAPIERS_SEG_WEIGHTS`, default `backend/models/yolo11s_batch_seg.pt`).
- Modify: `backend/tilapiers/db.py`: `capture_mode` in `CREATE TABLE rounds` + `_add_capture_mode()` called from `migrate_legacy()`.
- Modify: `backend/tilapiers/services.py`: `create_round` accepts `capture_mode` ∈ {single, batch} (default single, else `Invalid`). Add `upload_batch_photo(round_id, data) -> {batch, round}` and `delete_batch(round_id, batch_id)`. `get_round` adds `batches`. A lazy `self.segmenter`.
- Modify: `backend/tilapiers/api.py`: `RoundIn.capture_mode: Literal['single','batch'] = 'single'`. Add `POST /rounds/{id}/batch-photo` (same 20 MB limit as `upload_photo`) and `DELETE /rounds/{id}/batches/{batch_id}`. `/system` reports seg model availability.
- Tests (Codex, Task 8): `backend/tests/test_batch.py`.

- [ ] `cd backend && python -m pytest -q`. Expected: all existing tests pass. Then run a smoke: `upload_batch_photo` on the 6-fish montage returns `fish_count == 6`.

### Task 5: JS bridge + pure batch post-processing

**Files:**
- Create: `frontend/src/lib/batchPostProcess.js`
- Modify: `frontend/src/lib/aquaVision.js` (additive)

**Interfaces — Produces:**
- `DEFAULT_SEG_CONF = 0.65`, `MAX_BATCH_FISH = 50`, `BATCH_STATUSES = ['Healthy','Flagged','Not screened']`
- `batchStatusOf(cls: string|null) -> 'Healthy'|'Flagged'|'Not screened'`
- `normalizeBatchResult(raw) -> { ok, fish_count, healthy_count, flagged_count, fish:[{index,box,seg_conf,cls,conf,status}], annotated, reasons, quality }`. It drops malformed fish, caps at 50, maps unknown `cls` to `null`/`Not screened`, recomputes the counts from `fish` (it never trusts native counts) and re-indexes 1..N.
- `summarizeBatch(fish) -> { fish_count, healthy_count, flagged_count, unscreened_count }`
- `formatBatchAnswer(summary) -> "6 fish counted · 4 Healthy · 2 Flagged"` (`· 1 not screened` is appended only when > 0; singular `1 fish counted`).
- `normalizeProcessBatchPhotoOptions(opts) -> { photoPath, annotatedPath, segConf, detConf }` (the same NUL/empty/range checks as the single-photo options).
- `aquaVision.processBatchPhoto(opts)`: throws `AquaVisionUnavailableError` on web.

- [ ] `npm test && npm run lint && npm run typecheck`. Expected: pass. The new tests come from Codex.

### Task 6: Offline SQLite engine

**Files:**
- Modify: `frontend/src/offline/schema.js`: `capture_mode` column in `CREATE TABLE rounds` + an idempotent `ALTER` inside `migrateSchema()`.
- Modify: `frontend/src/offline/localApi.js`: `createRound` accepts/validates `capture_mode`. Add `uploadBatchPhoto(roundId, formDataOrFile)` and `deleteBatch(roundId, batchId)`. `getRound` adds `batches`. Routes: `POST /api/rounds/:id/batch-photo` and `DELETE /api/rounds/:id/batches/:batchId`. `photoStore` paths `round{r}/batch{stamp}.jpg` / `_annotated.jpg`.
- Modify: `frontend/src/offline/photoStore.js` only if a batch path helper is needed.

Flow of `uploadBatchPhoto`: validate the round (draft + batch mode) and the size (20 MB). Save the raw photo, call `vision.processBatchPhoto`, then `normalizeBatchResult`. Insert the fish and photo rows; on any error, delete the inserted fish rows (photos cascade) and both files, then rethrow. After that, `deriveFish` each, and return `{ batch, round }`. `batch.id` = the ms stamp string. `n` = the ordinal by stamp.

- [ ] `npm test`. Expected: the existing `localApi.test.js` passes unchanged.

### Task 7: UI (NewRound toggle + Round batch view)

**Files:**
- Modify: `frontend/src/pages/NewRound.jsx`: add `form.capture_mode` (default `'single'`). A `Segmented` named "Capture mode" with options **Single fish** (`Fish` icon) / **Batch photo** (`Images` icon) sits directly above the `.scan-go` block, and the POST includes `capture_mode`.
- Modify: `frontend/src/pages/Round.jsx`: when `round.capture_mode === 'batch'` and the round is a draft, render `<BatchCapture>` instead of `<Capture>`. `Results` stays shared.
- Create: `frontend/src/components/BatchCapture.jsx`. It is one card, built like this:
  - A 56 px **Take batch photo** button: `fishCamera.captureFishPhoto` natively, a hidden `<input type=file accept=image/* capture=environment>` on web. While busy it shows a spinner and the live text "Counting and screening fish…".
  - Answer block: `<p role="status" class="batch-answer">` showing `formatBatchAnswer` in large type.
  - The annotated image via `ApiMedia`, `width:100%; height:auto`.
  - `<Disclosure summary="Fish list (N)">` holding an `<ol>`. Each item is ≥44 px tall: `#1` · `Healthy` · `92%`, with a status pill using the existing `Status` colours.
  - Earlier batches (`B1`, `B2` …) are collapsed below, each with a **Delete batch** (confirm) action.
- Modify: `frontend/src/styles.css`: `.batch-*` rules only. `min-width:0`/`overflow-wrap:anywhere` keep 390 px free of horizontal scroll.
- Modify: `frontend/package.json` `lint` script: add `src/components/BatchCapture.jsx`.

- [ ] `npm run build && npm run lint`. Expected: pass. Then `npm run e2e`: existing specs pass, including `frozen-pages`.

### Task 8: QA (Codex `gpt-6.2-sol`, reasoningEffort high, TEST FILES ONLY) + read-only review

Codex writes and runs:
- `frontend/src/lib/batchPostProcess.test.js`: normalize/cap/re-index/count/format/options validation.
- `frontend/src/lib/aquaVision.test.js` additions: web rejection + native dispatch of `processBatchPhoto`.
- `frontend/src/offline/localApi.test.js` additions: capture_mode validation; batch upload insert + rollback on vision error; reject in single/completed rounds; `batches` view; `deleteBatch`; a legacy DB without `capture_mode` migrates and reads `single`.
- `backend/tests/test_batch.py`: 0 fish, 6-fish montage, 50-cap via a fake segmenter, edge/tiny box, single-mode rejection, migration of a pre-batch DB, backup→restore round-trip.
- `scripts/tests/test_export_seg_onnx.py`: `decode_seg` on synthetic tensors (letterbox unpad, NMS, cap, mask crop).
- `frontend/e2e/batch.spec.js`: create a batch round, upload the montage via file input, and see the answer block + numbered list. axe and `scrollWidth <= clientWidth` at 390 and 1280.
- Runs `npm test`, `npm run lint`, `npm run typecheck`, `npm run e2e`, `pytest`. Then a read-only security/memory/ProGuard review of `git diff main...feat/batch-mode`.

### Task 9: Final verify (Claude)

- [ ] Fix Codex findings (production code), then re-run every suite.
- [ ] `cd frontend && npm run build && npx cap sync android && cd android && .\gradlew assembleRelease`
- [ ] ProGuard: `mapping.txt` shows `com.aquascan.mobile.vision.OnnxBatchSegmenter -> com.aquascan.mobile.vision.OnnxBatchSegmenter` (unrenamed) and the same for `AquaVisionPlugin`/`BatchPipeline`. The APK contains `assets/models/yolo11s_batch_seg.onnx` stored uncompressed (`unzip -v`, method `Stored`).
- [ ] `apksigner verify --verbose --print-certs app-release.apk`. Expected: v2/v3 `true`, with the cert matching the permanent release key.
- [ ] If `adb devices` lists a phone: `adb install -r`, `adb logcat -b crash -c`, launch, a smoke run of a single round and a batch round, then `adb logcat -d -b crash` (expected empty).
- [ ] Report: changed files (production vs test), parity table, APK path + size, apksigner/adb output, test results. **No commit/push without asking.**
