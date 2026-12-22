import csv
import io
import json
import sqlite3
from contextlib import closing
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

import cv2
import numpy as np
import pytest
from fakes import FakeScreener
from fastapi.testclient import TestClient
from synth import fish_photo

from tilapiers.db import Database
from tilapiers.main import create_app
from tilapiers.services import Invalid, NotFound, Services
from tilapiers.vision import pipeline
from tilapiers.vision.pipeline import process_batch_photo


class FakeSegmenter:
    available = True

    def __init__(self, fish=(), found=None):
        self.fish = list(fish)
        self.found = len(self.fish) if found is None else found

    def predict(self, _img, conf):
        assert conf == 0.45
        return self.fish, self.found


def detected_fish(x, y, width=24, height=24, score=0.95):
    return {
        "box": [x, y, x + width, y + height],
        "seg_conf": score,
        "rect": (x, y, width, height),
        "mask": np.full((height, width), 255, dtype=np.uint8),
    }


@pytest.fixture
def batch_service(settings):
    settings.data_dir.mkdir(parents=True)
    with closing(Database(settings.db_path)) as db:
        yield Services(db, settings, FakeScreener(), FakeSegmenter())


@pytest.fixture
def batch_round(batch_service):
    pond = batch_service.create_pond({"name": "Batch pond"})
    return batch_service.create_round(pond["id"], {"capture_mode": "batch"}, "operator")


@pytest.fixture
def photo():
    return np.full((240, 360, 3), 120, dtype=np.uint8)


@pytest.fixture
def jpeg(photo):
    ok, data = cv2.imencode(".jpg", photo)
    assert ok
    return data.tobytes()


def test_no_tilapia_explains_threshold_and_persists_no_fish(batch_service, batch_round, photo, jpeg, tmp_path):
    svc = batch_service
    annotated = tmp_path / "empty-annotation.jpg"
    result = process_batch_photo(photo, svc.thresholds(), svc.segmenter, annotated)
    assert result["ok"] and result["annotated"]
    assert cv2.imread(str(annotated)) is not None
    assert result["fish_count"] == 0
    assert any("No tilapia found" in reason and "45%" in reason for reason in result["reasons"])

    saved = svc.upload_batch_photo(batch_round["id"], jpeg)
    assert saved["batch"]["fish_count"] == 0
    assert saved["round"]["fish"] == []
    assert saved["round"]["batches"] == []
    assert_count_only(saved["round"]["assessment"], 0)


def test_batch_annotation_rounds_half_pixel_height_up(batch_service, tmp_path):
    photo = np.full((721, 2560, 3), 120, dtype=np.uint8)
    annotated = tmp_path / "half-pixel-height.jpg"

    result = process_batch_photo(photo, batch_service.thresholds(), FakeSegmenter(), annotated)

    assert result["annotated"]
    assert cv2.imread(str(annotated)).shape[:2] == (361, 1280)


def assert_count_only(assessment, n):
    assert assessment["health"]["status"] == "Count only"
    summary = assessment["summary"]
    assert (summary["n_fish"], summary["n_screened"], summary["tilapia_count"]) == (n, 0, n)
    assert summary["status_counts"] == {"Counted": n}


def test_batch_counts_fish_in_reading_order_without_calling_screener(batch_service, batch_round, jpeg, monkeypatch):
    svc = batch_service

    def must_not_predict(*_args):
        pytest.fail("Batch upload must not call lesion screening")

    monkeypatch.setattr(svc.screener, "predict", must_not_predict)
    later_band = detected_fish(0, 45, score=0.96)
    upper_right = detected_fish(110, 0, score=0.91)
    upper_left = detected_fish(30, 13, score=0.83)
    svc._segmenter = FakeSegmenter([later_band, upper_right, upper_left])
    uploaded = svc.upload_batch_photo(batch_round["id"], jpeg)
    batch, round_view = uploaded["batch"], uploaded["round"]

    assert batch["fish_count"] == 3
    assert not {"healthy_count", "flagged_count"} & batch.keys()
    assert [(f["cls"], f["status"], f["conf"], f["seg_conf"]) for f in batch["fish"]] == [
        ("Tilapia", "Counted", score, score) for score in (0.83, 0.91, 0.96)
    ]
    assert [f["box"] for f in batch["fish"]] == [[30, 13, 54, 37], [110, 0, 134, 24], [0, 45, 24, 69]]
    assert [f["code"] for f in round_view["fish"]] == ["B1-01", "B1-02", "B1-03"]
    assert round_view["batches"][0]["id"] == batch["id"]
    stored = [f["photos"][0] for f in round_view["fish"]]
    assert [(p["side"], p["batch"]["index"], p["batch"]["status"]) for p in stored] == [
        ("A", 1, "Counted"), ("A", 2, "Counted"), ("A", 3, "Counted"),
    ]
    assert all(p["top"] is None for p in stored)
    assert all(f["status"] == "Counted" for f in round_view["fish"])
    assert all("screen" not in reason.lower() for reason in batch["reasons"])
    assert_count_only(round_view["assessment"], 3)
    assert_count_only(svc.complete_round(batch_round["id"])["assessment"], 3)
    rows = csv.DictReader(io.StringIO(svc.export_csv("fish", batch_round["id"])))
    assert [(r["capture_mode"], r["cls"], r["conf"], r["status"]) for r in rows] == [
        ("batch", "Tilapia", score, "Counted") for score in ("0.83", "0.91", "0.96")
    ]
    for kind in ("raw", "annotated"):
        files = {svc.photo_file(p["id"], kind) for p in stored}
        assert len(files) == 1
        assert cv2.imread(files.pop()) is not None


def test_batch_discloses_pre_cap_count(batch_service, photo, tmp_path):
    fish = [detected_fish(x, y) for y in range(0, 200, 40) for x in range(0, 300, 30)]
    segmenter = FakeSegmenter(fish, found=61)
    result = process_batch_photo(photo, batch_service.thresholds(), segmenter, tmp_path / "cap.jpg")
    assert result["fish_count"] == len(result["fish"]) == 50
    assert "Showing the 50 clearest fish of 61 found." in result["reasons"]


def test_edge_fish_with_a_tiny_box_is_counted_without_screening(batch_service, photo, tmp_path):
    tiny = detected_fish(0, 0, width=15, height=24)
    result = process_batch_photo(photo, batch_service.thresholds(), FakeSegmenter([tiny]),
                                 tmp_path / "tiny.jpg")
    assert result["fish_count"] == 1
    assert result["fish"][0] == {
        "index": 1, "box": tiny["box"], "seg_conf": 0.95, "cls": "Tilapia", "conf": 0.95, "status": "Counted",
    }


def test_place_tags_clamps_edges_and_separates_identical_centres():
    assert pipeline.place_tags([(0, 0), (0, 0), (100, 80)], [(20, 10)] * 3, 100, 80) == [
        (0, 0, 20, 10), (0, 19, 20, 29), (80, 70, 100, 80),
    ]
    assert pipeline.place_tags([(50, 40)], [(200, 100)], 100, 80) == [(0, 0, 100, 80)]


def test_batch_tags_use_scaled_mask_centroid_and_empty_mask_falls_back(batch_service, photo, tmp_path, monkeypatch):
    asymmetric = detected_fish(40, 60)
    asymmetric["mask"][:] = 0
    asymmetric["mask"][3:6, 7:12] = 255
    empty = detected_fish(80, 64)
    empty["mask"][:] = 0
    assert pipeline._mask_centroid(asymmetric) == (49, 64)
    assert pipeline._mask_centroid(empty) == (92, 76)
    place_tags = pipeline.place_tags

    def record_centres(centres, sizes, width, height):
        scale = 960 / photo.shape[1]
        assert np.asarray(centres) == pytest.approx(np.array([(49, 64), (92, 76)]) * scale)
        return place_tags(centres, sizes, width, height)

    monkeypatch.setattr(pipeline, "place_tags", record_centres)
    process_batch_photo(photo, batch_service.thresholds(), FakeSegmenter([empty, asymmetric]), tmp_path / "tags.jpg")


def test_batch_upload_rejects_single_mode(batch_service, batch_round, jpeg):
    round_view = batch_service.create_round(batch_round["pond_id"], {"capture_mode": "single"}, "operator")
    assert round_view["capture_mode"] == "single"
    with pytest.raises(Invalid, match="takes single-fish photos"):
        batch_service.upload_batch_photo(round_view["id"], jpeg)


def test_single_photo_upload_rejects_counted_batch_fish(settings, jpeg, monkeypatch):
    monkeypatch.setenv("TILAPIERS_OPERATOR_PASSWORD", "test-password")
    app = create_app(settings, screener=FakeScreener(), segmenter=FakeSegmenter([detected_fish(0, 0)]))
    with TestClient(app) as client:
        assert client.post("/api/auth/login", json={"username": "operator", "password": "test-password"}).status_code == 200
        svc = app.state.services
        pond = svc.create_pond({"name": "Batch upload guard"})
        rid = svc.create_round(pond["id"], {"capture_mode": "batch"}, "operator")["id"]
        before = svc.upload_batch_photo(rid, jpeg)["round"]
        fid = before["fish"][0]["id"]

        response = client.post(f"/api/fish/{fid}/photos/A", files={"file": ("fish.jpg", jpeg, "image/jpeg")})

        assert response.status_code == 400
        assert "batch photos only" in response.json()["detail"]
        after = svc.get_round(rid)
        assert after["fish"][0]["status"] == "Counted"
        assert svc.db.one("SELECT status FROM fish WHERE id = ?", (fid,))["status"] == "Counted"
        assert after["batches"] == before["batches"]


def test_create_round_rejects_explicitly_blank_capture_mode(batch_service, batch_round):
    with pytest.raises(Invalid, match="Capture mode"):
        batch_service.create_round(batch_round["pond_id"], {"capture_mode": ""}, "operator")


def test_completed_round_rejects_batch_upload_and_deletion(batch_service, batch_round, jpeg):
    svc = batch_service
    svc._segmenter = FakeSegmenter([detected_fish(0, 0)])
    rid = batch_round["id"]
    batch = svc.upload_batch_photo(rid, jpeg)["batch"]
    svc.complete_round(rid)

    with pytest.raises(Invalid, match="completed round"):
        svc.upload_batch_photo(rid, jpeg)
    with pytest.raises(Invalid, match="completed round"):
        svc.delete_batch(rid, batch["id"])
    assert len(svc.get_round(rid)["fish"]) == 1


def test_batch_adjustment_is_atomic_canonical_and_updates_counts(batch_service, batch_round, jpeg):
    svc = batch_service
    svc._segmenter = FakeSegmenter([detected_fish(0, 0), detected_fish(50, 0), detected_fish(100, 0)])
    rid = batch_round["id"]
    uploaded = svc.upload_batch_photo(rid, jpeg)
    bid = uploaded["batch"]["id"]

    adjusted = svc.set_batch_adjustment(rid, bid, {"adjusted_count": 7})
    assert adjusted["batches"][0]["fish_count"] == 3
    assert adjusted["batches"][0]["adjusted_count"] == 7
    assert adjusted["batches"][0]["effective_count"] == 7
    assert adjusted["assessment"]["summary"]["ai_tilapia_count"] == 3
    assert adjusted["assessment"]["summary"]["tilapia_count"] == 7
    assert adjusted["assessment"]["summary"]["n_fish"] == 7
    stored = [json.loads(row["result_json"])["batch"] for row in svc.db.all(
        "SELECT result_json FROM photos WHERE fish_id IN (SELECT id FROM fish WHERE round_id = ?)", (rid,))]
    assert all(item["adjusted_count"] == 7 for item in stored)

    reset = svc.set_batch_adjustment(rid, bid, {"adjusted_count": 3})
    assert reset["batches"][0]["adjusted_count"] is None
    assert reset["batches"][0]["effective_count"] == 3
    assert all("adjusted_count" not in json.loads(row["result_json"])["batch"] for row in svc.db.all(
        "SELECT result_json FROM photos WHERE fish_id IN (SELECT id FROM fish WHERE round_id = ?)", (rid,)))

    for value, message in [(-1, "between 0 and 500"), (501, "between 0 and 500"), (1.5, "integer or null"),
                           (True, "integer or null"), ("7", "integer or null")]:
        with pytest.raises(Invalid, match=message):
            svc.set_batch_adjustment(rid, bid, {"adjusted_count": value})
    with pytest.raises(Invalid, match="required"):
        svc.set_batch_adjustment(rid, bid, {})

    svc.complete_round(rid)
    with pytest.raises(Invalid, match="completed round"):
        svc.set_batch_adjustment(rid, bid, {"adjusted_count": -1})


def test_batch_adjustment_api_returns_matching_400_messages(settings, jpeg, monkeypatch):
    monkeypatch.setenv("TILAPIERS_OPERATOR_PASSWORD", "test-password")
    app = create_app(settings, screener=FakeScreener(), segmenter=FakeSegmenter([detected_fish(0, 0)]))
    with TestClient(app) as client:
        assert client.post("/api/auth/login", json={"username": "operator", "password": "test-password"}).status_code == 200
        pond = client.post("/api/ponds", json={"name": "Adjustment API pond"}).json()
        rid = client.post("/api/rounds", json={"pond_id": pond["id"], "capture_mode": "batch"}).json()["id"]
        uploaded = client.post(f"/api/rounds/{rid}/batch-photo", files={"file": ("batch.jpg", jpeg, "image/jpeg")}).json()
        path = f"/api/rounds/{rid}/batches/{uploaded['batch']['id']}"
        cases = [
            ({}, "adjusted_count is required."),
            ({"adjusted_count": -1}, "adjusted_count must be between 0 and 500."),
            ({"adjusted_count": 501}, "adjusted_count must be between 0 and 500."),
            ({"adjusted_count": 1.5}, "adjusted_count must be an integer or null."),
            ({"adjusted_count": True}, "adjusted_count must be an integer or null."),
            ({"adjusted_count": "1"}, "adjusted_count must be an integer or null."),
        ]
        for body, message in cases:
            response = client.patch(path, json=body)
            assert (response.status_code, response.json()["detail"]) == (400, message)
        assert client.patch(path, json={"adjusted_count": 4}).json()["batches"][0]["effective_count"] == 4
        missing = client.patch(f"/api/rounds/{rid}/batches/missing", json={"adjusted_count": 4})
        assert (missing.status_code, missing.json()["detail"]) == (404, "Batch photo not found")
        assert client.post(f"/api/rounds/{rid}/complete").status_code == 200
        response = client.patch(path, json={"adjusted_count": -1})
        assert (response.status_code, response.json()["detail"]) == (400, "A completed round cannot be edited.")


def test_delete_batch_removes_just_its_fish_and_shared_files(batch_service, batch_round, jpeg):
    svc = batch_service
    svc._segmenter = FakeSegmenter([detected_fish(0, 0), detected_fish(50, 0)])
    rid = batch_round["id"]
    first = svc.upload_batch_photo(rid, jpeg)
    second = svc.upload_batch_photo(rid, jpeg)
    p = first["round"]["fish"][0]["photos"][0]["id"]
    removed_files = [Path(svc.photo_file(p, kind)) for kind in ("raw", "annotated")]

    remaining = svc.delete_batch(rid, first["batch"]["id"])
    assert [f["code"] for f in remaining["fish"]] == ["B2-01", "B2-02"]
    assert [b["id"] for b in remaining["batches"]] == [second["batch"]["id"]]
    assert all(not path.exists() for path in removed_files)
    assert Path(svc.photo_file(remaining["fish"][0]["photos"][0]["id"], "annotated")).exists()
    with pytest.raises(NotFound, match="Batch photo not found"):
        svc.delete_batch(rid, first["batch"]["id"])


def test_batch_uploads_in_the_same_millisecond_keep_independent_ids_and_media(
    batch_service, batch_round, jpeg, monkeypatch,
):
    monkeypatch.setattr("tilapiers.services.time", SimpleNamespace(time=lambda: 1_735_689_600.0))
    svc = batch_service
    svc._segmenter = FakeSegmenter([detected_fish(0, 0)])
    rid = batch_round["id"]

    first = svc.upload_batch_photo(rid, jpeg)
    second = svc.upload_batch_photo(rid, jpeg)
    assert first["batch"]["id"] != second["batch"]["id"]
    assert [b["fish_count"] for b in second["round"]["batches"]] == [1, 1]
    assert first["batch"]["annotated_url"] != second["batch"]["annotated_url"]


def test_opening_a_pre_batch_file_migrates_existing_rounds_to_single(settings):
    settings.data_dir.mkdir(parents=True)
    with closing(Database(settings.db_path)) as db:
        pond = db.insert("ponds", {"name": "Legacy pond"})
    with closing(sqlite3.connect(settings.db_path)) as legacy, legacy:
        legacy.execute("ALTER TABLE rounds DROP COLUMN capture_mode")
        rid = legacy.execute("INSERT INTO rounds (pond_id, sampled_at, created_at) VALUES (?, ?, ?)",
                             (pond, "2025-01-01", 1)).lastrowid

    for _ in range(2):
        with closing(Database(settings.db_path)) as db:
            round_view = Services(db, settings, FakeScreener()).get_round(rid)
            assert round_view["capture_mode"] == "single"
            assert round_view["batches"] == []


@pytest.mark.parametrize("restore", [False, True], ids=["reopen", "restore"])
def test_legacy_batch_snapshot_reads_as_count_only_and_is_excluded_from_agreement(
    batch_service, batch_round, tmp_path, restore,
):
    svc = batch_service
    svc.screener = FakeScreener("Red sores", 0.92)
    single = svc.create_round(batch_round["pond_id"], {"sampled_at": "2025-01-01", "capture_mode": "single"}, "operator")
    fish = svc.add_fish(single["id"], {})
    ok, jpeg = cv2.imencode(".jpg", fish_photo())
    assert ok
    upload = svc.upload_photo(fish["id"], "A", jpeg.tobytes())
    assert (upload["fish"]["cls"], upload["fish"]["conf"], upload["fish"]["status"]) == ("Red sores", 0.92, "Needs action")
    svc.review_fish(fish["id"], "red_sores", "Confirmed", "operator")
    completed = svc.complete_round(single["id"])
    assert completed["assessment"]["health"]["status"] == "Needs action"
    svc.set_round_assessment(single["id"], "Needs action", None, "operator")
    single_latest = svc.pond_overview(single["pond_id"])["latest"]
    assert single_latest["health"] == single_latest["tech_health"] == "Needs action"
    assert svc.dashboard()["ponds"][0]["latest"]["tech_health"] == "Needs action"

    rid = batch_round["id"]
    fid = svc.db.insert("fish", {"round_id": rid, "code": "B1-01", "cls": "Red sores", "conf": 0.92,
                                 "status": "Needs action", "tech_signs": "red_sores"})
    quality_note = "Quality note: Photo is too dark."
    svc.db.insert("photos", {"fish_id": fid, "side": "A", "path": "legacy.jpg", "ok": 1, "result_json": json.dumps({
        "top": {"cls": "Red sores", "conf": 0.92},
        "batch": {"id": "legacy-batch", "n": 1, "index": 1, "fish_count": 1, "seg_conf": 0.87, "status": "Flagged"},
        "reasons": ["Screening model unavailable: fish counted but not screened.", "1 fish not screened.", quality_note],
    })})
    snapshot_json = json.dumps(completed["assessment"])
    svc.db.update("rounds", rid, {"status": "completed", "sampled_at": "2025-01-02", "completed_at": 2,
                                  "snapshot_json": snapshot_json, "tech_health": "Needs action"})

    settings = svc.settings
    if restore:
        svc.create_user({"username": "operator", "password": "test-password", "full_name": "Test operator"})
        destination = tmp_path / "legacy-restore"
        destination.mkdir()
        settings = replace(settings, data_dir=destination, db_path=destination / "tilapiers.db",
                           uploads_dir=destination / "uploads")
    with closing(Database(settings.db_path)) as db:
        reopened = Services(db, settings, FakeScreener())
        if restore:
            reopened.restore_zip(svc.backup_zip())
        view = reopened.get_round(rid)
        assert_count_only(view["assessment"], 1)
        assert view["fish"][0]["status"] == "Counted"
        assert view["batches"][0]["reasons"] == [quality_note]
        assert not {"healthy_count", "flagged_count"} & view["batches"][0].keys()
        pond = reopened.pond_overview(batch_round["pond_id"])
        latest = reopened.dashboard()["ponds"][0]["latest"]
        for brief in (pond["rounds"][0], pond["latest"], latest):
            assert (brief["id"], brief["capture_mode"], brief["health"], brief["refer"]) == (rid, "batch", "Count only", 0)
            assert brief["tech_health"] is None
        assert_count_only(pond["latest"]["assessment"], 1)
        assert pond["rounds"][1]["health"] == "Needs action"
        assert pond["rounds"][1]["tech_health"] == "Needs action"

        round_rows = csv.DictReader(io.StringIO(reopened.export_csv("rounds")))
        assert {int(r["id"]): r["tech_health"] for r in round_rows} == {single["id"]: "Needs action", rid: ""}

        rows = csv.DictReader(io.StringIO(reopened.export_csv("fish")))
        assert [(r["capture_mode"], r["cls"], r["conf"], r["status"]) for r in rows] == [
            ("single", "Red sores", "0.92", "Needs action"), ("batch", "Tilapia", "0.87", "Counted"),
        ]
        evaluation = reopened.evaluation(include_demo=False)
        assert evaluation["rounds_used"] == 2
        assert evaluation["health"]["n"] == evaluation["screening"]["n_reviewed"] == 1
        assert evaluation["health"]["refer_recall"] == evaluation["screening"]["fish_refer_recall"] == 1
        assert db.one("SELECT status FROM fish WHERE id = ?", (fid,))["status"] == "Needs action"
        assert db.one("SELECT snapshot_json, tech_health FROM rounds WHERE id = ?", (rid,)) == {
            "snapshot_json": snapshot_json, "tech_health": "Needs action",
        }


def test_backup_restore_rebases_shared_batch_files_and_keeps_batch_fish(batch_service, batch_round, jpeg, tmp_path):
    svc = batch_service
    svc.create_user({"username": "operator", "password": "test-password", "full_name": "Test operator"})
    svc._segmenter = FakeSegmenter([detected_fish(0, 0), detected_fish(50, 0)])
    rid = batch_round["id"]
    original = svc.upload_batch_photo(rid, jpeg)
    p = original["round"]["fish"][0]["photos"][0]["id"]
    data = svc.backup_zip()
    destination = tmp_path / "restore"
    destination.mkdir()
    settings = replace(svc.settings, data_dir=destination, db_path=destination / "tilapiers.db",
                       uploads_dir=destination / "uploads")

    with closing(Database(settings.db_path)) as db:
        restored = Services(db, settings, FakeScreener())
        restored.restore_zip(data)
        round_view = restored.get_round(rid)
        assert round_view["capture_mode"] == "batch"
        assert round_view["batches"] == original["round"]["batches"]
        assert [f["code"] for f in round_view["fish"]] == ["B1-01", "B1-02"]
        for kind in ("raw", "annotated"):
            path = Path(restored.photo_file(p, kind))
            assert path.is_relative_to(settings.uploads_dir)
            assert path.read_bytes() == Path(svc.photo_file(p, kind)).read_bytes()

def test_deleting_one_batch_fish_keeps_stored_ai_count(batch_service, batch_round, jpeg):
    svc = batch_service
    svc._segmenter = FakeSegmenter([detected_fish(0, 0), detected_fish(50, 0), detected_fish(100, 0)])
    rid = batch_round["id"]
    uploaded = svc.upload_batch_photo(rid, jpeg)
    fish_id = uploaded["round"]["fish"][0]["id"]

    svc.delete_fish(fish_id)
    view = svc.get_round(rid)
    assert len(view["fish"]) == 2
    assert view["batches"][0]["fish_count"] == 3
    assert view["batches"][0]["effective_count"] == 3
    assert view["assessment"]["summary"]["ai_tilapia_count"] == 3
    assert view["assessment"]["summary"]["tilapia_count"] == 3

def test_invalid_restored_batch_adjustment_is_ignored(batch_service, batch_round, jpeg):
    svc = batch_service
    svc._segmenter = FakeSegmenter([detected_fish(0, 0), detected_fish(50, 0)])
    rid = batch_round["id"]
    uploaded = svc.upload_batch_photo(rid, jpeg)
    rows = svc.db.all("SELECT id, result_json FROM photos WHERE fish_id IN (SELECT id FROM fish WHERE round_id = ?)", (rid,))
    for row in rows:
        result = json.loads(row["result_json"])
        result["batch"]["adjusted_count"] = "garbage"
        svc.db.run("UPDATE photos SET result_json = ? WHERE id = ?", (json.dumps(result), row["id"]))
    view = svc.get_round(rid)
    assert view["batches"][0]["adjusted_count"] is None
    assert view["batches"][0]["effective_count"] == 2
    assert view["assessment"]["summary"]["tilapia_count"] == 2
