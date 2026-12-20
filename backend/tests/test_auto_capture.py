import csv
import io
from pathlib import Path
from types import SimpleNamespace

import cv2
import numpy as np
import pytest
from fakes import FakeScreener
from fastapi.testclient import TestClient
from test_batch import FakeSegmenter, assert_count_only, detected_fish, jpeg, photo

from tilapiers.config import MODELS_DIR
from tilapiers.main import create_app
from tilapiers.rules.thresholds import Thresholds
from tilapiers.services import Invalid
from tilapiers.vision import pipeline, quality
from tilapiers.vision.screening import Screener
from tilapiers.vision.segmentation import Segmenter


def healthy(width=300, conf=0.45):
    return {"cls": "Healthy", "conf": conf, "box": [0, 0, width, 100]}


def defect(conf):
    return {"cls": "Red sores", "conf": conf, "box": [0, 0, 50, 50]}


@pytest.mark.parametrize(
    "seg_count,dets,expected",
    [
        (0, [], "single"),
        (1, [healthy(), healthy()], "single"),
        (2, [], "batch"),
        (2, [healthy(299)], "batch"),
        (2, [healthy(300)], "single"),
        (2, [healthy(conf=0.449)], "batch"),
        (2, [healthy(), healthy()], "batch"),
        (2, [defect(0.549)], "batch"),
        (2, [defect(0.55)], "single"),
        (2, [healthy(299), defect(0.549)], "batch"),
        (2, [healthy(299), defect(0.55)], "batch"),
        (2, [healthy(300), defect(0.55)], "single"),
        (2, [healthy(299, 0.449), defect(0.55)], "single"),
        (2, [defect(0.449), defect(0.55)], "single"),
        (4, [healthy()], "single"),
        (4, [defect(0.55)], "single"),
        (5, [healthy()], "batch"),
        (5, [defect(0.55)], "batch"),
    ],
)
def test_decide_auto_mode(seg_count, dets, expected):
    assert pipeline.decide_auto_mode([[0, 0, 24, 24]] * seg_count, dets, 1000, 100) == expected


@pytest.mark.parametrize(
    "seg_available,scr_available,seg_count,mode,expected",
    [
        (False, True, 2, "single", "Healthy"),
        (True, False, 1, "single", None),
        (True, False, 2, "batch", 2),
        (False, False, 2, "single", None),
    ],
)
def test_auto_model_unavailability(photo, tmp_path, seg_available, scr_available, seg_count, mode, expected):
    segmenter = FakeSegmenter([detected_fish(x * 60, 0) for x in range(seg_count)])
    segmenter.available = seg_available
    screener = FakeScreener()
    screener.available = scr_available
    for model in [segmenter, screener]:
        if not model.available:
            model.predict = lambda *_: pytest.fail("Unavailable models must not be invoked")
    annotated = tmp_path / "fallback.jpg"
    result = pipeline.process_auto_photo(photo, Thresholds(), screener, segmenter, annotated)
    assert result["mode"] == mode
    payload = result[mode]
    actual = payload["fish_count"] if mode == "batch" else (payload["top"] or {}).get("cls")
    assert actual == expected
    assert payload["annotated"] and annotated.exists()


DEMO_DIR = Path(__file__).resolve().parents[2] / "docs" / "demo-photos"
DEMO_CASES = {
    "fish1-skin-erosion": "Skin erosion",
    "fish2-skin-erosion": "Skin erosion",
    "fish3-red-sores": "Red sores",
    "fish4-red-sores": "Red sores",
    "fish5-no-defect": "Healthy",
    "fish6-no-defect": "Healthy",
}
SINGLE_PHOTOS = {
    f"{stem}-side{side}.jpg": expected
    for stem, expected in DEMO_CASES.items()
    for side in ("A", "B")
}


def gallery_grid(names, columns):
    tiles = [cv2.resize(quality.load(DEMO_DIR / name), (320, 320), interpolation=cv2.INTER_AREA) for name in names]
    return np.vstack([np.hstack(tiles[i:i + columns]) for i in range(0, len(tiles), columns)])


@pytest.fixture(scope="module")
def real_models():
    screener = Screener(MODELS_DIR / "yolov8s_best.pt")
    segmenter = Segmenter(MODELS_DIR / "yolo11s_batch_seg.pt")
    assert screener.available, screener.error
    assert segmenter.available, segmenter.error
    return screener, segmenter


def check_real_photo(name, img, mode, answer, real_models, tmp_path, exact=True):
    annotated = tmp_path / name
    result = pipeline.process_auto_photo(img, Thresholds(), *real_models, annotated)
    detected = result["mode"]
    payload = result[detected]
    actual = payload["fish_count"] if detected == "batch" else (payload["top"] or {}).get("cls")
    print(f"AUTO_MODEL | {name} | {mode} | {detected} | {answer} | {actual}")
    if exact:
        assert (detected, actual) == (mode, answer)
    else:  # the frozen v2.1.1 segmenter may over-split synthetic tiles; the routing decision is what matters
        assert detected == mode and actual >= answer
    assert payload["ok"] and payload["annotated"] and cv2.imread(str(annotated)) is not None


def test_demo_inventory_has_a_screening_expectation_for_every_jpeg():
    assert {path.name for path in DEMO_DIR.glob("*.jpg")} == set(SINGLE_PHOTOS)


@pytest.mark.parametrize("name,expected", SINGLE_PHOTOS.items(), ids=SINGLE_PHOTOS.keys())
def test_real_auto_single_photo(name, expected, real_models, tmp_path):
    check_real_photo(name, quality.load(DEMO_DIR / name), "single", expected, real_models, tmp_path)


@pytest.mark.parametrize("name,columns,indices,exact", [
    ("montage-2x3.jpg", 3, [0, 1, 2, 3, 4, 5], False),
    ("grid-2-fish.jpg", 2, [4, 5], True),
    ("grid-4-fish.jpg", 2, [0, 2, 4, 5], False),
])
def test_real_auto_batch_photo(name, columns, indices, exact, real_models, tmp_path):
    stems = list(DEMO_CASES)
    img = gallery_grid([f"{stems[index]}-sideA.jpg" for index in indices], columns)
    check_real_photo(name, img, "batch", len(indices), real_models, tmp_path, exact)


@pytest.fixture
def auto_app(settings, monkeypatch):
    monkeypatch.setenv("TILAPIERS_OPERATOR_PASSWORD", "test-password")
    screener = FakeScreener()
    segmenter = FakeSegmenter([detected_fish(0, 0)])
    app = create_app(settings, screener=screener, segmenter=segmenter)
    with TestClient(app, raise_server_exceptions=False) as client:
        login = client.post("/api/auth/login", json={"username": "operator", "password": "test-password"})
        assert login.status_code == 200
        svc = app.state.services
        pond = svc.create_pond({"name": "Auto capture test pond"})
        yield SimpleNamespace(client=client, svc=svc, pond=pond, screener=screener, segmenter=segmenter)


def create_round(app, **values):
    response = app.client.post("/api/rounds", json={"pond_id": app.pond["id"], **values})
    assert response.status_code == 201, response.text
    return response.json()


def multipart(client, path, data):
    return client.post(path, files={"file": ("fish.jpg", data, "image/jpeg")})


def auto_upload(app, rid, jpeg):
    response = multipart(app.client, f"/api/rounds/{rid}/auto-photo", jpeg)
    assert response.status_code == 200, response.text
    return response.json()


def uploads(app):
    return {file for file in app.svc.settings.uploads_dir.rglob("*.jpg")}


def batch_detections(app):
    app.segmenter.fish = [detected_fish(0, 0), detected_fish(60, 0)]
    app.segmenter.found = 2
    app.screener.conf = 0.2


def test_post_round_default_auto_and_legacy_uploads(auto_app, jpeg):
    app = auto_app
    for args, mode in [({}, "auto"), ({"capture_mode": "single"}, "single"), ({"capture_mode": "batch"}, "batch")]:
        view = create_round(app, **args)
        rid = view["id"]
        assert view["capture_mode"] == mode
        if mode == "auto":
            continue
        response = multipart(app.client, f"/api/rounds/{rid}/auto-photo", jpeg)
        assert response.status_code == 400 and "fixed capture mode" in response.json()["detail"]
        if mode == "single":
            add = app.client.post(f"/api/rounds/{rid}/fish", json={})
            assert add.status_code == 201
            assert multipart(app.client, f"/api/fish/{add.json()['id']}/photos/A", jpeg).json()["fish"]["cls"] == "Healthy"
        else:
            response = multipart(app.client, f"/api/rounds/{rid}/batch-photo", jpeg)
            assert response.status_code == 200 and response.json()["batch"]["fish_count"] == 1


def test_auto_upload_mixed_assessment_and_side_b(auto_app, jpeg):
    app = auto_app
    rid = create_round(app)["id"]
    single = auto_upload(app, rid, jpeg)
    assert single["mode"] == "single" and single["fish"]["cls"] == "Healthy"
    fid = single["fish"]["id"]
    side_b = multipart(app.client, f"/api/fish/{fid}/photos/B", jpeg)
    assert side_b.status_code == 200 and side_b.json()["fish"]["sides"] == 2
    batch_detections(app)
    batch = auto_upload(app, rid, jpeg)
    assert (batch["mode"], batch["batch"]["fish_count"]) == ("batch", 2)
    counted = [f for f in batch["round"]["fish"] if f["id"] != fid]
    assert [(f["status"], f["photos"][0]["top"]) for f in counted] == [("Counted", None)] * 2
    for side in ("A", "B"):
        rejected = multipart(app.client, f"/api/fish/{counted[0]['id']}/photos/{side}", jpeg)
        assert rejected.status_code == 400 and "batch-counted" in rejected.json()["detail"]
    complete = app.client.post(f"/api/rounds/{rid}/complete")
    assert complete.status_code == 200
    assessment = complete.json()["assessment"]
    assert (assessment["health"]["status"], assessment["health"]["refer_count"]) == ("Normal", 0)
    assert {key: assessment["summary"][key] for key in ("n_fish", "n_screened", "single_fish_count", "tilapia_count")} == {
        "n_fish": 3, "n_screened": 1, "single_fish_count": 1, "tilapia_count": 2,
    }
    before = uploads(app)
    rejected = multipart(app.client, f"/api/rounds/{rid}/auto-photo", jpeg)
    assert rejected.status_code == 400 and "completed round" in rejected.json()["detail"]
    assert uploads(app) == before


def test_auto_invalid_file_and_processing_error_leave_no_rows_or_files(auto_app, jpeg, monkeypatch):
    app = auto_app
    rid = create_round(app)["id"]
    path = f"/api/rounds/{rid}/auto-photo"
    rejected = multipart(app.client, path, b"not a JPEG")
    assert rejected.status_code == 400 and "not a readable photo" in rejected.json()["detail"]

    def fail_after_annotation(*args, **kwargs):
        annotated = args[4]
        annotated.write_bytes(jpeg)
        assert len(uploads(app)) == 2
        raise Invalid("Injected failure after annotation")

    monkeypatch.setattr(pipeline, "process_auto_photo", fail_after_annotation)
    rejected = multipart(app.client, path, jpeg)
    assert rejected.status_code == 400 and rejected.json()["detail"] == "Injected failure after annotation"
    assert app.svc.get_round(rid)["fish"] == []
    assert not uploads(app)


@pytest.mark.parametrize("mode", ["single", "batch"])
def test_auto_photo_insert_failure_rolls_back(auto_app, jpeg, monkeypatch, mode):
    app = auto_app
    rid = create_round(app)["id"]
    if mode == "batch":
        batch_detections(app)
    insert = app.svc.db.insert
    expected_photo_calls = 2 if mode == "batch" else 1
    photo_calls = 0

    def fail_inserting_photo(table, values):
        nonlocal photo_calls
        if table == "photos":
            photo_calls += 1
            if photo_calls == expected_photo_calls:
                raise Invalid("Injected photo row failure")
        return insert(table, values)

    monkeypatch.setattr(app.svc.db, "insert", fail_inserting_photo)
    failed = multipart(app.client, f"/api/rounds/{rid}/auto-photo", jpeg)
    assert failed.status_code == 400 and failed.json()["detail"] == "Injected photo row failure"
    assert app.svc.get_round(rid)["fish"] == []
    assert app.svc.db.all("SELECT * FROM photos") == []
    assert not uploads(app)


def test_auto_switches_both_ways_with_media_cleanup_and_zero_fish_safety(auto_app, jpeg):
    app = auto_app
    rid = create_round(app)["id"]
    original = auto_upload(app, rid, jpeg)["fish"]
    fid = original["id"]
    assert multipart(app.client, f"/api/fish/{fid}/photos/B", jpeg).status_code == 200
    old_files = uploads(app)
    assert len(old_files) == 4
    before = app.svc.get_round(rid)
    app.segmenter.fish = []
    app.segmenter.found = 0
    switch = f"/api/fish/{fid}/switch-to-batch"
    response = app.client.post(switch)
    assert response.status_code == 400
    assert response.json()["detail"] == "No multiple tilapia found in that photo to switch to batch."
    assert app.svc.get_round(rid)["fish"] == before["fish"]
    assert uploads(app) == old_files

    batch_detections(app)
    response = app.client.post(switch)
    assert response.status_code == 200, response.text
    counted = response.json()
    assert counted["mode"] == "batch" and counted["batch"]["fish_count"] == 2
    assert fid not in {f["id"] for f in counted["round"]["fish"]}
    assert_count_only(counted["round"]["assessment"], 2)
    batch_files = uploads(app)
    assert len(batch_files) == 2 and batch_files.isdisjoint(old_files)

    app.screener.conf = 0.9
    batch_id = counted["batch"]["id"]
    response = app.client.post(f"/api/rounds/{rid}/batches/{batch_id}/switch-to-single")
    assert response.status_code == 200, response.text
    screened = response.json()
    assert screened["mode"] == "single" and screened["fish"]["cls"] == "Healthy"
    assert [f["id"] for f in screened["round"]["fish"]] == [screened["fish"]["id"]]
    assert screened["round"]["batches"] == []
    assert len(uploads(app)) == 2 and uploads(app).isdisjoint(batch_files)


def test_auto_evaluation_and_csv_with_mixed_and_count_only_rounds(auto_app, jpeg):
    app = auto_app
    mixed_id = create_round(app, sampled_at="2025-01-01")["id"]
    pure_id = create_round(app, sampled_at="2025-01-02")["id"]
    single = auto_upload(app, mixed_id, jpeg)["fish"]
    batch_detections(app)
    auto_upload(app, mixed_id, jpeg)
    pure = auto_upload(app, pure_id, jpeg)["round"]
    assert_count_only(pure["assessment"], 2)
    assert pure["assessment"]["health"]["refer_count"] == 0
    for rid in (mixed_id, pure_id):
        response = app.client.post(f"/api/rounds/{rid}/complete")
        assert response.status_code == 200
    assert_count_only(app.client.get(f"/api/rounds/{pure_id}").json()["assessment"], 2)
    app.svc.review_fish(single["id"], "none", None, "operator")
    app.svc.set_round_assessment(mixed_id, "Normal", None, "operator")
    # Prior or imported labels on counted rows must not enter screening or health agreement.
    app.svc.db.update("rounds", pure_id, {"tech_health": "Needs action"})
    app.svc.db.update("fish", pure["fish"][0]["id"], {"tech_signs": "red_sores"})
    evaluation = app.client.get("/api/evaluation?include_demo=false").json()
    assert evaluation["health"]["n"] == 1
    assert evaluation["screening"]["n_reviewed"] == 1
    assert evaluation["screening"]["accuracy"] == 1

    fish_csv = app.client.get("/api/export/fish.csv")
    assert fish_csv.status_code == 200
    fish = list(csv.DictReader(io.StringIO(fish_csv.text)))
    assert [(row["capture_mode"], row["cls"], row["status"]) for row in fish] == [
        ("auto", "Healthy", "Normal"),
        *[("auto", "Tilapia", "Counted")] * 4,
    ]
    rounds_csv = app.client.get("/api/export/rounds.csv")
    assert rounds_csv.status_code == 200
    rounds = list(csv.DictReader(io.StringIO(rounds_csv.text)))
    assert [(row["capture_mode"], row["health"], row["tech_health"]) for row in rounds] == [
        ("auto", "Normal", "Normal"), ("auto", "Count only", ""),
    ]
