"""Per-photo and per-fish processing (paper Figures 4, 9 and 10).

quality check -> disease screening on the whole photo -> annotated photo. There
is no sampling board: length and weight come from the manual ruler and scale
fields, never from the photo. Quality problems are reported as notes; the photo
is still screened.
"""

import cv2
import numpy as np

from ..rules.health import EROSION, HEALTHY, RED_SORES
from . import quality

COLORS = {HEALTHY: (80, 160, 40), RED_SORES: (30, 30, 200), EROSION: (20, 120, 230)}


def _tag(img, text, x, y, color):
    """Text on a solid tag just above (x, y), or just below it at the top edge, so it reads on any photo."""
    (tw, th), base = cv2.getTextSize(text, cv2.FONT_HERSHEY_SIMPLEX, 0.7, 2)
    ty = y - 6 if y - th - base - 6 >= 0 else y + th + 8
    cv2.rectangle(img, (x, ty - th - 4), (x + tw + 8, ty + base), color, -1)
    cv2.putText(img, text, (x + 4, ty), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255, 255, 255), 2, cv2.LINE_AA)


def _finish_single_photo(img, q, dets, screener_available, det_conf, annotated_path):
    reasons = [f"Quality note: {r}" for r in q["reasons"]]
    if not screener_available:
        reasons.append("Screening model unavailable: fish not screened.")
    elif not dets:
        reasons.append(f"No fish class above the detection threshold ({det_conf:.0%}): fish not screened.")
    # A defect box wins over a whole-fish Healthy box in the same photo, as it does
    # across the two sides (paper Step 10): missing a defect is the costlier error.
    disease = [d for d in dets if d["cls"] != HEALTHY]
    best = max(disease or dets, key=lambda d: d["conf"]) if dets else None
    top = {"cls": best["cls"], "conf": best["conf"]} if best else None

    # Draw on a copy sized for the screen (long side 960-1280 px), so labels stay readable on small photos.
    long_side = max(img.shape[:2])
    s = 1280 / long_side if long_side > 1280 else 960 / long_side if long_side < 960 else 1.0
    vis = cv2.resize(img, (round(img.shape[1] * s), round(img.shape[0] * s)),
                     interpolation=cv2.INTER_CUBIC if s > 1 else cv2.INTER_AREA) if s != 1 else img.copy()
    for d in sorted(dets, key=lambda d: d is best):
        x1, y1, x2, y2 = (int(v * s) for v in d["box"])
        color = COLORS.get(d["cls"], (200, 200, 200))
        cv2.rectangle(vis, (x1, y1), (x2, y2), color, 3 if d is best else 1)
        _tag(vis, f"{d['cls']} {d['conf']:.0%}", x1, y1, color)
    annotated = bool(cv2.imwrite(str(annotated_path), vis, [cv2.IMWRITE_JPEG_QUALITY, 85]))

    return {"ok": True, "reasons": reasons, "quality": q, "board": None, "outline": None, "detections": dets,
            "top": top, "length_cm": None, "area_cm2": None, "annotated": annotated}


def process_photo(img, t, screener, annotated_path):
    q = quality.assess(img)
    screener_available = bool(screener is not None and screener.available)
    dets = screener.predict(img, t.det_conf) if screener_available else []
    return _finish_single_photo(img, q, dets, screener_available, t.det_conf, annotated_path)


def merge_sides(results):
    """Combine both photos of a fish (paper Figure 10, steps 6 and 10)."""
    good = [r for r in results if r and r.get("ok")]
    tops = [r["top"] for r in good if r.get("top")]
    disease = [x for x in tops if x["cls"] != HEALTHY]
    pick = max(disease or tops, key=lambda x: x["conf"]) if tops else None
    lengths = [r["length_cm"] for r in good if r.get("length_cm") is not None]
    areas = [r["area_cm2"] for r in good if r.get("area_cm2") is not None]
    return {"cls": pick["cls"] if pick else None, "conf": pick["conf"] if pick else None,
            "length_cm": round(sum(lengths) / len(lengths), 2) if lengths else None,
            "area_cm2": round(sum(areas) / len(areas), 2) if areas else None,
            "sides": len(good)}


# ------------------------------------------------------------------ batch photo mode
# Batch mode identifies and counts tilapia only. Visual lesion screening stays in single-fish mode.
BATCH_CLASS = "Tilapia"
STATUS_COUNTED = "Counted"
# Legacy v1.1.0 batch statuses, kept so older rounds still read.
STATUS_HEALTHY, STATUS_FLAGGED, STATUS_NOT_SCREENED = "Healthy", "Flagged", "Not screened"
OUTLINE_COLOR = (208, 224, 64)  # BGR aqua (#40E0D0), crisp on water, trays and skin
OUTLINE_SHADOW = (40, 40, 40)   # dark underlay so the aqua line reads on bright backgrounds too
TAG_COLOR = (128, 128, 0)       # BGR deep teal (#008080) behind white numbers
TAG_FONT_SCALE = 0.8


def _reading_order(fish, img_h):
    """Top-to-bottom in six horizontal bands, then left to right."""
    band = max(1.0, img_h / 6)
    return sorted(fish, key=lambda f: ((f["box"][1] + f["box"][3]) / 2 // band, (f["box"][0] + f["box"][2]) / 2))


def _mask_centroid(f):
    """Centroid of the fish mask in photo px; the box centre when the mask is empty."""
    m = cv2.moments(f["mask"], True)
    if m["m00"] > 0:
        return f["rect"][0] + m["m10"] / m["m00"], f["rect"][1] + m["m01"] / m["m00"]
    return (f["box"][0] + f["box"][2]) / 2, (f["box"][1] + f["box"][3]) / 2


def _overlaps(a, b):
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


def place_tags(centres, sizes, img_w, img_h):
    """Tag rectangles (x0, y0, x1, y1) centred on each fish, clamped inside the image.

    A tag that would overlap an earlier one is moved down/up in steps of its own height (+2 px) until it is
    clear; if no step is clear within 8 tries it keeps its first position. Mirrors BatchPipeline.placeTags.
    """
    placed = []
    for (cx, cy), (w, h) in zip(centres, sizes):
        w, h = min(w, img_w), min(h, img_h)

        def at(dy, w=w, h=h, cx=cx, cy=cy):
            x0 = min(max(int(round(cx - w / 2)), 0), img_w - w)
            y0 = min(max(int(round(cy - h / 2 + dy)), 0), img_h - h)
            return (x0, y0, x0 + w, y0 + h)

        pick = at(0)
        step = h + 2
        for k in range(9):
            dy = 0 if k == 0 else ((k + 1) // 2) * step * (1 if k % 2 else -1)
            cand = at(dy)
            if not any(_overlaps(cand, p) for p in placed):
                pick = cand
                break
        placed.append(pick)
    return placed


def _tag_size(text):
    (tw, th), base = cv2.getTextSize(text, cv2.FONT_HERSHEY_SIMPLEX, TAG_FONT_SCALE, 2)
    return tw + 10, th + base + 8, th, base


def _finish_batch_photo(img, q, fish, found, seg_conf, annotated_path, segmenter_available=True):
    from .segmentation import MAX_BATCH_FISH

    reasons = [f"Quality note: {r}" for r in q["reasons"]]
    if not segmenter_available:
        reasons.append("Batch model unavailable: fish not counted.")
    else:
        if not fish:
            reasons.append(f"No tilapia found above the batch threshold ({seg_conf:.0%}): "
                           "spread the fish out on a plain surface and retake.")
        if found > MAX_BATCH_FISH:
            reasons.append(f"Showing the {MAX_BATCH_FISH} clearest fish of {found} found.")

    out = [{**f, "index": i} for i, f in enumerate(_reading_order(fish, img.shape[0]), start=1)]

    long_side = max(img.shape[:2])
    s = 1280 / long_side if long_side > 1280 else 960 / long_side if long_side < 960 else 1.0

    def half_up(v):  # Kotlin roundToInt: halves round up, so both platforms draw the same size
        return max(1, int(np.floor(v + 0.5)))

    vis = cv2.resize(img, (half_up(img.shape[1] * s), half_up(img.shape[0] * s)),
                     interpolation=cv2.INTER_CUBIC if s > 1 else cv2.INTER_AREA) if s != 1 else img.copy()
    vh, vw = vis.shape[:2]
    for f in out:
        contours, _ = cv2.findContours(f["mask"], cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        x, y = f["rect"][:2]
        scaled = [((c.reshape(-1, 2) + (x, y)) * s).astype(np.int32) for c in contours if len(c) >= 2]
        if scaled:
            cv2.polylines(vis, scaled, True, OUTLINE_SHADOW, 5, cv2.LINE_AA)
            cv2.polylines(vis, scaled, True, OUTLINE_COLOR, 3, cv2.LINE_AA)
    # Tags last, at each fish's mask centroid, so no outline crosses a number and neighbours do not pile up.
    texts = [f"#{f['index']}" for f in out]
    metrics = [_tag_size(tx) for tx in texts]
    centres = [(cx * s, cy * s) for cx, cy in (_mask_centroid(f) for f in out)]
    rects = place_tags(centres, [(m[0], m[1]) for m in metrics], vw, vh)
    for tx, (x0, y0, x1, y1), (_, _, _, base) in zip(texts, rects, metrics):
        cv2.rectangle(vis, (x0, y0), (x1 - 1, y1 - 1), TAG_COLOR, -1)
        cv2.rectangle(vis, (x0, y0), (x1 - 1, y1 - 1), (255, 255, 255), 1)
        cv2.putText(vis, tx, (x0 + 5, y1 - base - 4), cv2.FONT_HERSHEY_SIMPLEX, TAG_FONT_SCALE,
                    (255, 255, 255), 2, cv2.LINE_AA)
    annotated = bool(cv2.imwrite(str(annotated_path), vis, [cv2.IMWRITE_JPEG_QUALITY, 85]))

    public = [{"index": f["index"], "box": [round(v, 1) for v in f["box"]], "seg_conf": round(f["seg_conf"], 4),
               "cls": BATCH_CLASS, "conf": round(f["seg_conf"], 4), "status": STATUS_COUNTED} for f in out]
    return {"ok": True, "fish_count": len(public), "fish": public, "annotated": annotated, "reasons": reasons,
            "quality": q}


def process_batch_photo(img, t, segmenter, annotated_path, seg_conf=0.45):
    """Batch photo: identify and count every tilapia with the segmenter. No lesion screening.

    Mirrors BatchPipeline.kt. Quality problems are notes; nothing is rejected. `t` keeps the call shape of
    process_photo and is not used.
    """
    q = quality.assess(img)
    seg_available = bool(segmenter is not None and segmenter.available)
    fish, found = segmenter.predict(img, seg_conf) if seg_available else ([], 0)
    return _finish_batch_photo(img, q, fish, found, seg_conf, annotated_path, segmenter_available=seg_available)


# ------------------------------------------------------------------ automatic single-vs-batch mode
AUTO_HEALTHY_CONF = 0.45
AUTO_DEFECT_CONF = 0.45
AUTO_DEFECT_MAX_CONF = 0.55
AUTO_HEALTHY_AREA_RATIO = 0.30
AUTO_MAX_SEG_OVERRIDE = 4


def _box_area_ratio(det, img_area):
    box = det.get("box") if isinstance(det, dict) else None
    if not box or len(box) < 4:
        return 0.0
    w = max(0.0, float(box[2]) - float(box[0]))
    h = max(0.0, float(box[3]) - float(box[1]))
    return (w * h) / img_area


def decide_auto_mode(seg_boxes, scr_dets, img_width, img_height):
    """Deterministic Single-Fish vs. Batch-Photo decision rule.

    Mirrors AutoPipeline.decideAutoMode() in Kotlin and decideAutoMode() in batchPostProcess.js.
    """
    seg_count = len(seg_boxes)
    if seg_count <= 1:
        return "single"

    img_area = max(1.0, float(img_width) * float(img_height))
    healthy_dets = [d for d in scr_dets if d.get("cls") == HEALTHY and float(d.get("conf", 0.0)) >= AUTO_HEALTHY_CONF]
    defect_dets = [d for d in scr_dets if d.get("cls") != HEALTHY and float(d.get("conf", 0.0)) >= AUTO_DEFECT_CONF]

    if (len(healthy_dets) == 1
            and _box_area_ratio(healthy_dets[0], img_area) >= AUTO_HEALTHY_AREA_RATIO
            and seg_count <= AUTO_MAX_SEG_OVERRIDE):
        return "single"

    if (len(defect_dets) >= 1
            and max(float(d.get("conf", 0.0)) for d in defect_dets) >= AUTO_DEFECT_MAX_CONF
            and len(healthy_dets) == 0
            and seg_count <= AUTO_MAX_SEG_OVERRIDE):
        return "single"

    return "batch"


def process_auto_photo(img, t, screener, segmenter, annotated_path, seg_conf=0.45):
    """Run segmenter and screener on one decoded photo, choose Single vs Batch, and annotate only the winner.

    Mirrors AutoPipeline.processAutoPhoto() in Kotlin.
    """
    q = quality.assess(img)
    screener_available = bool(screener is not None and screener.available)
    seg_available = bool(segmenter is not None and segmenter.available)

    if not seg_available:
        dets = screener.predict(img, t.det_conf) if screener_available else []
        single = _finish_single_photo(img, q, dets, screener_available, t.det_conf, annotated_path)
        return {"mode": "single", "single": single}

    seg_fish, found = segmenter.predict(img, seg_conf)
    dets = screener.predict(img, t.det_conf) if screener_available else []
    mode = decide_auto_mode([f["box"] for f in seg_fish], dets, img.shape[1], img.shape[0])
    if mode == "batch":
        batch = _finish_batch_photo(img, q, seg_fish, found, seg_conf, annotated_path, segmenter_available=True)
        return {"mode": "batch", "batch": batch}
    single = _finish_single_photo(img, q, dets, screener_available, t.det_conf, annotated_path)
    return {"mode": "single", "single": single}
