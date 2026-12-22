"""Domain services: sampling rounds, per-fish processing, statuses, maintenance,
evaluation and backups, on top of the pure rules and the database."""

import csv
import io
import json
import re
import shutil
import sqlite3
import tempfile
import time
import zipfile
from datetime import date, datetime
from pathlib import Path

import cv2

from . import auth
from .db import Database
from .rules import evaluation as ev
from .rules import harvest, health, weight
from .rules.thresholds import FRACTIONS, GROUPS, LABELS, MIN_INT, POSITIVE, Thresholds
from .vision import pipeline, quality

SIDES = ("A", "B")
CAPTURE_MODES = ("auto", "single", "batch")
BATCH_SEG_CONF = 0.45
SINGLE_FISH_CODE_RE = re.compile(r"^F(\d+)$")
TECH_SIGNS = ("none", "erosion", "red_sores", "other")
HEALTH_LABELS = [health.NORMAL, health.WATCH, health.REFER]
READY_LABELS = [harvest.NOT_READY, harvest.APPROACHING, harvest.READY]


class NotFound(Exception):
    pass


class Invalid(Exception):
    pass


def _today():
    return date.today().isoformat()


def _days_between(start_iso, end_iso):
    try:
        return (datetime.fromisoformat(end_iso[:10]) - datetime.fromisoformat(start_iso[:10])).days
    except (TypeError, ValueError):
        return None


def _first(*values):
    """The first value that is not None: a manual measurement wins over a photo estimate."""
    return next((v for v in values if v is not None), None)


class Services:
    def __init__(self, db, settings, screener, segmenter=None):
        self.db = db
        self.settings = settings
        self.screener = screener
        self._segmenter = segmenter
        settings.uploads_dir.mkdir(parents=True, exist_ok=True)

    # ------------------------------------------------------------------ cutoffs
    def thresholds(self):
        return Thresholds.from_dict(self.db.get_setting("thresholds", {}))

    def thresholds_meta(self):
        hist = self.db.all("SELECT * FROM threshold_history ORDER BY id DESC LIMIT 100")
        for h in hist:
            h["changes"] = json.loads(h.pop("changes_json"))
            h["confirmed"] = bool(h["confirmed"])
        return {"values": self.thresholds().to_dict(), "defaults": Thresholds().to_dict(), "groups": GROUPS,
                "labels": LABELS, "confirmed": bool(self.db.get_setting("thresholds_confirmed", False)),
                "history": hist}

    def update_thresholds(self, changes, user, confirmed=None):
        old = self.thresholds()
        merged = {**old.to_dict(), **{k: v for k, v in (changes or {}).items() if k in old.to_dict()}}
        try:
            new = Thresholds.from_dict(merged)
        except (TypeError, ValueError) as exc:
            raise Invalid("Every cutoff must be a number (whole numbers for round and fish counts).") from exc
        for k in FRACTIONS:
            if not 0 <= getattr(new, k) <= 1:
                raise Invalid(f"{LABELS[k]} must be between 0 and 1.")
        for k in POSITIVE:
            if getattr(new, k) <= 0:
                raise Invalid(f"{LABELS[k]} must be above 0.")
        for k, low in MIN_INT.items():
            if getattr(new, k) < low:
                raise Invalid(f"{LABELS[k]} must be at least {low}.")
        if new.culture_days_min > new.culture_days_max:
            raise Invalid("The usual culture period must start before it ends.")
        if new.k_min >= new.k_max:
            raise Invalid("K lower limit must be below the upper limit.")
        if new.approaching_share > new.ready_share:
            raise Invalid("The Approaching share cannot be above the Ready share.")
        if new.pond_watch_share > new.pond_refer_share:
            raise Invalid("The pond Watch share cannot be above the pond Refer share.")
        diff = {k: [getattr(old, k), getattr(new, k)] for k in merged if getattr(old, k) != getattr(new, k)}
        self.db.set_setting("thresholds", new.to_dict())
        if confirmed is not None:
            self.db.set_setting("thresholds_confirmed", bool(confirmed))
        if diff or confirmed is not None:
            self.db.insert("threshold_history", {"ts": time.time(), "user": user, "changes_json": json.dumps(diff),
                                                 "confirmed": int(bool(confirmed))})
        self.refresh_drafts()
        return self.thresholds_meta()

    # ------------------------------------------------------------------ users
    def create_user(self, data):
        username = (data.get("username") or "").strip().lower()
        if not username or len(data.get("password") or "") < 6:
            raise Invalid("Username is required and the password needs at least 6 characters.")
        if self.db.one("SELECT id FROM users WHERE username = ?", (username,)):
            raise Invalid("That username is taken.")
        uid = self.db.insert("users", {"username": username, "full_name": data.get("full_name") or username,
                                       "role": "operator", "pw_hash": auth.hash_password(data["password"])})
        return self.get_user(uid)

    def get_user(self, uid):
        u = self.db.one("SELECT id, username, full_name, active, created_at FROM users WHERE id = ?", (uid,))
        if not u:
            raise NotFound("User not found")
        u["active"] = bool(u["active"])
        return u

    def authenticate(self, username, password):
        u = self.db.one("SELECT * FROM users WHERE username = ? AND active = 1", ((username or "").strip().lower(),))
        if not u or not auth.verify_password(password or "", u["pw_hash"]):
            return None
        return self.get_user(u["id"])

    def session_epoch(self, uid):
        val = self.db.get_setting(f"session_epoch:{uid}", 0)
        return val if isinstance(val, int) and not isinstance(val, bool) else 0

    def bump_session_epoch(self, uid):
        with self.db._lock:
            next_ep = self.session_epoch(uid) + 1
            self.db.set_setting(f"session_epoch:{uid}", next_ep)
            return next_ep

    def update_profile(self, uid, full_name):
        self.get_user(uid)
        name = (full_name or "").strip()
        if not name or len(name) > 80:
            raise Invalid("Full name must be 1 to 80 characters.")
        self.db.update("users", uid, {"full_name": name})
        return self.get_user(uid)

    def change_password(self, uid, old, new):
        u = self.db.one("SELECT * FROM users WHERE id = ?", (uid,))
        if not u or not auth.verify_password(old or "", u["pw_hash"]):
            raise Invalid("Current password is incorrect.")
        if len(new or "") < 6:
            raise Invalid("The new password needs at least 6 characters.")
        self.db.update("users", uid, {"pw_hash": auth.hash_password(new)})
        self.bump_session_epoch(uid)

    # ------------------------------------------------------------------ ponds
    POND_FIELDS = ("name", "location", "setup", "stocked_at", "stocked_count", "archived")

    def create_pond(self, data, source="real"):
        if not (data.get("name") or "").strip():
            raise Invalid("Pond name is required.")
        values = {k: data.get(k) for k in self.POND_FIELDS if k in data}
        values["archived"] = int(bool(values.get("archived", 0)))
        return self.get_pond(self.db.insert("ponds", {**values, "source": source}))

    def update_pond(self, pond_id, data):
        self.get_pond(pond_id)
        values = {k: data[k] for k in self.POND_FIELDS if k in data}
        if "archived" in values:
            values["archived"] = int(bool(values["archived"]))
        self.db.update("ponds", pond_id, values)
        return self.get_pond(pond_id)

    def get_pond(self, pond_id):
        p = self.db.one("SELECT * FROM ponds WHERE id = ?", (pond_id,))
        if not p:
            raise NotFound("Pond not found")
        p["archived"] = bool(p["archived"])
        return p

    def list_ponds(self, include_archived=False):
        sql = "SELECT id FROM ponds" + ("" if include_archived else " WHERE archived = 0") + " ORDER BY name"
        return [self.get_pond(r["id"]) for r in self.db.all(sql)]

    # ------------------------------------------------------------------ rounds
    def create_round(self, pond_id, data, user, source="real"):
        pond = self.get_pond(pond_id)
        capture_mode = data.get("capture_mode")
        capture_mode = "auto" if capture_mode is None else capture_mode
        if capture_mode not in CAPTURE_MODES:
            raise Invalid("Capture mode must be auto, single, or batch.")
        sampled_at = data.get("sampled_at") or _today()
        doc = data.get("days_of_culture")
        if doc in (None, "") and pond.get("stocked_at"):
            doc = _days_between(pond["stocked_at"], sampled_at)
        rid = self.db.insert("rounds", {
            "pond_id": pond_id, "sampled_at": sampled_at,
            "days_of_culture": float(doc) if doc not in (None, "") else None,
            "fish_count_n": data.get("fish_count_n") or pond.get("stocked_count"),
            "board_mode": 0,  # no sampling board: every photo is screened directly
            "capture_condition": data.get("capture_condition"), "notes": data.get("notes"),
            "capture_mode": capture_mode, "created_by": user, "source": source})
        return self.get_round(rid)

    def _round_row(self, round_id):
        r = self.db.one("SELECT r.*, p.name AS pond_name FROM rounds r JOIN ponds p ON p.id = r.pond_id "
                        "WHERE r.id = ?", (round_id,))
        if not r:
            raise NotFound("Sampling round not found")
        r["board_mode"] = bool(r["board_mode"])
        return r

    def get_round(self, round_id):
        r = self._round_row(round_id)
        snap = r.pop("snapshot_json")
        fish = self.db.all("SELECT * FROM fish WHERE round_id = ? ORDER BY id", (round_id,))
        r["fish"] = [self._fish_view(f) for f in fish]
        for f in r["fish"]:
            if r.get("capture_mode") == "batch" or any(p.get("batch") for p in f["photos"]):
                # Batch fish are counted, never screened (legacy v1.1.0 and auto-mode batch rows included).
                f["status"], f["reasons"] = health.COUNTED, [health.BATCH_NOTE]
        r["batches"] = self._batches(round_id)
        r["assessment"] = self._assessment_of(r, snap) if snap else self.round_assessment(round_id)
        return r

    @staticmethod
    def _assessment_of(r, snapshot_json):
        """A stored snapshot, shown count-only for batch rounds or pure-batch auto rounds."""
        a = json.loads(snapshot_json)
        mode = r.get("capture_mode")
        if mode == "batch":
            return health.count_only_assessment(a, capture_mode="batch")
        if mode == "auto":
            s = a.get("summary") or {}
            if (a.get("health") or {}).get("status") == health.COUNT_ONLY or (
                s.get("single_fish_count", 0) == 0 and (
                    s.get("tilapia_count", 0) > 0 or s.get("ai_tilapia_count", 0) > 0
                )
            ):
                return health.count_only_assessment(a, capture_mode="auto")
        return a

    def update_round(self, round_id, data):
        r = self._round_row(round_id)
        if r["status"] != "draft":
            raise Invalid("A completed round cannot be edited.")
        values = {k: data[k] for k in ("sampled_at", "days_of_culture", "fish_count_n", "capture_condition", "notes")
                  if k in data}
        self.db.update("rounds", round_id, values)
        return self.get_round(round_id)

    def delete_round(self, round_id):
        r = self._round_row(round_id)
        if r["status"] != "draft":
            raise Invalid("Only a draft round can be deleted.")
        shutil.rmtree(self._round_dir(round_id), ignore_errors=True)
        self.db.run("DELETE FROM rounds WHERE id = ?", (round_id,))

    def complete_round(self, round_id):
        r = self._round_row(round_id)
        if r["status"] != "draft":
            raise Invalid("This round is already completed.")
        assessment = self.round_assessment(round_id)
        self.db.update("rounds", round_id, {"status": "completed", "completed_at": time.time(),
                                            "snapshot_json": json.dumps(assessment)})
        return self.get_round(round_id)

    def set_round_assessment(self, round_id, tech_health, tech_readiness, user):
        self._round_row(round_id)
        if tech_health and tech_health not in HEALTH_LABELS:
            raise Invalid("Unknown health status.")
        if tech_readiness and tech_readiness not in READY_LABELS:
            raise Invalid("Unknown readiness status.")
        self.db.update("rounds", round_id, {"tech_health": tech_health or None,
                                            "tech_readiness": tech_readiness or None, "tech_by": user})
        return self.get_round(round_id)

    # ------------------------------------------------------------------ fish
    def _batch_fish_ids(self, round_id):
        return {p["fish_id"] for p, _ in self._batch_photo_rows(round_id)}

    def _fish_has_batch_photo(self, fish_id):
        photos = self.db.all("SELECT result_json FROM photos WHERE fish_id = ? AND current = 1", (fish_id,))
        return any(bool(json.loads(p.get("result_json") or "{}").get("batch")) for p in photos)

    def _next_single_fish_code(self, round_id):
        batch_ids = self._batch_fish_ids(round_id)
        rows = self.db.all("SELECT id, code FROM fish WHERE round_id = ?", (round_id,))
        non_batch = [f for f in rows if f["id"] not in batch_ids]
        max_num = len(non_batch)
        for f in non_batch:
            m = SINGLE_FISH_CODE_RE.match(f.get("code") or "")
            if m:
                max_num = max(max_num, int(m.group(1)))
        return f"F{max_num + 1:02d}"

    def add_fish(self, round_id, data=None, source="real"):
        r = self._round_row(round_id)
        if r["status"] != "draft":
            raise Invalid("Fish can only be added to a draft round.")
        data = data or {}
        fid = self.db.insert("fish", {"round_id": round_id, "code": data.get("code") or self._next_single_fish_code(round_id),
                                      "scale_weight_g": data.get("scale_weight_g"),
                                      "ruler_length_cm": data.get("ruler_length_cm"), "source": source,
                                      "status": health.UNSCREENED})
        return self.get_fish(fid)

    def get_fish(self, fish_id):
        f = self.db.one("SELECT * FROM fish WHERE id = ?", (fish_id,))
        if not f:
            raise NotFound("Fish not found")
        return self._fish_view(f)

    def update_fish(self, fish_id, data):
        f = self.db.one("SELECT f.*, r.status AS round_status FROM fish f JOIN rounds r ON r.id = f.round_id "
                        "WHERE f.id = ?", (fish_id,))
        if not f:
            raise NotFound("Fish not found")
        if f["round_status"] != "draft":
            raise Invalid("A completed round cannot be edited.")
        values = {}
        for k in ("code", "scale_weight_g", "ruler_length_cm"):
            if k in data:
                v = data[k]
                if k != "code" and v not in (None, ""):
                    v = float(v)
                    if v <= 0:
                        raise Invalid("Weight and length must be positive.")
                values[k] = None if v == "" else v
        self.db.update("fish", fish_id, values)
        if f["source"] == "real":
            self._derive(fish_id)  # weight, length and K now come from these manual values
        return self.get_fish(fish_id)

    def delete_fish(self, fish_id):
        f = self.db.one("SELECT f.id, r.status FROM fish f JOIN rounds r ON r.id = f.round_id WHERE f.id = ?",
                        (fish_id,))
        if not f:
            raise NotFound("Fish not found")
        if f["status"] != "draft":
            raise Invalid("A completed round cannot be edited.")
        self.db.run("DELETE FROM fish WHERE id = ?", (fish_id,))

    def _fish_view(self, f):
        f = dict(f)
        f["reasons"] = json.loads(f.pop("reasons_json") or "[]")
        photos = self.db.all("SELECT * FROM photos WHERE fish_id = ? AND current = 1 ORDER BY side", (f["id"],))
        f["photos"] = [self._photo_view(p) for p in photos]
        return f

    @staticmethod
    def _photo_view(p):
        res = json.loads(p.get("result_json") or "{}")
        return {"id": p["id"], "side": p["side"], "ok": bool(p["ok"]), "reasons": res.get("reasons", []),
                "top": res.get("top"), "length_cm": res.get("length_cm"), "quality": res.get("quality"),
                "board": res.get("board"), "outline_method": (res.get("outline") or {}).get("method"),
                "batch": res.get("batch"),
                "url": f"/api/photos/{p['id']}/raw",
                "annotated_url": f"/api/photos/{p['id']}/annotated" if p.get("annotated_path") else None}

    def _round_dir(self, round_id):
        d = self.settings.uploads_dir / f"round_{round_id}"
        d.mkdir(parents=True, exist_ok=True)
        return d

    def upload_photo(self, fish_id, side, data):
        side = (side or "").upper()
        if side not in SIDES:
            raise Invalid("Side must be A or B.")
        f = self.db.one("SELECT * FROM fish WHERE id = ?", (fish_id,))
        if not f:
            raise NotFound("Fish not found")
        r = self._round_row(f["round_id"])
        if r.get("capture_mode") == "batch":  # a single-fish photo would screen a counted fish
            raise Invalid("This round takes batch photos only. Visual lesion screening runs automatically on single-fish photos in new rounds.")
        if self._fish_has_batch_photo(fish_id):
            raise Invalid("Cannot upload a single-fish photo onto a batch-counted fish.")
        if r["status"] != "draft":
            raise Invalid("A completed round cannot be edited.")
        try:
            img = quality.load(data)
        except Exception as exc:
            raise Invalid("That file is not a readable photo.") from exc
        stamp = int(time.time() * 1000)
        d = self._round_dir(r["id"])
        raw = d / f"fish{fish_id}_{side}_{stamp}.jpg"
        ann = d / f"fish{fish_id}_{side}_{stamp}_annotated.jpg"
        cv2.imwrite(str(raw), img, [cv2.IMWRITE_JPEG_QUALITY, 90])
        result = pipeline.process_photo(img, self.thresholds(), self.screener, ann)
        self.db.run("UPDATE photos SET current = 0 WHERE fish_id = ? AND side = ?", (fish_id, side))
        pid = self.db.insert("photos", {"fish_id": fish_id, "side": side, "path": str(raw),
                                        "annotated_path": str(ann) if result["annotated"] else None,
                                        "ok": int(result["ok"]), "result_json": json.dumps(result)})
        fish = self.reprocess_fish(fish_id)
        photo = self._photo_view(self.db.one("SELECT * FROM photos WHERE id = ?", (pid,)))
        return {"photo": photo, "fish": fish}

    # ------------------------------------------------------------------ batch photo mode
    @property
    def segmenter(self):
        """The batch segmenter, loaded on the first batch photo so single-fish use never pays for it."""
        if self._segmenter is None:
            from .vision.segmentation import Segmenter

            self._segmenter = Segmenter(self.settings.seg_weights)
        return self._segmenter

    def _batch_photo_rows(self, round_id):
        rows = self.db.all("SELECT p.* FROM photos p JOIN fish f ON f.id = p.fish_id "
                           "WHERE f.round_id = ? AND p.current = 1 ORDER BY p.id", (round_id,))
        out = []
        for p in rows:
            batch = json.loads(p.get("result_json") or "{}").get("batch")
            if batch:
                out.append((p, batch))
        return out

    def _batches(self, round_id):
        """One entry per batch photo, retaining the raw AI count from its batch metadata."""
        groups = {}
        for p, b in self._batch_photo_rows(round_id):
            g = groups.setdefault(b["id"], {"id": b["id"], "n": b["n"], "raw_url": f"/api/photos/{p['id']}/raw",
                                             "annotated_url": f"/api/photos/{p['id']}/annotated"
                                             if p.get("annotated_path") else None,
                                             "fish_count": None, "_row_count": 0,
                                             "adjusted_count": None, "effective_count": 0,
                                             "reasons": self._batch_reasons(p)})
            g["_row_count"] += 1
            raw_count = b.get("fish_count")
            if isinstance(raw_count, int) and not isinstance(raw_count, bool) and raw_count >= 0:
                g["fish_count"] = raw_count
            adjusted = self._valid_adjusted_count(b.get("adjusted_count"))
            if adjusted is not None and g["adjusted_count"] is None:
                g["adjusted_count"] = adjusted
        for g in groups.values():
            if g["fish_count"] is None:
                g["fish_count"] = g.pop("_row_count")
            else:
                g.pop("_row_count", None)
            if g["adjusted_count"] == g["fish_count"]:
                g["adjusted_count"] = None
            g["effective_count"] = g["adjusted_count"] if g["adjusted_count"] is not None else g["fish_count"]
        return sorted(groups.values(), key=lambda g: g["n"])

    @staticmethod
    def _valid_adjusted_count(value):
        return value if isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 500 else None

    @staticmethod
    def _batch_reasons(p):
        """Stored batch notes, minus the v1.1.0 screening notes (batch mode no longer screens)."""
        reasons = json.loads(p["result_json"]).get("reasons", [])
        return [x for x in reasons if isinstance(x, str) and "not screened" not in x and "Screening model" not in x]

    @staticmethod
    def _batch_fish_result(result, f, batch):
        """Per-fish photo result in the single-photo shape. Batch mode counts only: no screening top, so the fish
        never gets a lesion class; the tilapia identification lives in the `batch` block."""
        return {"ok": True, "reasons": result["reasons"], "quality": result["quality"], "board": None,
                "outline": None, "detections": [], "top": None,
                "length_cm": None, "area_cm2": None, "annotated": result["annotated"],
                "batch": {**batch, "index": f["index"], "box": f["box"], "seg_conf": f["seg_conf"],
                          "cls": pipeline.BATCH_CLASS, "conf": f["seg_conf"], "status": pipeline.STATUS_COUNTED,
                          "fish_count": result["fish_count"]}}

    def _unlink_upload(self, path, round_id):
        """Remove a stored photo, but only inside this round's own folder (paths can come from a restored backup)."""
        if not path:
            return
        p = Path(path).resolve()
        if p.is_relative_to((self.settings.uploads_dir / f"round_{round_id}").resolve()):
            p.unlink(missing_ok=True)

    def _drop_fish(self, fish_id):
        self.db.run("DELETE FROM fish WHERE id = ?", (fish_id,))

    def _unlink_if_unreferenced(self, paths, round_id):
        for path in {p for p in paths if p}:
            in_use = self.db.one("SELECT 1 FROM photos WHERE path = ? OR annotated_path = ? LIMIT 1", (path, path))
            if not in_use:
                self._unlink_upload(path, round_id)

    def _next_stamp(self, round_id, prefix="batch"):
        taken = {b["id"] for b in self._batches(round_id)}
        d = self._round_dir(round_id)
        stamp = int(time.time() * 1000)
        while (
            str(stamp) in taken
            or (d / f"{prefix}_{stamp}.jpg").exists()
            or (d / f"batch_{stamp}.jpg").exists()
            or (d / f"auto_{stamp}.jpg").exists()
        ):
            stamp += 1
        return stamp

    def _persist_batch_rows(self, round_id, result, raw, ann, stamp):
        batch = {"id": str(stamp), "n": max((b["n"] for b in self._batches(round_id)), default=0) + 1}
        fids = []
        try:
            for f in result["fish"]:
                fid = self.db.insert("fish", {"round_id": round_id, "code": f"B{batch['n']}-{f['index']:02d}",
                                              "source": "real", "status": health.UNSCREENED})
                fids.append(fid)
                self.db.insert("photos", {"fish_id": fid, "side": "A", "path": str(raw),
                                          "annotated_path": str(ann) if result["annotated"] else None,
                                          "ok": 1, "result_json": json.dumps(self._batch_fish_result(result, f, batch))})
                self.reprocess_fish(fid)
        except Exception:
            for fid in fids:
                self._drop_fish(fid)
            raise
        return batch, fids

    def _batch_response_payload(self, round_id, result, batch):
        summary = {k: result[k] for k in ("fish_count", "fish", "reasons", "quality")}
        view = next((b for b in self._batches(round_id) if b["id"] == batch["id"]), None)
        return {**summary, "id": batch["id"], "n": batch["n"],
                "fish_count": view["fish_count"] if view else result["fish_count"],
                "adjusted_count": view["adjusted_count"] if view else None,
                "effective_count": view["effective_count"] if view else result["fish_count"],
                "annotated_url": view["annotated_url"] if view else None,
                "raw_url": view["raw_url"] if view else None}

    def set_batch_adjustment(self, round_id, batch_id, body):
        """Atomically apply a farmer count to every current photo row in a batch."""
        r = self._round_row(round_id)
        if r["status"] != "draft":
            raise Invalid("A completed round cannot be edited.")
        rows = [(p, b) for p, b in self._batch_photo_rows(round_id) if b["id"] == str(batch_id)]
        if not rows:
            raise NotFound("Batch photo not found")
        if not isinstance(body, dict) or "adjusted_count" not in body:
            raise Invalid("adjusted_count is required.")
        value = body["adjusted_count"]
        if value is not None and (not isinstance(value, int) or isinstance(value, bool)):
            raise Invalid("adjusted_count must be an integer or null.")
        if value is not None and not 0 <= value <= 500:
            raise Invalid("adjusted_count must be between 0 and 500.")
        raw_count = next((b.get("fish_count") for _, b in rows
                          if isinstance(b.get("fish_count"), int) and not isinstance(b.get("fish_count"), bool)
                          and b.get("fish_count") >= 0), len(rows))
        stored = None if value is None or value == raw_count else value
        with self.db._lock:
            try:
                self.db.conn.execute("BEGIN")
                for p, _ in rows:
                    result = json.loads(p.get("result_json") or "{}")
                    batch = result.get("batch")
                    if not isinstance(batch, dict):
                        continue
                    if stored is None:
                        batch.pop("adjusted_count", None)
                    else:
                        batch["adjusted_count"] = stored
                    result["batch"] = batch
                    self.db.conn.execute("UPDATE photos SET result_json = ? WHERE id = ?",
                                         (json.dumps(result), p["id"]))
                self.db.conn.commit()
            except Exception:
                self.db.conn.rollback()
                raise
        return self.get_round(round_id)

    def upload_batch_photo(self, round_id, data):
        """Batch photo: every tilapia found becomes a fish of this round (code B<n>-<index>)."""
        r = self._round_row(round_id)
        if r["status"] != "draft":
            raise Invalid("A completed round cannot be edited.")
        if r.get("capture_mode") != "batch":
            raise Invalid("This round takes single-fish photos.")
        try:
            img = quality.load(data)
        except Exception as exc:
            raise Invalid("That file is not a readable photo.") from exc
        d = self._round_dir(round_id)
        stamp = self._next_stamp(round_id, "batch")
        raw = d / f"batch_{stamp}.jpg"
        ann = d / f"batch_{stamp}_annotated.jpg"
        cv2.imwrite(str(raw), img, [cv2.IMWRITE_JPEG_QUALITY, 90])
        try:
            result = pipeline.process_batch_photo(img, self.thresholds(), self.segmenter, ann, seg_conf=BATCH_SEG_CONF)
            batch, fids = self._persist_batch_rows(round_id, result, raw, ann, stamp)
        except Exception:
            self._unlink_upload(raw, round_id)
            self._unlink_upload(ann, round_id)
            raise
        if not fids:  # nothing refers to the photo: do not keep it
            self._unlink_upload(raw, round_id)
            self._unlink_upload(ann, round_id)
        return {"batch": self._batch_response_payload(round_id, result, batch),
                "round": self.get_round(round_id)}

    def upload_auto_photo(self, round_id, data):
        """Auto capture: detect Single fish vs Batch photo on one decoded image and persist the winning mode."""
        r = self._round_row(round_id)
        if r["status"] != "draft":
            raise Invalid("A completed round cannot be edited.")
        if r.get("capture_mode") != "auto":
            raise Invalid("This round uses a fixed capture mode.")
        try:
            img = quality.load(data)
        except Exception as exc:
            raise Invalid("That file is not a readable photo.") from exc
        d = self._round_dir(round_id)
        stamp = self._next_stamp(round_id, "auto")
        raw = d / f"auto_{stamp}.jpg"
        ann = d / f"auto_{stamp}_annotated.jpg"
        cv2.imwrite(str(raw), img, [cv2.IMWRITE_JPEG_QUALITY, 90])
        fid = None
        try:
            auto_res = pipeline.process_auto_photo(
                img, self.thresholds(), self.screener, self.segmenter, ann, seg_conf=BATCH_SEG_CONF
            )
            if auto_res["mode"] == "batch":
                result = auto_res["batch"]
                batch, fids = self._persist_batch_rows(round_id, result, raw, ann, stamp)
                if not fids:
                    self._unlink_upload(raw, round_id)
                    self._unlink_upload(ann, round_id)
                return {
                    "mode": "batch",
                    "batch": self._batch_response_payload(round_id, result, batch),
                    "round": self.get_round(round_id),
                }
            single = auto_res["single"]
            fid = self.db.insert("fish", {
                "round_id": round_id,
                "code": self._next_single_fish_code(round_id),
                "source": "real",
                "status": health.UNSCREENED,
            })
            self.db.insert("photos", {
                "fish_id": fid,
                "side": "A",
                "path": str(raw),
                "annotated_path": str(ann) if single["annotated"] else None,
                "ok": int(single["ok"]),
                "result_json": json.dumps(single),
            })
            fish = self.reprocess_fish(fid)
            return {"mode": "single", "fish": fish, "round": self.get_round(round_id)}
        except Exception:
            if fid is not None:
                self._drop_fish(fid)
            self._unlink_upload(raw, round_id)
            self._unlink_upload(ann, round_id)
            raise

    def _read_round_photo_bytes(self, path, round_id):
        if not path:
            raise Invalid("Saved raw photo is missing.")
        p = Path(path).resolve()
        round_dir = self._round_dir(round_id).resolve()
        if not p.is_relative_to(round_dir) or not p.is_file():
            raise Invalid("Saved raw photo is missing.")
        return p.read_bytes()

    def switch_fish_to_batch(self, fish_id):
        """1-tap switch in draft auto rounds: re-process a single fish's Side A raw photo as a batch photo."""
        f = self.db.one("SELECT * FROM fish WHERE id = ?", (fish_id,))
        if not f:
            raise NotFound("Fish not found")
        round_id = f["round_id"]
        r = self._round_row(round_id)
        if r["status"] != "draft":
            raise Invalid("A completed round cannot be edited.")
        if r.get("capture_mode") != "auto":
            raise Invalid("Mode switching is only available in automatic capture rounds.")
        if self._fish_has_batch_photo(fish_id):
            raise Invalid("This fish is already part of a batch photo.")
        side_a = self.db.one(
            "SELECT * FROM photos WHERE fish_id = ? AND side = 'A' AND current = 1 ORDER BY id DESC LIMIT 1",
            (fish_id,),
        )
        if not side_a or not side_a.get("path"):
            raise Invalid("No Side A photo found to switch to batch.")
        raw_bytes = self._read_round_photo_bytes(side_a["path"], round_id)
        try:
            img = quality.load(raw_bytes)
        except Exception as exc:
            raise Invalid("Saved Side A photo could not be read.") from exc

        d = self._round_dir(round_id)
        stamp = self._next_stamp(round_id, "batch")
        raw = d / f"batch_{stamp}.jpg"
        ann = d / f"batch_{stamp}_annotated.jpg"
        cv2.imwrite(str(raw), img, [cv2.IMWRITE_JPEG_QUALITY, 90])

        old_photos = self.db.all("SELECT path, annotated_path FROM photos WHERE fish_id = ?", (fish_id,))
        old_paths = [p for row in old_photos for p in (row.get("path"), row.get("annotated_path")) if p]
        try:
            result = pipeline.process_batch_photo(img, self.thresholds(), self.segmenter, ann, seg_conf=BATCH_SEG_CONF)
            if result["fish_count"] == 0:
                raise Invalid("No multiple tilapia found in that photo to switch to batch.")
            batch, _ = self._persist_batch_rows(round_id, result, raw, ann, stamp)
        except Exception:
            self._unlink_upload(raw, round_id)
            self._unlink_upload(ann, round_id)
            raise

        self._drop_fish(fish_id)
        self._unlink_if_unreferenced(old_paths, round_id)
        return {
            "mode": "batch",
            "batch": self._batch_response_payload(round_id, result, batch),
            "round": self.get_round(round_id),
        }

    def switch_batch_to_single(self, round_id, batch_id):
        """1-tap switch in draft auto rounds: re-process a batch's raw photo as a single screened fish."""
        r = self._round_row(round_id)
        if r["status"] != "draft":
            raise Invalid("A completed round cannot be edited.")
        if r.get("capture_mode") != "auto":
            raise Invalid("Mode switching is only available in automatic capture rounds.")
        rows = [(p, b) for p, b in self._batch_photo_rows(round_id) if b["id"] == str(batch_id)]
        if not rows:
            raise NotFound("Batch photo not found")
        old_raw = rows[0][0]["path"]
        old_ann = rows[0][0].get("annotated_path")
        raw_bytes = self._read_round_photo_bytes(old_raw, round_id)
        try:
            img = quality.load(raw_bytes)
        except Exception as exc:
            raise Invalid("Saved batch photo could not be read.") from exc

        d = self._round_dir(round_id)
        stamp = self._next_stamp(round_id, "auto")
        raw = d / f"auto_{stamp}.jpg"
        ann = d / f"auto_{stamp}_annotated.jpg"
        cv2.imwrite(str(raw), img, [cv2.IMWRITE_JPEG_QUALITY, 90])

        fid = None
        try:
            result = pipeline.process_photo(img, self.thresholds(), self.screener, ann)
            fid = self.db.insert("fish", {
                "round_id": round_id,
                "code": self._next_single_fish_code(round_id),
                "source": "real",
                "status": health.UNSCREENED,
            })
            self.db.insert("photos", {
                "fish_id": fid,
                "side": "A",
                "path": str(raw),
                "annotated_path": str(ann) if result["annotated"] else None,
                "ok": int(result["ok"]),
                "result_json": json.dumps(result),
            })
            fish = self.reprocess_fish(fid)
        except Exception:
            if fid is not None:
                self._drop_fish(fid)
            self._unlink_upload(raw, round_id)
            self._unlink_upload(ann, round_id)
            raise

        for p, _ in rows:
            self._drop_fish(p["fish_id"])
        self._unlink_if_unreferenced([old_raw, old_ann], round_id)
        return {"mode": "single", "fish": fish, "round": self.get_round(round_id)}

    def delete_batch(self, round_id, batch_id):
        r = self._round_row(round_id)
        if r["status"] != "draft":
            raise Invalid("A completed round cannot be edited.")
        rows = [(p, b) for p, b in self._batch_photo_rows(round_id) if b["id"] == str(batch_id)]
        if not rows:
            raise NotFound("Batch photo not found")
        for p, _ in rows:
            self._drop_fish(p["fish_id"])
        self._unlink_upload(rows[0][0]["path"], round_id)
        self._unlink_upload(rows[0][0]["annotated_path"], round_id)
        return self.get_round(round_id)

    def reprocess_fish(self, fish_id):
        """Merge the stored photo results of a fish and derive its status."""
        f = self.db.one("SELECT * FROM fish WHERE id = ?", (fish_id,))
        photos = self.db.all("SELECT * FROM photos WHERE fish_id = ? AND current = 1", (fish_id,))
        results = [json.loads(p["result_json"]) for p in photos]
        merged = pipeline.merge_sides(results)
        self.db.update("fish", fish_id, {"cls": merged["cls"], "conf": merged["conf"], "sides": merged["sides"],
                                         "length_cm": merged["length_cm"], "area_cm2": merged["area_cm2"]})
        if f["source"] == "real":
            self._derive(fish_id)
        return self.get_fish(fish_id)

    def _derive(self, fish_id, t=None, model=None):
        t = t or self.thresholds()
        model = model or self.active_weight_model()
        f = self.db.one("SELECT f.*, r.capture_mode FROM fish f JOIN rounds r ON r.id = f.round_id WHERE f.id = ?",
                        (fish_id,))
        # Photo length/area exist only on rounds from the sampling-board era; new rounds are measured by hand.
        w = weight.predict(model, f["length_cm"], f["area_cm2"])
        k = health.condition_factor(_first(f["scale_weight_g"], w), _first(f["ruler_length_cm"], f["length_cm"]))
        if f.get("capture_mode") == "batch" or self._fish_has_batch_photo(fish_id):
            st = {"status": health.COUNTED, "reasons": [health.BATCH_NOTE]}
        else:
            st = health.fish_status(f["cls"], f["conf"], k, t)
        self.db.update("fish", fish_id, {"est_weight_g": round(w, 1) if w is not None else None,
                                         "k": round(k, 3) if k is not None else None,
                                         "status": st["status"], "reasons_json": json.dumps(st["reasons"])})

    def refresh_drafts(self):
        t, model = self.thresholds(), self.active_weight_model()
        for f in self.db.all("SELECT f.id FROM fish f JOIN rounds r ON r.id = f.round_id WHERE r.status = 'draft'"):
            self._derive(f["id"], t, model)

    def photo_file(self, photo_id, kind):
        p = self.db.one("SELECT * FROM photos WHERE id = ?", (photo_id,))
        path = p and (p["annotated_path"] if kind == "annotated" else p["path"])
        # Stored paths can come from a restored backup: only serve files inside the uploads folder.
        if not path or self.settings.uploads_dir.resolve() not in Path(path).resolve().parents or not Path(path).exists():
            raise NotFound("Photo not found")
        return path

    # ------------------------------------------------------------------ assessment
    def round_assessment(self, round_id):
        r = self._round_row(round_id)
        t = self.thresholds()
        fish = self.db.all("SELECT * FROM fish WHERE round_id = ?", (round_id,))
        pond = self.get_pond(r["pond_id"])
        mode = r.get("capture_mode") or "single"
        if mode == "batch":
            batch_fish, single_fish = fish, []
        else:
            batch_ids = self._batch_fish_ids(round_id)
            batch_fish = [f for f in fish if f["id"] in batch_ids]
            single_fish = [f for f in fish if f["id"] not in batch_ids]
        pure_count_only = mode == "batch" or (mode == "auto" and len(single_fish) == 0 and len(batch_fish) > 0)
        batch_views = self._batches(round_id)
        ai_batch_count = sum(b["fish_count"] for b in batch_views) if batch_views else len(batch_fish)
        effective_batch_count = sum(b["effective_count"] for b in batch_views)
        if mode == "batch" and not batch_views:
            effective_batch_count = ai_batch_count

        h = health.pond_status([f["status"] for f in single_fish], t)
        measure_pool = fish if mode == "batch" else single_fish
        weights = [w for w in (_first(f["scale_weight_g"], f["est_weight_g"]) for f in measure_pool) if w is not None]
        ks = [f["k"] for f in measure_pool if f["k"] is not None]
        mean_k = round(sum(ks) / len(ks), 3) if ks else None
        size = harvest.size_stats(weights, t)
        count = r["fish_count_n"] or pond.get("stocked_count")
        biomass = round(size["mean_weight_g"] * count / 1000, 2) if size["mean_weight_g"] and count else None
        points = [(p["doc"], p["avg"]) for p in self._history_points(r["pond_id"], exclude_round=round_id)]
        if size["mean_weight_g"] and r["days_of_culture"] is not None:
            points.append((r["days_of_culture"], size["mean_weight_g"]))
        growth = harvest.growth_trend(points, t)
        # Count-only rounds have no health verdict, so readiness sees them as "no health data" (never a health review).
        ready = harvest.readiness(weights, mean_k, r["days_of_culture"], growth,
                                  health.INSUFFICIENT if pure_count_only else h["status"], t)
        classes = {c: sum(1 for f in single_fish if f["cls"] == c) for c in health.CLASSES}
        model = self.active_weight_model()
        a = {
            "health": h, "readiness": ready, "growth": growth,
            "summary": {"n_fish": len(single_fish) + effective_batch_count, "n_screened": sum(1 for f in single_fish if f["cls"]),
                        "single_fish_count": len(single_fish),
                        "tilapia_count": effective_batch_count,
                        "ai_tilapia_count": ai_batch_count,
                        "n_measured": len(weights), "avg_weight_g": size["mean_weight_g"],
                        "biomass_kg": biomass, "count_used": count, "cv": size["cv"],
                        "share_at_target": size["share_at_target"], "mean_k": mean_k, "classes": classes,
                        "status_counts": {s: sum(1 for f in single_fish if f["status"] == s)
                                          for s in HEALTH_LABELS + [health.UNSCREENED]}},
            "thresholds": t.to_dict(),
            "thresholds_confirmed": bool(self.db.get_setting("thresholds_confirmed", False)),
            "weight_model": {"id": model.get("id"), "label": model.get("label"), "kind": model["kind"],
                             "provisional": model["kind"] == "power"},
            "screener": self.screener.info()["name"], "computed_at": time.time()}
        return health.count_only_assessment(a, capture_mode=mode) if pure_count_only else a

    def _history_points(self, pond_id, exclude_round=None):
        rows = self.db.all("SELECT id, days_of_culture, snapshot_json FROM rounds WHERE pond_id = ? AND "
                           "status = 'completed' ORDER BY days_of_culture", (pond_id,))
        pts = []
        for row in rows:
            if row["id"] == exclude_round or row["days_of_culture"] is None:
                continue
            avg = json.loads(row["snapshot_json"])["summary"]["avg_weight_g"]
            if avg:
                pts.append({"round_id": row["id"], "doc": row["days_of_culture"], "avg": avg})
        return pts

    def _round_brief(self, r):
        a = self._assessment_of(r, r["snapshot_json"]) if r.get("snapshot_json") else self.round_assessment(r["id"])
        is_count_only = r.get("capture_mode") == "batch" or a["health"]["status"] == health.COUNT_ONLY
        return {"id": r["id"], "sampled_at": r["sampled_at"], "days_of_culture": r["days_of_culture"],
                "status": r["status"], "source": r["source"], "board_mode": bool(r["board_mode"]),
                "capture_mode": r.get("capture_mode") or "single",
                "health": a["health"]["status"], "readiness": a["readiness"]["status"],
                "avg_weight_g": a["summary"]["avg_weight_g"], "biomass_kg": a["summary"]["biomass_kg"],
                "n_fish": a["summary"]["n_fish"], "refer": a["summary"]["status_counts"].get(health.REFER, 0),
                "ai_tilapia_count": a["summary"].get("ai_tilapia_count", a["summary"].get("tilapia_count", 0)),
                "adjusted_tilapia_count": a["summary"].get("tilapia_count", 0),
                "effective_tilapia_count": a["summary"].get("tilapia_count", 0),
                # Count-only rounds carry no health verdict, not even a stored technician one (v1.1.0 rows).
                "tech_health": None if is_count_only else r["tech_health"],
                "tech_readiness": r["tech_readiness"]}

    def pond_overview(self, pond_id):
        pond = self.get_pond(pond_id)
        rounds = self.db.all("SELECT * FROM rounds WHERE pond_id = ? ORDER BY sampled_at DESC, id DESC", (pond_id,))
        briefs = [self._round_brief(r) for r in rounds]
        latest = next((r for r in rounds if r["status"] == "completed"), None)
        pts = self._history_points(pond_id)
        return {"pond": pond, "rounds": briefs,
                "latest": {**self._round_brief(latest), "assessment": self._assessment_of(latest, latest["snapshot_json"])}
                if latest else None,
                "growth": harvest.growth_trend([(p["doc"], p["avg"]) for p in pts], self.thresholds()),
                "points": pts}

    def dashboard(self):
        out = []
        for p in self.list_ponds():
            rounds = self.db.all("SELECT * FROM rounds WHERE pond_id = ? ORDER BY sampled_at DESC, id DESC", (p["id"],))
            latest = next((r for r in rounds if r["status"] == "completed"), None)
            out.append({"pond": p, "latest": self._round_brief(latest) if latest else None,
                        "drafts": [r["id"] for r in rounds if r["status"] == "draft"],
                        "n_rounds": len(rounds)})
        return {"ponds": out,
                "screener": self.screener.info(), "weight_model": self.weight_model_info()["active"],
                "thresholds_confirmed": bool(self.db.get_setting("thresholds_confirmed", False))}

    # ------------------------------------------------------------------ verified label
    def review_fish(self, fish_id, signs, note, user):
        self.get_fish(fish_id)
        if signs not in TECH_SIGNS:
            raise Invalid("Signs must be none, erosion, red_sores or other.")
        self.db.update("fish", fish_id, {"tech_signs": signs, "tech_note": note, "reviewed_by": user,
                                         "reviewed_at": time.time()})
        return self.get_fish(fish_id)

    # ------------------------------------------------------------------ weight model
    def active_weight_model(self):
        row = self.db.one("SELECT * FROM weight_models WHERE active = 1 ORDER BY id DESC LIMIT 1")
        if not row:
            return weight.provisional_model(self.thresholds())
        m = json.loads(row["model_json"])
        m["id"] = row["id"]
        if row["includes_demo"]:
            m["label"] = m["label"] + " (fitted on demo data)"
        return m

    def _fit_rows(self, include_demo):
        sql = ("SELECT f.length_cm L, f.area_cm2 A, f.scale_weight_g W, r.pond_id grp, r.id rid FROM fish f "
               "JOIN rounds r ON r.id = f.round_id WHERE f.length_cm IS NOT NULL AND f.area_cm2 IS NOT NULL "
               "AND f.scale_weight_g IS NOT NULL" + ("" if include_demo else " AND f.source = 'real'"))
        rows = self.db.all(sql)
        by_pond = len({r["grp"] for r in rows}) >= 2
        return [{"L": r["L"], "A": r["A"], "W": r["W"], "group": r["grp"] if by_pond else r["rid"]} for r in rows], \
            "leave one pond out" if by_pond else "leave one round out"

    def weight_model_info(self):
        row = self.db.one("SELECT * FROM weight_models WHERE fit_json IS NOT NULL ORDER BY id DESC LIMIT 1")
        real_rows, _ = self._fit_rows(False)
        all_rows, _ = self._fit_rows(True)
        active = self.active_weight_model()
        return {"active": {"id": active.get("id"), "label": active["label"], "kind": active["kind"],
                           "provisional": active["kind"] == "power",
                           "terms": active.get("terms"), "range_L": active.get("range_L")},
                "last_fit": json.loads(row["fit_json"]) if row else None,
                "last_fit_at": row["created_at"] if row else None,
                "available_rows": {"real": len(real_rows), "including_demo": len(all_rows)},
                "min_rows": self.thresholds().weight_fit_min_fish}

    def fit_weight_model(self, user, include_demo=False):
        rows, scheme = self._fit_rows(include_demo)
        try:
            fit = weight.fit_models(rows, self.thresholds())
        except ValueError as exc:
            raise Invalid(str(exc)) from exc
        fit["cv_scheme"] = scheme
        chosen = fit[fit["selected"]]
        self.db.run("UPDATE weight_models SET active = 0")
        self.db.insert("weight_models", {"created_by": user, "kind": "ols", "model_json": json.dumps(chosen),
                                         "fit_json": json.dumps(fit), "includes_demo": int(include_demo),
                                         "active": 1})
        self.refresh_drafts()
        return self.weight_model_info()

    def reset_weight_model(self):
        self.db.run("UPDATE weight_models SET active = 0")
        self.refresh_drafts()
        return self.weight_model_info()

    # ------------------------------------------------------------------ evaluation
    def evaluation(self, include_demo=True):
        src = "" if include_demo else " AND r.source = 'real'"
        rounds = self.db.all("SELECT r.* FROM rounds r WHERE r.status = 'completed'" + src)
        hp, rp = [], []
        for r in rounds:
            snap = json.loads(r["snapshot_json"])
            is_pure_count = (
                r.get("capture_mode") == "batch"
                or (snap.get("health") or {}).get("status") == health.COUNT_ONLY
                or (r.get("capture_mode") == "auto" and (snap.get("summary") or {}).get("single_fish_count") == 0)
            )
            if r["tech_health"] and not is_pure_count:  # count-only rounds give no health verdict
                hp.append((snap["health"]["status"], r["tech_health"]))
            if r["tech_readiness"]:
                sys_r = snap["readiness"]["status"]
                rp.append((harvest.APPROACHING if sys_r == harvest.SIZE_REVIEW else sys_r, r["tech_readiness"]))
        fsrc = "" if include_demo else " AND f.source = 'real'"
        fish = self.db.all("SELECT f.*, r.capture_mode FROM fish f JOIN rounds r ON r.id = f.round_id WHERE 1 = 1"
                           + fsrc)
        batch_photo_fish = {
            p["fish_id"]
            for p in self.db.all("SELECT fish_id, result_json FROM photos WHERE current = 1")
            if (json.loads(p.get("result_json") or "{}") or {}).get("batch")
        }
        # Batch fish (in legacy batch rounds or auto rounds) are counted, never screened.
        screened_fish = [f for f in fish if f.get("capture_mode") != "batch" and f["id"] not in batch_photo_fish]
        tech_map = {"none": health.HEALTHY, "erosion": health.EROSION, "red_sores": health.RED_SORES,
                    "other": "Other defect"}
        screen_labels = list(health.CLASSES)
        screen_pairs = [(f["cls"] or "Not screened", tech_map[f["tech_signs"]]) for f in screened_fish
                        if f["tech_signs"]]
        refer_pairs = [(f["status"], health.REFER if f["tech_signs"] in ("erosion", "red_sores") else "no")
                       for f in screened_fish if f["tech_signs"]]
        sm = ev.agreement(screen_pairs, screen_labels)
        per_round = {}
        for f in fish:
            if f["est_weight_g"] is not None and f["scale_weight_g"] is not None:
                per_round.setdefault(f["round_id"], []).append((f["est_weight_g"], f["scale_weight_g"]))
        avg_pairs = [(sum(a for a, _ in v) / len(v), sum(b for _, b in v) / len(v)) for v in per_round.values()]
        n_demo = sum(1 for r in rounds if r["source"] == "demo")
        return {
            "health": {**ev.agreement(hp, HEALTH_LABELS), "refer_recall": ev.refer_recall(hp)},
            "readiness": ev.agreement(rp, READY_LABELS),
            "screening": {**sm, "n_reviewed": len(screen_pairs),
                          "other_or_unscreened": sum(1 for s, t in screen_pairs
                                                     if s not in screen_labels or t not in screen_labels),
                          "fish_refer_recall": ev.refer_recall(refer_pairs)},
            "length_error": ev.error_stats([(f["length_cm"], f["ruler_length_cm"]) for f in fish]),
            "weight_error": ev.error_stats([(f["est_weight_g"], f["scale_weight_g"]) for f in fish]),
            "avg_weight_error": ev.error_stats(avg_pairs),
            "retakes": self.retake_stats(include_demo),
            "weight_model": self.weight_model_info(),
            "rounds_used": len(rounds), "demo_rounds": n_demo,
            "benchmarks": self.benchmarks(),
        }

    def retake_stats(self, include_demo=True):
        row = self.db.one("SELECT COUNT(*) total, SUM(CASE WHEN p.ok = 0 THEN 1 ELSE 0 END) failed FROM photos p "
                          "JOIN fish f ON f.id = p.fish_id" + ("" if include_demo else " WHERE f.source = 'real'"))
        total, failed = row["total"] or 0, row["failed"] or 0
        return {"total": total, "failed": failed, "rate": round(failed / total, 4) if total else None}

    def benchmarks(self):
        from .benchmarks import load_benchmarks

        return load_benchmarks(self.settings.benchmarks_dir, self.screener.info())

    # ------------------------------------------------------------------ export / backup
    def export_csv(self, kind, round_id=None):
        buf = io.StringIO()
        if kind == "fish":
            sql = (
                "SELECT p.name pond, r.id round_id, r.sampled_at, r.days_of_culture, r.capture_mode, f.code, "
                "f.source, f.cls, f.conf, f.status, f.length_cm, f.area_cm2, f.est_weight_g, f.k, f.scale_weight_g, "
                "f.ruler_length_cm, f.tech_signs, f.tech_note, f.sides, "
                "(SELECT ph.result_json FROM photos ph WHERE ph.fish_id = f.id AND ph.current = 1 "
                "ORDER BY ph.id LIMIT 1) AS _result_json FROM fish f JOIN rounds r ON r.id = f.round_id "
                "JOIN ponds p ON p.id = r.pond_id"
            )
            params = ()
            if round_id is not None:
                if isinstance(round_id, bool) or not isinstance(round_id, int) or round_id <= 0:
                    raise Invalid("round_id must be a positive integer.")
                sql += " WHERE r.id = ?"
                params = (round_id,)
            sql += " ORDER BY r.sampled_at, f.id"
            rows = [self._csv_fish_row(row) for row in self.db.all(sql, params)]
        elif kind == "rounds":
            rows = []
            for r in self.db.all("SELECT r.*, p.name pond FROM rounds r JOIN ponds p ON p.id = r.pond_id "
                                 "ORDER BY r.sampled_at"):
                b = self._round_brief(r)
                rows.append({"pond": r["pond"], **{k: v for k, v in b.items()}})
        else:
            raise NotFound("Unknown export")
        if rows:
            w = csv.DictWriter(buf, fieldnames=list(rows[0]))
            w.writeheader()
            w.writerows(rows)
        return buf.getvalue()

    @staticmethod
    def _csv_fish_row(row):
        """One fish CSV row. Batch fish read as Tilapia / Counted with the segmenter's confidence."""
        row = dict(row)
        rj = row.pop("_result_json", None)
        row["capture_mode"] = row.get("capture_mode") or "single"
        b = (json.loads(rj or "{}") or {}).get("batch")
        if row["capture_mode"] == "batch" or b:
            row.update({"cls": pipeline.BATCH_CLASS, "conf": (b or {}).get("seg_conf"), "status": health.COUNTED})
        return row

    def backup_zip(self):
        out = io.BytesIO()
        with tempfile.TemporaryDirectory() as tmp:
            snap = Path(tmp) / "tilapiers.db"
            dst = sqlite3.connect(snap)
            with self.db._lock:
                self.db.conn.backup(dst)
            dst.close()
            with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
                z.write(snap, "tilapiers.db")
                for f in self.settings.uploads_dir.rglob("*"):
                    if f.is_file():
                        z.write(f, "uploads/" + f.relative_to(self.settings.uploads_dir).as_posix())
        return out.getvalue()

    def restore_zip(self, data):
        try:
            z = zipfile.ZipFile(io.BytesIO(data))
        except zipfile.BadZipFile as exc:
            raise Invalid("That file is not a Tilapiers backup (.zip).") from exc
        if "tilapiers.db" not in z.namelist():
            raise Invalid("The backup does not contain tilapiers.db.")
        with tempfile.TemporaryDirectory() as tmp:
            z.extract("tilapiers.db", tmp)
            src = sqlite3.connect(Path(tmp) / "tilapiers.db")
            try:
                if not src.execute("SELECT name FROM sqlite_master WHERE name = 'users'").fetchone():
                    raise Invalid("The backup database has no users table.")
                if not src.execute("SELECT 1 FROM users WHERE active = 1").fetchone():
                    raise Invalid("The backup has no active user.")
            finally:
                src.close()
            # Bring the staged copy up to the current schema and labels first, so a failure leaves live data intact.
            staged = Database(Path(tmp) / "tilapiers.db")
            try:
                with self.db._lock:
                    staged.conn.backup(self.db.conn)
            finally:
                staged.close()
        uploads = self.settings.uploads_dir
        shutil.rmtree(uploads, ignore_errors=True)
        uploads.mkdir(parents=True, exist_ok=True)
        root = uploads.resolve()
        for name in z.namelist():
            if name.startswith("uploads/") and not name.endswith("/"):
                target = (uploads / name[len("uploads/"):]).resolve()
                if root not in target.parents:
                    continue  # zip-slip guard
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(z.read(name))
        # photo paths in the restored DB point at this machine's uploads folder
        for p in self.db.all("SELECT id, path, annotated_path FROM photos"):
            vals = {}
            for col in ("path", "annotated_path"):
                if p[col]:
                    parts = Path(p[col]).parts
                    if "uploads" in parts:
                        rel = Path(*parts[parts.index("uploads") + 1:])
                        vals[col] = str(uploads / rel)
            self.db.update("photos", p["id"], vals)

    # ------------------------------------------------------------------ content
    def list_content(self):
        return self.db.all("SELECT key, title, body_md, updated_at FROM content ORDER BY key")

    def get_content(self, key):
        c = self.db.one("SELECT key, title, body_md, updated_at FROM content WHERE key = ?", (key,))
        if not c:
            raise NotFound("Page not found")
        return c

    def set_content(self, key, title, body_md):
        self.db.run("INSERT INTO content (key, title, body_md, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) "
                    "DO UPDATE SET title = excluded.title, body_md = excluded.body_md, updated_at = excluded.updated_at",
                    (key, title, body_md, time.time()))
        return self.get_content(key)
