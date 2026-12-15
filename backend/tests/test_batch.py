import sqlite3
from contextlib import closing
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

import cv2
import numpy as np
import pytest
from fakes import FakeScreener

from tilapiers.db import Database
from tilapiers.services import Invalid, NotFound, Services
from tilapiers.vision.pipeline import process_batch_photo


class FakeSegmenter:
    available = True

    def __init__(self, fish=(), found=None):
        self.fish = list(fish)
        self.found = len(self.fish) if found is None else found

    def predict(self, _img, conf):
        assert conf == 0.65
        return self.fish, self.found


def detected_fish(x, y, width=24, height=24, score=0.95):
    return {
        "box": [x, y, x + width, y + height],
        "seg_conf": score,
        "rect": (x, y, width, height),
        "mask": np.full((height, width), 255, dtype=np.uint8),
    }


class UnavailableScreener(FakeScreener):
    available = False

    def predict(self, *_args):
        pytest.fail("An unavailable screener should not be called")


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
    result = process_batch_photo(photo, svc.thresholds(), svc.segmenter, svc.screener, annotated)
    assert result["ok"] and result["annotated"]
    assert cv2.imread(str(annotated)) is not None
    assert result["fish_count"] == 0
    assert any("No tilapia found" in reason and "65%" in reason for reason in result["reasons"])

    saved = svc.upload_batch_photo(batch_round["id"], jpeg)
    assert saved["batch"]["fish_count"] == 0
    assert saved["round"]["fish"] == []
    assert saved["round"]["batches"] == []


@pytest.mark.parametrize(("cls", "status", "counts"), [
    ("Healthy", "Healthy", (3, 0)),
    ("Red sores", "Flagged", (0, 3)),
])
def test_batch_stores_screened_fish_in_six_band_reading_order(batch_service, batch_round, jpeg, cls, status, counts):
    svc = batch_service
    svc.screener = FakeScreener(cls)
    later_band = detected_fish(0, 45)
    upper_right = detected_fish(110, 0)
    upper_left = detected_fish(30, 13)
    svc._segmenter = FakeSegmenter([later_band, upper_right, upper_left])
    uploaded = svc.upload_batch_photo(batch_round["id"], jpeg)
    batch, round_view = uploaded["batch"], uploaded["round"]

    assert batch["fish_count"] == 3
    assert (batch["healthy_count"], batch["flagged_count"]) == counts
    assert [f["box"] for f in batch["fish"]] == [[30, 13, 54, 37], [110, 0, 134, 24], [0, 45, 24, 69]]
    assert [f["code"] for f in round_view["fish"]] == ["B1-01", "B1-02", "B1-03"]
    assert round_view["batches"][0]["id"] == batch["id"]
    stored = [f["photos"][0] for f in round_view["fish"]]
    assert [(p["side"], p["batch"]["index"], p["batch"]["status"]) for p in stored] == [
        ("A", 1, status), ("A", 2, status), ("A", 3, status),
    ]
    for kind in ("raw", "annotated"):
        files = {svc.photo_file(p["id"], kind) for p in stored}
        assert len(files) == 1
        assert cv2.imread(files.pop()) is not None


def test_batch_discloses_pre_cap_count(batch_service, photo, tmp_path):
    fish = [detected_fish(x, y) for y in range(0, 200, 40) for x in range(0, 300, 30)]
    segmenter = FakeSegmenter(fish, found=61)
    result = process_batch_photo(photo, batch_service.thresholds(), segmenter, FakeScreener(), tmp_path / "cap.jpg")
    assert result["fish_count"] == len(result["fish"]) == 50
    assert "Showing the 50 clearest fish of 61 found." in result["reasons"]


def test_edge_fish_with_a_tiny_box_is_counted_without_screening(batch_service, photo, tmp_path):
    class MustNotScreen(FakeScreener):
        def predict(self, *_args):
            pytest.fail("A fish smaller than 16 px should not reach screening")

    tiny = detected_fish(0, 0, width=15, height=24)
    result = process_batch_photo(photo, batch_service.thresholds(), FakeSegmenter([tiny]),
                                 MustNotScreen(), tmp_path / "tiny.jpg")
    assert result["fish_count"] == 1
    assert result["fish"][0]["status"] == "Not screened"
    assert result["fish"][0]["cls"] is None
    assert any("too small" in reason for reason in result["reasons"])


def test_unavailable_screener_preserves_counts_and_explains_missing_screening(batch_service, photo, tmp_path):
    result = process_batch_photo(photo, batch_service.thresholds(), FakeSegmenter([detected_fish(0, 0)]),
                                 UnavailableScreener(), tmp_path / "unavailable.jpg")
    assert (result["fish_count"], result["healthy_count"], result["flagged_count"]) == (1, 0, 0)
    assert result["fish"][0]["status"] == "Not screened"
    assert any("Screening model unavailable" in reason for reason in result["reasons"])


def test_missing_detection_above_threshold_is_unscreened(batch_service, photo, tmp_path):
    result = process_batch_photo(photo, batch_service.thresholds(), FakeSegmenter([detected_fish(0, 0)]),
                                 FakeScreener(conf=0.1), tmp_path / "unscreened.jpg")
    assert result["fish"][0]["status"] == "Not screened"
    assert any("detection threshold" in reason for reason in result["reasons"])


def test_batch_upload_rejects_single_mode(batch_service, batch_round, jpeg):
    round_view = batch_service.create_round(batch_round["pond_id"], {}, "operator")
    assert round_view["capture_mode"] == "single"
    with pytest.raises(Invalid, match="takes single-fish photos"):
        batch_service.upload_batch_photo(round_view["id"], jpeg)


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
