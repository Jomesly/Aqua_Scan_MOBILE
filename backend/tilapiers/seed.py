"""First-start data: an operator account, FAQ and About Us pages, and (demo mode only)
two example ponds with several completed sampling rounds. Everything the demo
creates is stored with source='demo' and labeled "Demo data" in the UI."""

import hashlib
import json
import math
import os
import random
from datetime import date, timedelta

from .rules import health

FAQS = """## Setting up the sampling station
1. Fix the phone on a stand, or hold it steady, so it points straight down at the fish.
2. Lay each sampled fish on a plain, matte surface in good, even light.
3. Keep the facility scale and a ruler next to the station.

## Taking the photographs
- Photograph **both sides** of every sampled fish: Side A and Side B.
- Fill most of the frame with the fish, **including the tail fin**.
- Avoid deep shade, direct glare and motion blur. If a photo has a quality problem, the app notes it under the result; retake it while the fish is still out.
- After the photos, weigh the fish on the facility scale and measure its total length with the ruler, then enter both values. Weight, length and the condition factor K come only from these values.

## Reading the Health status
- **Normal**: no visible defect was flagged and the condition factor is in range.
- **Watch**: a possible defect below the referral cutoff, or a condition factor outside the range.
- **Needs action**: a visible skin defect flagged at or above the referral cutoff. Set the fish apart and check it closely.
- Screening is **not a diagnosis** and does not name a disease. A confirmed diagnosis needs laboratory tests.

## What the defect flags mean
- **Skin erosion**: worn or eroded skin, missing scales or pale patches.
- **Red sores**: red, bleeding sores, ulcers or reddened fins.
- **Healthy**: no visible defect was flagged on the photographed sides.

## Reading the Harvest readiness status
- The status combines five indicators: the share of fish at the target size, weight uniformity (CV), growth, condition factor K, and days of culture.
- **Ready** is shown only when all five are met **and** the pond Health status is Normal. Otherwise the status reads *"Size reached - health review needed"*.
- The status describes the pond at the sampling round. It is not a harvest-date forecast, and the harvest decision stays with the caretaker.

## What do "provisional" and "demo data" mean?
- **Provisional cutoff**: the value has not been confirmed with BFAR yet.
- **Demo data**: example records created for presentations. They are never mixed into real results unless you choose to.
"""

ABOUT = """**Tilapiers** is a smart, web-based hybrid framework of YOLO detectors, regression models and rule-based logic. It supports health monitoring, weight tracking and harvest readiness assessment in outdoor Nile tilapia (*Oreochromis niloticus*) ponds.

It turns the caretaker's routine inspection into a standardized, recorded process. The only equipment it needs is a smartphone and the facility's scale and ruler. No sensors are installed at the ponds.

### Modules
- **Fish Health Monitoring**: flags visible skin defects on each sampled fish (skin erosion, red sores) and gives the fish and the pond a status: Normal, Watch or Needs action.
- **Fish Weight Tracking**: records each fish's scale weight and ruler length, computes the condition factor K, and gives the sample's average weight and the pond's biomass.
- **Harvest Readiness Assessment**: combines size, uniformity, growth, condition and days of culture into Not Ready, Approaching or Ready, with health as a clearance check.

### Researchers
John Lawrence S. Castillo · Nick Jamesly M. Figuracion · Ferdinand T. Masi Jr. · Julian J. Urbano
College of Computer Studies, Technological Institute of the Philippines, Quezon City
CS 307 Thesis · Adviser: Ms. Janice Capule · in cooperation with BFAR

*Tilapiers supports, and does not replace, the decisions of the caretaker.*
"""

# SHA-256 of the FAQ/About copy seeded by earlier versions (sampling board, "Refer to technician"), from both
# the server and the offline app. A stored page that matches exactly was never edited and is replaced with the
# current copy; an edited page keeps its text (the database migration only swaps the old status label).
LEGACY_SEED_SHA256 = {
    "b7178177894b46995292d55b7ff3a54b656fb81c6a735bb04ebdd6e0a6692fc1",  # server FAQs
    "6416e55f36532aae3aa18e47d53146c10f33dd3966172ca9add666a8688e0988",  # server About
    "5ed13c54a36769c549e2ace39e380cd94f5d7b79070d737ff6e79a7bd98a41d9",  # offline FAQs
    "7b41e90578dfd73e378b71a9f62058fa54fd25da0028766bb1136f2e5b0a8d89",  # offline About
}


def _is_legacy_seed(body):
    # The label migration (db.migrate_legacy) runs first and swaps the status label inside stored pages; undo it.
    original = (body or "").replace(health.REFER, health.LEGACY_REFER)
    return hashlib.sha256(original.encode("utf-8")).hexdigest() in LEGACY_SEED_SHA256


LEGACY_DEMO_USERNAMES = ("caretaker", "technician", "admin")


def seed_base(svc, demo=False):
    if not svc.db.one("SELECT id FROM users WHERE username = ?", ("operator",)):
        if demo:
            pw = "operator123"
        else:
            pw = (
                os.environ.get("TILAPIERS_OPERATOR_PASSWORD")
                or os.environ.get("TILAPIERS_ADMIN_PASSWORD")
                or "operator123"
            )
        svc.create_user({"username": "operator", "password": pw, "full_name": "Operator"})
    if demo:
        for legacy in LEGACY_DEMO_USERNAMES:
            row = svc.db.one("SELECT id FROM users WHERE username = ? AND active = 1", (legacy,))
            if row:
                svc.db.run("UPDATE users SET active = 0 WHERE id = ?", (row["id"],))
                svc.bump_session_epoch(row["id"])
    for key, title, body in (("faqs", "Frequently asked questions", FAQS), ("about", "About Tilapiers", ABOUT)):
        row = svc.db.one("SELECT body_md FROM content WHERE key = ?", (key,))
        if not row or _is_legacy_seed(row["body_md"]):
            svc.set_content(key, title, body)
    if demo and not svc.db.one("SELECT id FROM ponds LIMIT 1"):
        seed_demo(svc)


# (name, stocked count, days of culture per round, logistic growth: max g, rate, midpoint, CV, capture)
DEMO_PONDS = [
    ("Pond 1 - Earthen (demo)", 1500, [30, 60, 90, 120, 150], (450, 0.035, 110), 0.15),
    ("Pond 2 - Earthen (demo)", 1200, [30, 60, 90, 110], (480, 0.040, 90), 0.17),
]
CONDITIONS = ["open sunlight", "shade", "overcast"]
FISH_PER_ROUND = 20


def _mean_weight(day, params):
    top, rate, mid = params
    return top / (1 + math.exp(-rate * (day - mid)))


def seed_demo(svc):
    rng = random.Random(26)
    stocked = date.today() - timedelta(days=160)
    plan = []
    for p_i, (name, count, days, growth, cv) in enumerate(DEMO_PONDS):
        pond = svc.create_pond({"name": name, "location": "BFAR demo site", "setup": "Earthen pond",
                                "stocked_at": stocked.isoformat(), "stocked_count": count}, source="demo")
        for r_i, doc in enumerate(days):
            rnd = svc.create_round(pond["id"], {"sampled_at": (stocked + timedelta(days=doc)).isoformat(),
                                                "days_of_culture": doc,
                                                "capture_condition": CONDITIONS[(r_i + p_i) % 3]},
                                   "operator", source="demo")
            mean = _mean_weight(doc, growth)
            latest = r_i == len(days) - 1
            for k in range(FISH_PER_ROUND):
                w = max(5.0, rng.gauss(mean, cv * mean))
                ruler = (w / 0.0145) ** (1 / 3) * rng.uniform(0.985, 1.015)
                cls, conf = health.HEALTHY, round(rng.uniform(0.82, 0.97), 3)
                if p_i == 1 and latest and k in (3, 11):
                    cls, conf = health.RED_SORES, (0.62, 0.71)[k == 11]
                fish = svc.add_fish(rnd["id"], {"scale_weight_g": round(w, 1), "ruler_length_cm": round(ruler, 1)},
                                    source="demo")
                svc.db.update("fish", fish["id"], {"cls": cls, "conf": conf, "sides": 2})
            plan.append((rnd["id"], p_i, r_i, latest))

    t, model = svc.thresholds(), svc.active_weight_model()
    for rid, p_i, r_i, latest in plan:
        for f in svc.db.all("SELECT id FROM fish WHERE round_id = ?", (rid,)):
            svc._derive(f["id"], t, model)
        done = svc.complete_round(rid)
        a = done["assessment"]
        # The operator's independent checks for the earlier rounds (the latest ones wait in the queue)
        if not latest:
            tech_h = a["health"]["status"]
            tech_r = a["readiness"]["status"]
            if tech_r not in ("Not Ready", "Approaching", "Ready"):
                tech_r = "Approaching"
            if (p_i, r_i) == (0, 2):
                tech_r = "Approaching"  # one disagreement, as in real life
            svc.set_round_assessment(rid, tech_h if tech_h in (health.NORMAL, health.WATCH, health.REFER) else None,
                                     tech_r, "operator")
            for f in svc.db.all("SELECT id, cls FROM fish WHERE round_id = ? LIMIT 6", (rid,)):
                svc.review_fish(f["id"], "none" if f["cls"] == health.HEALTHY else "red_sores", None, "operator")
        elif p_i == 0:
            svc.set_round_assessment(rid, health.NORMAL, "Ready", "operator")
    svc.db.set_setting("demo_seeded", json.dumps(True))
