import io
import sqlite3
import zipfile
from contextlib import closing
from pathlib import Path

import cv2
import pytest
from fakes import FakeScreener
from synth import board_photo

from tilapiers.auth import hash_password
from tilapiers.db import Database
from tilapiers.seed import seed_base
from tilapiers.services import Invalid, Services


def _jpg(img):
    return cv2.imencode(".jpg", img)[1].tobytes()


@pytest.fixture
def svc(settings):
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    with closing(Database(settings.db_path)) as db:
        s = Services(db, settings, FakeScreener("Red sores", 0.8), None)
        s.update_thresholds({"board_width_cm": 38.0, "board_height_cm": 26.0}, "test", confirmed=False)
        yield s


@pytest.fixture
def rnd(svc):
    pond = svc.create_pond({"name": "Pond 1", "stocked_count": 1000, "stocked_at": "2026-06-01"})
    return svc.create_round(pond["id"], {"days_of_culture": 120, "board_mode": True}, "operator")


@pytest.fixture
def legacy_database(tmp_path):
    path = tmp_path / "legacy.db"
    with closing(Database(path)) as db:
        pond = db.insert("ponds", {"name": "Legacy pond", "created_at": 0})
        round_id = db.insert("rounds", {
            "pond_id": pond, "sampled_at": "2026-10-01", "created_by": "caretaker", "created_at": 0,
        })
        fish_id = db.insert("fish", {"round_id": round_id, "code": "Legacy fish", "created_at": 0})
        db.insert("photos", {"fish_id": fish_id, "side": "A", "path": "uploads/legacy.jpg", "ok": 1, "created_at": 0})

    users = [
        (4, "caretaker", "Legacy Caretaker", "caretaker", hash_password("legacy-password"), 1, 123.5),
        (7, "technician", "Legacy Technician", "technician", "tech-hash", 0, 124.5),
        (9, "admin", "Legacy Administrator", "admin", "admin-hash", 0, 125.5),
    ]
    with closing(sqlite3.connect(path)) as conn, conn:
        conn.executescript("""
            DROP TABLE users;
            CREATE TABLE users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE,
                full_name TEXT,
                role TEXT NOT NULL CHECK (role IN ('caretaker', 'technician', 'admin')),
                pw_hash TEXT NOT NULL,
                active INTEGER NOT NULL DEFAULT 1,
                created_at REAL NOT NULL
            );
        """)
        conn.executemany("INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)", users)
    return path, users, round_id


def test_upload_side_a_screens_and_measures(svc, rnd):
    fish = svc.add_fish(rnd["id"])
    out = svc.upload_photo(fish["id"], "A", _jpg(board_photo()))
    assert out["photo"]["ok"], out["photo"]["result"]["reasons"]
    f = out["fish"]
    assert f["cls"] == "Red sores" and f["conf"] == 0.8
    assert abs(f["length_cm"] - 20) < 1
    assert f["status"] == "Refer to technician"
    assert f["est_weight_g"] is not None and f["k"] is not None
    assert f["sides"] == 1


def test_missing_marker_photo_is_rejected_and_fish_not_processed(svc, rnd):
    fish = svc.add_fish(rnd["id"])
    out = svc.upload_photo(fish["id"], "A", _jpg(board_photo(cover_marker=0)))
    assert not out["photo"]["ok"]
    assert out["fish"]["cls"] is None
    assert out["fish"]["status"] == "Not screened"


def test_retake_replaces_side(svc, rnd):
    fish = svc.add_fish(rnd["id"])
    svc.upload_photo(fish["id"], "A", _jpg(board_photo(cover_marker=0)))
    out = svc.upload_photo(fish["id"], "A", _jpg(board_photo()))
    assert out["photo"]["ok"]
    assert len(svc.get_round(rnd["id"])["fish"][0]["photos"]) == 1
    assert svc.retake_stats()["failed"] == 1


def test_empty_round_completes_as_insufficient(svc, rnd):
    done = svc.complete_round(rnd["id"])
    a = done["assessment"]
    assert a["readiness"]["status"] == "Insufficient data"
    assert a["health"]["status"] == "Insufficient data"


def test_snapshot_unchanged_after_cutoff_change(svc, rnd):
    fish = svc.add_fish(rnd["id"])
    svc.upload_photo(fish["id"], "A", _jpg(board_photo()))
    before = svc.complete_round(rnd["id"])["assessment"]
    svc.update_thresholds({"referral_conf": 0.95, "target_weight_g": 10}, "operator", confirmed=False)
    after = svc.get_round(rnd["id"])["assessment"]
    assert after == before
    assert after["health"]["status"] == "Refer to technician"


def test_biomass_uses_count(svc, rnd):
    fish = svc.add_fish(rnd["id"])
    svc.upload_photo(fish["id"], "A", _jpg(board_photo()))
    s = svc.round_assessment(rnd["id"])["summary"]
    assert s["biomass_kg"] == pytest.approx(s["avg_weight_g"] * 1000 / 1000, rel=1e-3)


def test_users_authenticate(svc):
    created = svc.create_user({"username": "operator", "password": "secret123", "full_name": "Operator"})
    assert "role" not in created
    assert svc.authenticate("operator", "secret123") == created
    assert svc.authenticate("operator", "wrong") is None


def test_threshold_history_records_changes(svc):
    svc.update_thresholds({"target_weight_g": 280}, "operator", confirmed=True)
    meta = svc.thresholds_meta()
    assert meta["values"]["target_weight_g"] == 280
    assert meta["confirmed"] is True
    assert meta["history"][0]["changes"]["target_weight_g"] == [300.0, 280.0]


@pytest.mark.parametrize("changes", [{"det_conf": 5}, {"ready_share": 2}, {"min_screened_share": -0.1},
                                     {"target_weight_g": 0}, {"det_conf": "abc"}])
def test_out_of_range_cutoffs_rejected(svc, changes):
    with pytest.raises(Invalid):
        svc.update_thresholds(changes, "operator")


def test_verified_label_accepts_defect_codes_and_rejects_disease_codes(svc, rnd):
    fish = svc.add_fish(rnd["id"])
    assert svc.review_fish(fish["id"], "red_sores", None, "operator")["tech_signs"] == "red_sores"
    with pytest.raises(Invalid):
        svc.review_fish(fish["id"], "tilv", None, "operator")


def test_migrates_legacy_users_table(legacy_database):
    path, users, round_id = legacy_database
    expected = [(*row[:3], "operator", *row[4:]) for row in users]
    for _ in range(2):
        with closing(Database(path)) as db:
            sql = db.one("SELECT sql FROM sqlite_master WHERE name = ?", ("users",))["sql"]
            assert "CHECK" not in sql.upper()
            rows = db.all("SELECT id, username, full_name, role, pw_hash, active, created_at FROM users ORDER BY id")
            assert [tuple(row.values()) for row in rows] == expected
            assert db.one("SELECT created_by FROM rounds WHERE id = ?", (round_id,)) == {"created_by": "caretaker"}
            assert db.one("SELECT side, path FROM photos") == {"side": "A", "path": "uploads/legacy.jpg"}


@pytest.mark.parametrize("active_user", [True, False])
def test_restore_legacy_backup(svc, legacy_database, active_user):
    path, _, round_id = legacy_database
    if not active_user:
        with closing(sqlite3.connect(path)) as conn, conn:
            conn.execute("UPDATE users SET active = 0")
    raw_photo = b"legacy photo"
    backup = io.BytesIO()
    with zipfile.ZipFile(backup, "w") as archive:
        archive.write(path, "tilapiers.db")
        archive.writestr("uploads/legacy.jpg", raw_photo)

    if not active_user:
        with pytest.raises(Invalid, match=r"^The backup has no active user\.$"):
            svc.restore_zip(backup.getvalue())
        assert svc.list_ponds() == []
        return

    svc.restore_zip(backup.getvalue())
    with closing(Database(svc.settings.db_path)) as db:
        restored = Services(db, svc.settings, FakeScreener(), None)
        assert db.all("SELECT username, role FROM users WHERE active = 1") == [
            {"username": "caretaker", "role": "operator"}
        ]
        assert "CHECK" not in db.one("SELECT sql FROM sqlite_master WHERE name = ?", ("users",))["sql"].upper()
        fish = restored.get_round(round_id)["fish"][0]
        assert fish["code"] == "Legacy fish"
        assert Path(restored.photo_file(fish["photos"][0]["id"], "raw")).read_bytes() == raw_photo
        seed_base(restored, demo=True)
        assert restored.authenticate("operator", "operator123")["username"] == "operator"


def test_old_disease_labels_are_converted_when_the_database_opens(settings):
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    db = Database(settings.db_path)
    pond = db.insert("ponds", {"name": "P", "created_at": 0})
    rid = db.insert("rounds", {"pond_id": pond, "sampled_at": "2026-10-01", "created_at": 0,
                               "snapshot_json": '{"classes": {"Healthy": 1, "Aeromonas": 0, "TiLV": 2}}'})
    fid = db.insert("fish", {"round_id": rid, "code": "F01", "cls": "TiLV", "tech_signs": "aeromonas",
                             "reasons_json": '["Signs consistent with TiLV at 80% confidence."]', "created_at": 0})
    db.insert("photos", {"fish_id": fid, "side": "A", "path": "x", "ok": 1, "created_at": 0,
                         "result_json": '{"top": {"cls": "No visible defect", "conf": 0.9}}'})
    fid2 = db.insert("fish", {"round_id": rid, "code": "F02", "cls": "No visible defect", "created_at": 0})
    db.close()
    db = Database(settings.db_path)
    f = db.one("SELECT * FROM fish WHERE id = ?", (fid,))
    assert (f["cls"], f["tech_signs"]) == ("Skin erosion", "red_sores")
    assert "TiLV" not in f["reasons_json"]
    snap = db.one("SELECT snapshot_json FROM rounds WHERE id = ?", (rid,))["snapshot_json"]
    assert '"Skin erosion": 2' in snap and "Aeromonas" not in snap
    assert '"Healthy"' in db.one("SELECT result_json FROM photos")["result_json"]
    assert db.one("SELECT cls FROM fish WHERE id = ?", (fid2,))["cls"] == "Healthy"
