# Tilapiers: final presentation and demo rehearsal

Prepared 6 November 2026. Target duration: **9 minutes 20 seconds**, leaving 40 seconds before the 10-minute limit. These are rehearsal cues: explain the ideas in your own English during the presentation instead of reading this document.

## What the audience should understand

Tilapiers helps a pond operator record a sampling round, screen photographed Nile tilapia for visible defects with immediate output, and review pond health, estimated weight, harvest readiness, and exports from one operator account.

Show one connected workflow: **pond overview → scan → immediate fish output → saved results & round CSV export → optional verified check → results & accuracy / settings**.

Use two distinct demonstrations:

- **Live screening:** upload the included public test photos without a board. Show actual model processing, immediate fish results, saved results, optional verified check, and round CSV export. Length, estimated weight and K are unavailable; harvest readiness is Insufficient data. This is expected.
- **Growth and readiness:** open the seeded pond history and explain its example measurements and five readiness indicators. Say “demo records.” This does not demonstrate new measurements from the public photos.

If you want to demonstrate live length and weight measurement too, first rehearse with your own real fish photos on the correctly calibrated board. No verified real board-photo pair was established in this rehearsal, so that live measurement demonstration remains to be checked.

## Prepare before recording

1. Connect the laptop to its charger. Close notifications and unrelated tabs. Use the same laptop and screen size you will use for recording.
2. From the project folder, run:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\run-demo.ps1
   ```

   Wait for `Application startup complete`. Keep the terminal running. Open `http://127.0.0.1:8000`.

   Do not start a second server on port 8000. If you deliberately need a fresh **demo database**, first stop the existing server with Ctrl+C, back up records you need, and only then use `-Reset`. Reset removes the existing demo database and uploaded demo photos.

3. Log in using **Use demo account**, then **Log in**. Manual credentials: `operator` / `operator123`.
4. Open **Ponds → Add pond** and create a separate pond named **Presentation screening**. Leave unknown stocking and count values blank. This keeps the new screening round separate from the seeded ponds you will use to explain growth.
5. Check the two seeded ponds. On a fresh demo database, Pond 1 shows Normal / Ready and Pond 2 shows Refer to technician / Approaching. Check the actual screen before promising a particular result if the database has been changed.
6. Open `docs/demo-photos/` in File Explorer. Identify these four files:
   - `fish5-no-defect-sideA.jpg`
   - `fish5-no-defect-sideB.jpg`
   - `fish1-skin-erosion-sideA.jpg`
   - `fish1-skin-erosion-sideB.jpg`
7. Keep `fish3-red-sores-sideA.jpg` and `fish3-red-sores-sideB.jpg` for an optional third example. Use it only if you remain within time.
8. These are public demonstration inputs. Their A/B filenames organize upload slots; do not assert that their specimen identity or pairing has been independently verified. Actual field collection must photograph both sides of the same fish.
9. Practise the full workflow once. Public test photographs can display quality notes while still being screened. In sampling-board mode, failed quality or marker checks require a retake.
10. Test your recording tool with a 20-second clip. Confirm that the app, cursor, each speaker and microphone audio are captured. All members must be present; use cameras and unmute while speaking as much as possible, as instructed.
11. Log out after preparation. Start recording on the title slide or `/welcome`.

The **Use demo account** button on the login page fills the form; you must still press **Log in**.

## Timed presentation and exact demo clicks

Use these four presenter roles until the actual member count and assignments are confirmed. Combine roles for fewer members or split the introduction and conclusion for more. Every member should have a substantive part and introduce themselves before speaking.

### 0:00–1:15 — Presenter A: introduction and problem

Show the title and problem slides. Everyone is present in the recording.

Opening rehearsal cue:

> “Good day. I'm [full name], and I will introduce Tilapiers. Our system supports Nile tilapia monitoring by organizing fish photographs, screening visible defects, and presenting weight and harvest-readiness information.”

Explain who uses it and why consistent sampling records matter. State the three modules: health monitoring, weight estimation and harvest readiness. Avoid reading the long thesis title word for word.

Memory cues: **operator — scan — immediate output**.

### 1:15–2:00 — Presenter B: how the program works

Introduce yourself: “I'm [full name], and I will explain how our Python program processes the sampling records.”

Use one architecture slide. Describe the working implementation:

> “The React interface sends requests to our Python FastAPI backend. With a sampling-board photograph, image processing checks the photo, detects the corner markers and measures the fish outline. YOLO screens visible defects. Regression estimates weight, and rules combine the measurements into pond statuses. SQLite stores the records locally.”

The currently loaded detector is **YOLOv8s**. The outline uses **classical image processing**. If the project title mentions YOLO26, explain that it is the proposed framework and identify the detector actually deployed in this prototype. Do not describe YOLO26 or segmentation weights as installed when they are not.

Memory cues: **photo — Python processing — stored result**.

### 2:00–2:45 — Presenter C: login and pond overview

Introduce yourself: “I'm [full name], and I will demonstrate the sampling workflow.”

1. Open **Log in**. Click **Use demo account**, then **Log in** (`operator` / `operator123`).
2. Point out the Dashboard's ponds and their health/readiness statuses.
3. Open **Pond 1 - Earthen (demo)**.
4. Show average weight, growth history and the five harvest indicators: target-size share, weight uniformity, growth, mean K and days of culture.
5. Explain that Ready requires all five indicators plus Normal pond health. Point out the **Demo data** label.

Rehearsal cue:

> “These are seeded example records showing several sampling rounds. Readiness combines five indicators and checks pond health. This is decision support; the operator and BFAR technician make the final harvest decision.”

Do this before the live upload so the audience sees the complete measurement/history module while its source is clear.

### 2:45–5:15 — Presenter C: create a round and upload two examples

1. Go to **Scan** in the navigation.
2. Select **Presentation screening**.
3. Keep the current sampling date. Leave unknown Days of culture and Stocked or counted fish values blank. Select the capture condition only if known; explain that these are public test inputs. Add a note such as **Public photo screening demonstration**.
4. Under **Photo source**, choose **Public / test photos (no board)**. This is essential: these photographs have no board markers.
5. Click **Start round**, then **Add fish**.
6. Click **Side A** and choose `fish5-no-defect-sideA.jpg`. Wait until “Checking and screening…” disappears.
7. Upload `fish5-no-defect-sideB.jpg` in **Side B**, then wait again. Point out **2 of 2 photos**.
8. Explain Healthy / Normal: no visible defect was flagged in these inputs. Confidence is a model score for the detection, not overall system accuracy.
9. Click **Add fish** again. Upload `fish1-skin-erosion-sideA.jpg` and `fish1-skin-erosion-sideB.jpg` into the new fish's A/B slots, waiting after each upload.
10. Show the marked photograph, immediate Skin erosion label, Refer to technician status, and “Board off: no size or weight” note right below the photo slots. Distinguish the **screening class** from the **action status**.
11. Leave Scale weight and Ruler total length blank because no physical measurements are known for these public inputs.

Rehearsal cues:

> “We are using public test photographs, so I selected screening without a board. The model flags visible defects, while the health rules decide whether the fish needs attention.”

> “The first example has no visible defect flagged. The next example is flagged for skin erosion and referred for technician review.”

Current checked outputs on 6 November 2026:

- `fish5-no-defect` A/B: **Healthy → Normal**, merged confidence **94.22%**.
- `fish1-skin-erosion` A/B: **Skin erosion → Refer to technician**, merged confidence **79.16%**.
- Optional `fish3-red-sores` A/B: **Red sores → Refer to technician**, merged confidence **97.13%**.

Those are the final combined outputs after both slots were uploaded using the current weights and default cutoffs. Read the actual result on screen if settings change; do not memorize confidence percentages as a required outcome. Public demo examples may overlap training data and do not establish independent accuracy.

### 5:15–5:45 — Presenter C: save and explain the summary

1. Confirm both fish have two accepted photos.
2. Click **Complete round (2/2)** and accept the confirmation.
3. Show the saved fish results and pond health summary.
4. Explain **Insufficient data** for harvest readiness and missing weight/length: no calibrated image scale is available. This is expected behavior.
5. Open the pond through its link and show the new entry in **Sampling-round history**, if time allows.

Rehearsal cue:

> “Completing the round saves its results. Because these photos have no calibrated board, the program leaves measurement-based results unavailable. It does not invent a weight or harvest recommendation.”

Memory cues for the complete scan demo: **pond — both slots — immediate output — save**.

### 5:45–6:45 — Presenter D: optional verified check and round CSV export

Introduce yourself: “I'm [full name], and I will demonstrate recording a verified check, exporting the round, and reviewing our evaluation.”

1. On the completed round page, click **Export this round (CSV)** to show round-scoped CSV export.
2. In the **Sampled fish** table, find the flagged fish and open its **Your check** dropdown.
3. Select the visible-defect option that matches your demonstration observation, e.g. **Skin erosion**.
4. Optionally expand **Your pond check (optional)** to show how an independent pond health/readiness check can be recorded for evaluation.

Rehearsal cue:

> “Because Tilapiers uses a single operator account, there is no separate review queue to log into. You can still record an optional verified check per fish or per round so we have ground-truth labels for accuracy evaluation.”

A saved check does not automatically clear pond health or authorize harvest. For actual evaluation, record an independent check before seeing the system's result where possible; a presenter copying the model result is not independent ground truth.

### 6:45–7:35 — Presenter D: results & accuracy (evaluation)

1. Open **Settings**, then click **Open results** on the **Results & accuracy** card (`/evaluation`).
2. Point out **Deployed screening model** and distinguish detector benchmarks from current agreement statistics.
3. Briefly explain precision (correctness of flagged detections) and recall (how many reference detections are found). Do not call either one overall system accuracy.
4. Point out **Include demo data**. Turn it off to show the distinction between example records and non-seeded records; do not describe a public-photo rehearsal or simulated check as field validation just because it is not seeded.
5. Click **Fish CSV** to demonstrate a full exported record. You do not need to open a spreadsheet during the timed presentation.

Rehearsal cue:

> “The page separates detector benchmarks, agreement with your recorded checks and measurement errors. We distinguish seeded examples from field evidence. Our demonstration shows the workflow; independent evaluation is needed to support performance claims.”

The benchmark tables are stored study results, not tests rerun by the live upload. The training-curve statistics are validation metrics, not a substitute for held-out test performance. Do not describe synthetic/demo weight-fit results as field accuracy. Red-sores screening is a known weaker class in the stored benchmark despite the high confidence on this particular example.

### 7:35–8:10 — Presenter D: ponds and settings

1. Open **Ponds** to show pond creation, editing, and archiving.
2. Open **Settings**.
3. Briefly show **Cutoffs**, **Weight model**, **Board**, **Backup**, and **Pages**.
4. If time permits, click **Backup → Download backup**. Keep restoration for rehearsal or a later question; it replaces current records.

Rehearsal cue:

> “Everything is managed from one operator account: ponds under Ponds, and cutoffs, the weight model, printable sampling board, backups and help pages under Settings. The board establishes image scale; saved records and exports support later review.”

Do not spend the main demo refitting the weight model, changing cutoffs or restoring backups. Those actions change later results. Demonstrate them separately if specifically requested, after rehearsing the exact action.

### 8:10–9:20 — Presenter A/B: limits, contribution and close

Return to the final slide. Give the concrete contribution and current limits:

> “Tilapiers connects sampling, immediate visible-defect screening, recorded measurements, optional verified checks and exports in one single-operator workflow. In this prototype, the deployed detector is YOLOv8s and the fish outline uses classical image processing. Our next validation step is independent local fish data and technician-confirmed cutoffs. The system supports human judgment and does not diagnose a disease or decide when to harvest.”

If asked about fin lesions: **the current model does not separately classify fin versus body lesions**. Its current visible outputs are Healthy, Skin erosion and Red sores. Do not present the earlier fin-only dataset merge or new training split as completed work; no new fin-specific model was established here.

Close with thanks and invite questions only if the instructor provides a separate question period. Finish the presentation by **9:20**; the remaining 40 seconds are for normal pauses and transitions.

## Six-slide outline

1. Title, names and one-sentence purpose.
2. Problem, intended users and the three objectives.
3. Current architecture: React → Python FastAPI → image processing / YOLOv8s / regression / rules → SQLite.
4. Demo agenda: pond history → live screening → save → review.
5. Evaluation: source of evidence, key verified results and current limitations.
6. Contribution, next validation step and closing.

Use short keywords and screenshots. Practise the opening and handoff sentences; do not put a full script on slides and read it. Every member should explain what an action means, not only name buttons.

## Likely questions and short answers

- **Does it diagnose Aeromonas or TiLV?** No. Those names are training labels; the deployed interface reports visible signs as Red sores and Skin erosion. Diagnosis requires an appropriate expert process.
- **Can it distinguish a fin lesion from a body lesion?** No separate location class is implemented in the current model.
- **Why is weight blank on this example?** A public photo has no calibrated board scale. The program cannot derive a valid physical length and image-based weight from it.
- **How is weight estimated in board mode?** Marker scale supports length and area measurement, then the active regression model estimates weight. Scale weight is a separate reference measurement.
- **What is K?** The implemented condition factor is `K = 100 × weight(g) / length(cm)^3`. Explain whether the displayed weight is estimated or physically measured.
- **Why inspect both sides?** Visible signs may appear on one side. The implementation prioritizes an accepted defect flag over a Healthy flag when combining inputs.
- **How does Ready work?** Five indicators must pass and pond health must be Normal. Otherwise the app shows the applicable incomplete or health-review status.
- **Does it work without internet?** This local setup can run without internet after dependencies, the built frontend and model weights are installed. Rehearse that condition on the actual laptop.
- **Is 94% confidence 94% system accuracy?** No. Detection confidence concerns that prediction. Dataset evaluation and independently checked results measure performance.
- **Why does the title mention YOLO26?** Explain the proposed framework and the currently deployed YOLOv8s prototype honestly. Keep the presentation aligned with what is running.

## Checks completed for this guide

- Frontend production build: passed.
- Backend tests: **76 passed**, with one dependency deprecation warning.
- Actual deployed model through HTTP uploads: the three example pairs above returned the expected classes and statuses.
- Completed round saved and reloaded: passed.
- Operator login and optional verified check: passed.
- Evaluation, fish CSV, rounds CSV, board PDF and backup downloads: passed.
- Fresh isolated seeded overview: Pond 1 **Normal / Ready**, approximately **351.43 g** average; Pond 2 **Refer to technician / Approaching**, approximately **317.44 g** average.
- Checks used `backend/data/presentation-check`, separate from the normal demo database. Results: `docs/presentation-verification.json`.

These checks cover the build, tests and HTTP workflow. The collaborative browser snapshot timed out twice, so a full browser click-through and actual camera/recording check were not completed here. Rehearse the on-screen flow above before presenting. Successful checks do not guarantee every possible input or presentation environment will work.

The actual oral-presentation rubric file was not available in this conversation. This guide follows the instructions pasted by the student; reconcile it with the rubric when the file is available.

## Recording and submission

- Every member is present, introduces themselves before speaking, and has an assigned topic.
- Speak in English and explain from understanding; do not read these notes during the presentation.
- Keep the whole presentation within 10 minutes.
- Export the recording as **MP4**, then play it back to check picture, sound, duration and the ending.
- Leader submits the group slides as **PPTX or PDF** and the recorded **MP4** through the stated Canvas assessment.
- Name the video **GROUPNO_FINALPROJECT.MP4**, replacing GROUPNO with the real group number, e.g. **GROUP1_FINALPROJECT.MP4**.
- Stated deadline: **7 November 2026, 1:00 PM**. Aim to finish the upload before noon and verify the submitted files in Canvas.
