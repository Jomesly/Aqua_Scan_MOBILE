"""Fish Health Monitoring rules (paper Figure 11, steps 1-3).

Screening flags visible skin defects (skin erosion, red sores); it does not name
a disease and is not a diagnosis. A flagged fish needs action: set it apart and check it.
"""

from .thresholds import Thresholds

NORMAL = "Normal"
WATCH = "Watch"
REFER = "Needs action"
LEGACY_REFER = "Refer to technician"  # label stored by older versions; migrated on open
UNSCREENED = "Not screened"
INSUFFICIENT = "Insufficient data"
# Batch photo rounds identify and count tilapia only: no lesion screening, so no pond health verdict.
COUNT_ONLY = "Count only"
COUNTED = "Counted"
BATCH_NOTE = "Counted in a batch photo. Visual lesion screening runs automatically on single-fish photos."
HEALTHY = "Healthy"
EROSION = "Skin erosion"
RED_SORES = "Red sores"
DEFECT_CLASSES = (EROSION, RED_SORES)
CLASSES = (HEALTHY, *DEFECT_CLASSES)
# What each flag looks like on the fish, for reasons and help text.
DEFECT_DESCRIPTIONS = {
    EROSION: "worn or eroded skin, missing scales or pale patches",
    RED_SORES: "red, bleeding sores, ulcers or reddened fins",
}


def condition_factor(weight_g, length_cm):
    """Fulton's condition factor K = 100 * W(g) / L(cm)^3."""
    if weight_g is None or not length_cm or length_cm <= 0:
        return None
    return 100.0 * float(weight_g) / float(length_cm) ** 3


def fish_status(cls, conf, k, t=Thresholds()):
    if cls is None:
        return {"status": UNSCREENED, "reasons": ["No fish detected above the confidence threshold."]}
    reasons = []
    if cls in DEFECT_CLASSES:
        seen = f"{cls} ({DEFECT_DESCRIPTIONS[cls]})"
        if conf is not None and conf >= t.referral_conf:
            status = REFER
            reasons.append(f"{seen} flagged at {conf:.0%} confidence (referral cutoff "
                           f"{t.referral_conf:.0%}). Set the fish apart and check it closely.")
        else:
            status = WATCH
            reasons.append(f"Possible {seen}, below the referral cutoff.")
    else:
        status = NORMAL
        reasons.append("No visible defect flagged.")
    if k is None:
        reasons.append("K not measured (enter the scale weight and ruler length).")
    elif k < t.k_min or k > t.k_max:
        if status == NORMAL:
            status = WATCH
        reasons.append(f"Condition factor K {k:.2f} outside the accepted range {t.k_min:g} to {t.k_max:g}.")
    return {"status": status, "reasons": reasons}


def pond_status(statuses, t=Thresholds()):
    total = len(statuses)
    screened = [s for s in statuses if s in (NORMAL, WATCH, REFER)]
    n = len(screened)
    share_screened = round(n / total, 4) if total else 0.0
    if n == 0 or share_screened < t.min_screened_share:
        return {"status": INSUFFICIENT, "n": n, "watch_share": None, "refer_count": 0,
                "screened_share": share_screened}
    refer = sum(1 for s in screened if s == REFER)
    flagged = sum(1 for s in screened if s in (WATCH, REFER))
    share = flagged / n
    if refer >= 1 or share >= t.pond_refer_share:
        status = REFER
    elif share >= t.pond_watch_share:
        status = WATCH
    else:
        status = NORMAL
    return {"status": status, "n": n, "watch_share": round(share, 4), "refer_count": refer,
            "screened_share": share_screened}


def count_only_assessment(a, capture_mode="batch"):
    """A batch (count-only) round's assessment: tilapia count, no health verdict, nothing screened.

    Idempotent, and applied on read too, so v1.1.0 batch rounds (which screened each fish) never raise a
    health alert either. Readiness and weights are kept as computed.
    """
    a = dict(a or {})
    s = dict(a.get("summary") or {})
    n = int(s.get("tilapia_count") if s.get("tilapia_count") is not None and capture_mode == "auto" else (s.get("n_fish") or 0))
    a["health"] = {"status": COUNT_ONLY, "n": 0, "watch_share": None, "refer_count": 0, "screened_share": 0.0}
    s.update({"n_screened": 0, "tilapia_count": n, "single_fish_count": 0,
              "classes": {c: 0 for c in CLASSES}, "status_counts": {COUNTED: n}})
    a["summary"] = s
    a["capture_mode"] = capture_mode
    return a
