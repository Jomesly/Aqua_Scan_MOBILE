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


def process_photo(img, t, screener, annotated_path):
    q = quality.assess(img)
    reasons = [f"Quality note: {r}" for r in q["reasons"]]

    if not screener.available:
        dets = []
        reasons.append("Screening model unavailable: fish not screened.")
    else:
        dets = screener.predict(img, t.det_conf)
        if not dets:
            reasons.append(f"No fish class above the detection threshold ({t.det_conf:.0%}): fish not screened.")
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
    cv2.imwrite(str(annotated_path), vis, [cv2.IMWRITE_JPEG_QUALITY, 85])

    return {"ok": True, "reasons": reasons, "quality": q, "board": None, "outline": None, "detections": dets,
            "top": top, "length_cm": None, "area_cm2": None, "annotated": True}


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
STATUS_HEALTHY, STATUS_FLAGGED, STATUS_NOT_SCREENED = "Healthy", "Flagged", "Not screened"
STATUS_COLORS = {STATUS_HEALTHY: (80, 160, 40), STATUS_FLAGGED: (30, 30, 200), STATUS_NOT_SCREENED: (150, 150, 150)}
BLUR_KSIZE = 31
MIN_CROP_PX = 16


def _reading_order(fish, img_h):
    """Top-to-bottom in six horizontal bands, then left to right."""
    band = max(1.0, img_h / 6)
    return sorted(fish, key=lambda f: ((f["box"][1] + f["box"][3]) / 2 // band, (f["box"][0] + f["box"][2]) / 2))


def _screen_crop(img, f, t, screener):
    """Blur everything outside this fish's mask, screen the crop. Returns (cls, conf, dets in photo px)."""
    x, y, w, h = f["rect"]
    crop = img[y:y + h, x:x + w]
    focused = cv2.GaussianBlur(crop, (BLUR_KSIZE, BLUR_KSIZE), 0)
    inside = f["mask"] > 0
    focused[inside] = crop[inside]
    dets = screener.predict(focused, t.det_conf)
    disease = [d for d in dets if d["cls"] != HEALTHY]
    best = max(disease or dets, key=lambda d: d["conf"]) if dets else None
    return (best["cls"], best["conf"]) if best else (None, None)


def process_batch_photo(img, t, segmenter, screener, annotated_path, seg_conf=0.65):
    """Batch photo: count every tilapia (segmenter), screen each one on its own masked crop (screener).

    Mirrors BatchPipeline.kt. Quality problems are notes; nothing is rejected.
    """
    from .segmentation import MAX_BATCH_FISH

    q = quality.assess(img)
    reasons = [f"Quality note: {r}" for r in q["reasons"]]
    fish, found = [], 0
    if not segmenter.available:
        reasons.append("Batch model unavailable: fish not counted.")
    else:
        fish, found = segmenter.predict(img, seg_conf)
        if not fish:
            reasons.append(f"No tilapia found above the batch threshold ({seg_conf:.0%}): "
                           "spread the fish out on a plain surface and retake.")
        if found > MAX_BATCH_FISH:
            reasons.append(f"Showing the {MAX_BATCH_FISH} clearest fish of {found} found.")
        if fish and not screener.available:
            reasons.append("Screening model unavailable: fish counted but not screened.")

    out = []
    for i, f in enumerate(_reading_order(fish, img.shape[0]), start=1):
        bw, bh = f["box"][2] - f["box"][0], f["box"][3] - f["box"][1]
        cls = conf = None
        if screener.available and bw >= MIN_CROP_PX and bh >= MIN_CROP_PX:
            cls, conf = _screen_crop(img, f, t, screener)
        status = STATUS_NOT_SCREENED if cls is None else STATUS_HEALTHY if cls == HEALTHY else STATUS_FLAGGED
        out.append({**f, "index": i, "cls": cls, "conf": conf, "status": status})
    unscreened = sum(1 for f in out if f["status"] == STATUS_NOT_SCREENED)
    if screener.available and unscreened:
        reasons.append(f"{unscreened} fish not screened: no fish class above the detection threshold "
                       f"({t.det_conf:.0%}) or too small.")

    long_side = max(img.shape[:2])
    s = 1280 / long_side if long_side > 1280 else 960 / long_side if long_side < 960 else 1.0
    vis = cv2.resize(img, (round(img.shape[1] * s), round(img.shape[0] * s)),
                     interpolation=cv2.INTER_CUBIC if s > 1 else cv2.INTER_AREA) if s != 1 else img.copy()
    for f in out:
        contours, _ = cv2.findContours(f["mask"], cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        x, y = f["rect"][:2]
        scaled = [((c.reshape(-1, 2) + (x, y)) * s).astype(np.int32) for c in contours if len(c) >= 2]
        if scaled:
            cv2.polylines(vis, scaled, True, STATUS_COLORS[f["status"]], 3, cv2.LINE_AA)
    for f in out:  # tags last, so no outline crosses a number
        _tag(vis, f"#{f['index']}", int(f["box"][0] * s), int(f["box"][1] * s), STATUS_COLORS[f["status"]])
    annotated = bool(cv2.imwrite(str(annotated_path), vis, [cv2.IMWRITE_JPEG_QUALITY, 85]))

    public = [{"index": f["index"], "box": [round(v, 1) for v in f["box"]], "seg_conf": round(f["seg_conf"], 4),
               "cls": f["cls"], "conf": f["conf"], "status": f["status"]} for f in out]
    return {"ok": True, "fish_count": len(public),
            "healthy_count": sum(1 for f in public if f["status"] == STATUS_HEALTHY),
            "flagged_count": sum(1 for f in public if f["status"] == STATUS_FLAGGED),
            "fish": public, "annotated": annotated, "reasons": reasons, "quality": q}
