"""Per-photo and per-fish processing (paper Figures 4, 9 and 10).

quality check -> disease screening on the whole photo -> annotated photo. There
is no sampling board: length and weight come from the manual ruler and scale
fields, never from the photo. Quality problems are reported as notes; the photo
is still screened.
"""

import cv2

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
