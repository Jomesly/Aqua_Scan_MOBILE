import ast
import json
import re
from itertools import combinations
from pathlib import Path
from secrets import token_urlsafe

import cv2
import numpy as np
import pytest

import pipeline


PIPELINE_PATH = Path(__file__).with_name("pipeline.py")
NOTEBOOK_PATH = PIPELINE_PATH.parents[1] / "colab_video_to_roboflow.ipynb"
CLASS_NAMES = {0: "Healthy", 1: "Aeromonas", 2: "TiLV"}
SPLITS = ("train", "valid", "test")


@pytest.mark.parametrize("count", [0, 1, 2, 3, 5, 10, 50])
def test_split_videos_is_order_independent_and_disjoint(tmp_path, count):
    videos = [tmp_path / f"batch_{index}.avi" for index in range(count)]

    splits = pipeline.split_videos(videos, seed=42)

    assert set(splits) == set(SPLITS)
    assert splits == pipeline.split_videos(reversed(videos), seed=42)
    groups = [set(splits[split]) for split in SPLITS]
    assert all(left.isdisjoint(right) for left, right in combinations(groups, 2))
    assert set().union(*groups) == set(videos)
    assert sum(map(len, splits.values())) == count
    if count >= 1:
        assert splits["train"]
    if count >= 3:
        assert splits["valid"] and splits["test"]


def test_select_frames_filters_blur_and_near_duplicates():
    rng = np.random.default_rng(21)
    sharp = rng.integers(0, 256, (96, 96, 3), dtype=np.uint8)
    blurry = cv2.GaussianBlur(sharp, (17, 17), 4)
    noise = rng.integers(-5, 6, sharp.shape, dtype=np.int16)
    near = np.clip(sharp.astype(np.int16) + noise, 0, 255).astype(np.uint8)
    different = rng.integers(0, 256, sharp.shape, dtype=np.uint8)
    frames = [sharp, blurry, sharp.copy(), near, different]
    originals = [frame.copy() for frame in frames]
    assert 0 < pipeline.hamming(pipeline.dhash(sharp), pipeline.dhash(near)) <= 6

    results = list(pipeline.select_frames(iter(enumerate(frames)), 60.0, 6))

    assert [(index, verdict) for index, _, verdict in results] == [
        (0, "kept"),
        (1, "blurry"),
        (2, "duplicate"),
        (3, "duplicate"),
        (4, "kept"),
    ]
    assert all(np.array_equal(frame, originals[index]) for index, frame, _ in results)


def test_extract_frames_samples_real_video_and_accounts_for_drops(tmp_path):
    video = tmp_path / "batch_one.avi"
    out = tmp_path / "images"
    rng = np.random.default_rng(42)
    sharp = rng.integers(0, 256, (72, 96, 3), dtype=np.uint8)
    different = rng.integers(0, 256, sharp.shape, dtype=np.uint8)
    flat = np.full_like(sharp, 127)
    writer = cv2.VideoWriter(str(video), cv2.VideoWriter_fourcc(*"MJPG"), 10.0, (96, 72))
    try:
        assert writer.isOpened(), "MJPG video writer could not be opened"
        for frame in [sharp, sharp, flat, *([different] * 7)]:
            writer.write(frame)
            writer.write(frame)
    finally:
        writer.release()

    stats = pipeline.extract_frames(video, out, fps=5.0, sharpness_min=60.0, dedup_threshold=6)

    assert stats.sampled == 10
    assert (stats.dropped_blurry, stats.dropped_duplicate, stats.kept) == (1, 7, 2)
    assert stats.sampled == stats.dropped_blurry + stats.dropped_duplicate + stats.kept
    assert stats.kept == len(stats.files)
    assert stats.files == ["batch_one_f0.jpg", "batch_one_f6.jpg"]
    assert {path.name for path in out.iterdir()} == set(stats.files)
    for name in stats.files:
        frame = cv2.imread(str(out / name))
        assert frame is not None and frame.shape == sharp.shape


@pytest.mark.parametrize(
    ("box", "expected"),
    [
        ((1, 10, 5, 50, 25), ["1 0.300000 0.300000 0.400000 0.400000"]),
        ((2, -20, 10, 120, 60), ["2 0.500000 0.600000 1.000000 0.800000"]),
        ((0, 15, 5, 15, 25), []),
        ((0, 110, 5, 120, 25), []),
        ((1, 50, 25, 10, 5), ["1 0.300000 0.300000 0.400000 0.400000"]),
    ],
    ids=["normalized", "clamped", "zero-width", "outside", "inverted"],
)
def test_boxes_to_yolo_lines(box, expected):
    assert pipeline.boxes_to_yolo_lines([box], 100, 50) == expected


def write_image(root, split, name, brightness=0):
    image = root / split / "images" / name
    image.parent.mkdir(parents=True, exist_ok=True)
    assert cv2.imwrite(str(image), np.full((50, 100, 3), brightness, dtype=np.uint8))
    return image


def test_prelabel_frames_writes_ordered_classes_and_labels(tmp_path):
    write_image(tmp_path, "train", "detected.jpg", brightness=200)
    write_image(tmp_path, "valid", "empty.jpg")
    write_image(tmp_path, "test", "detected.jpg", brightness=200)

    def detector(frame):
        return [(2, 10, 5, 50, 25)] if frame.mean() > 100 else []

    totals = pipeline.prelabel_frames(tmp_path, detector=detector, names=CLASS_NAMES)

    assert totals == {"images": 3, "boxes": 2, "empty": 1}
    assert (tmp_path / "classes.txt").read_text(encoding="utf-8") == "Healthy\nAeromonas\nTiLV\n"
    expected = "2 0.300000 0.300000 0.400000 0.400000\n"
    assert (tmp_path / "train/labels/detected.txt").read_text(encoding="utf-8") == expected
    assert (tmp_path / "valid/labels/empty.txt").read_bytes() == b""
    assert (tmp_path / "test/labels/detected.txt").read_text(encoding="utf-8") == expected


def test_prelabel_frames_rejects_wrong_class_mapping(tmp_path):
    wrong_names = {0: "Healthy", 1: "TiLV", 2: "Aeromonas"}

    with pytest.raises(AssertionError):
        pipeline.prelabel_frames(tmp_path, detector=lambda frame: [], names=wrong_names)

    assert not (tmp_path / "classes.txt").exists()


class RecordingProject:
    def __init__(self, fail_on=None, error_message="simulated upload failure"):
        self.calls = []
        self.fail_on = fail_on
        self.error_message = error_message

    def upload(self, **kwargs):
        self.calls.append(kwargs)
        if len(self.calls) == self.fail_on:
            raise RuntimeError(self.error_message)


def test_upload_retries_only_failed_image_and_preserves_splits(tmp_path):
    root = tmp_path / "dataset"
    train = write_image(root, "train", "one.jpg")
    valid = write_image(root, "valid", "two.jpg")
    test = write_image(root, "test", "three.jpg")
    train_label = root / "train/labels/one.txt"
    empty_label = root / "valid/labels/two.txt"
    train_label.parent.mkdir()
    empty_label.parent.mkdir()
    train_label.write_text("0 0.5 0.5 0.2 0.2\n", encoding="utf-8")
    empty_label.touch()
    manifest = tmp_path / "manifest.jsonl"

    first = RecordingProject(fail_on=2)
    result = pipeline.upload_to_roboflow(root, manifest, "workspace", "project", dry_run=False, project=first)

    assert result == {"planned": 3, "uploaded": 2, "failed": 1, "already_done": 0}
    assert [(Path(call["image_path"]), call["split"]) for call in first.calls] == [
        (train, "train"), (valid, "valid"), (test, "test"),
    ]
    assert Path(first.calls[0]["annotation_path"]) == train_label
    assert first.calls[0]["annotation_labelmap"] == CLASS_NAMES
    assert all("annotation_path" not in call for call in first.calls[1:])
    records = [json.loads(line) for line in manifest.read_text(encoding="utf-8").splitlines()]
    assert [(record["file"], record["split"]) for record in records] == [
        ("one.jpg", "train"), ("three.jpg", "test"),
    ]

    retry = RecordingProject()
    result = pipeline.upload_to_roboflow(root, manifest, "workspace", "project", dry_run=False, project=retry)

    assert result == {"planned": 1, "uploaded": 1, "failed": 0, "already_done": 2}
    assert retry.calls == [first.calls[1]]
    assert pipeline.load_manifest(manifest) == {"one.jpg", "two.jpg", "three.jpg"}


def test_dry_run_plans_without_uploading_or_creating_manifest(tmp_path):
    root = tmp_path / "dataset"
    write_image(root, "train", "one.jpg")
    manifest = tmp_path / "manifest.jsonl"
    project = RecordingProject()

    result = pipeline.upload_to_roboflow(root, manifest, "workspace", "project", dry_run=True, project=project)

    assert result == {"planned": 1, "uploaded": 0, "failed": 0, "already_done": 0}
    assert project.calls == []
    assert not manifest.exists()


def test_resume_persists_success_after_truncated_manifest_line(tmp_path):
    root = tmp_path / "dataset"
    write_image(root, "train", "done.jpg")
    remaining = write_image(root, "train", "remaining.jpg")
    manifest = tmp_path / "manifest.jsonl"
    manifest.write_text('{"file": "done.jpg", "split": "train"}\n{"file": "interrupted', encoding="utf-8")
    assert pipeline.load_manifest(manifest) == {"done.jpg"}

    project = RecordingProject()
    pipeline.upload_to_roboflow(root, manifest, "workspace", "project", dry_run=False, project=project)

    assert [Path(call["image_path"]) for call in project.calls] == [remaining]
    assert pipeline.load_manifest(manifest) == {"done.jpg", "remaining.jpg"}


def test_upload_failure_redacts_key_from_output(tmp_path, capsys):
    root = tmp_path / "dataset"
    write_image(root, "train", "one.jpg")
    manifest = tmp_path / "manifest.jsonl"
    key = token_urlsafe(24)
    project = RecordingProject(fail_on=1, error_message=f"server rejected credential {key}")

    result = pipeline.upload_to_roboflow(root, manifest, "workspace", "project", key, dry_run=False, project=project)

    captured = capsys.readouterr()
    if key in captured.out or key in captured.err:
        pytest.fail("Upload output exposed the credential", pytrace=False)
    assert "FAILED one.jpg" in captured.out
    assert result["failed"] == 1
    assert not manifest.exists()


def test_get_api_key_prefers_environment_then_secret_provider():
    env_value, secret_value = token_urlsafe(24), token_urlsafe(24)
    secret_requests = []

    def get_secret(name):
        secret_requests.append(name)
        return secret_value

    if pipeline.get_api_key({"ROBOFLOW_API_KEY": env_value}, get_secret) != env_value:
        pytest.fail("Environment credential was not returned", pytrace=False)
    assert secret_requests == []
    if pipeline.get_api_key({}, get_secret) != secret_value:
        pytest.fail("Secret provider credential was not returned", pytrace=False)
    assert secret_requests == ["ROBOFLOW_API_KEY"]
    with pytest.raises(RuntimeError, match="ROBOFLOW_API_KEY"):
        pipeline.get_api_key({})


def test_notebook_has_five_ordered_cells_and_safe_defaults():
    notebook = json.loads(NOTEBOOK_PATH.read_text(encoding="utf-8"))
    assert notebook["nbformat"] == 4
    code = ["".join(cell["source"]) for cell in notebook["cells"] if cell["cell_type"] == "code"]
    assert len(code) == 5
    for index, source in enumerate(code, start=1):
        assert source.lstrip().startswith(f"# CELL {index}:")
    for cell in notebook["cells"]:
        source = "".join(cell["source"])
        assert not re.search(r"\bGaussianBlur\s*\(", source)
        if cell["cell_type"] != "markdown":
            assert "gaussian blur" not in source.lower()

    for package in ("ultralytics", "roboflow", "opencv-python-headless", "pillow"):
        assert re.search(rf"(?<![\w-]){re.escape(package)}(?![\w-])", code[0])
    config = ast.parse(code[1])
    defaults = {
        node.targets[0].id: node.value.value
        for node in config.body
        if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name)
        and isinstance(node.value, ast.Constant)
    }
    assert defaults.items() >= {
        "VIDEO_DIR": "/content/drive/MyDrive/Batch Videos",
        "FPS": 5.0,
        "SHARPNESS_MIN": 60.0,
        "DEDUP_THRESHOLD": 6,
        "CONF": 0.25,
    }.items()
    assert defaults["DRY_RUN"] is True
    assert re.search(r"\buserdata\.get\(\s*(['\"])ROBOFLOW_API_KEY\1\s*\)", code[1])
    markdown = "\n".join("".join(cell["source"]) for cell in notebook["cells"] if cell["cell_type"] == "markdown")
    assert "Gaussian Blur" in markdown
    assert re.search(r"Roboflow\b[^\n]*\n?[^\n]*Train-only Augmentations", markdown)


@pytest.mark.parametrize("path", [PIPELINE_PATH, NOTEBOOK_PATH], ids=["pipeline", "notebook"])
def test_source_has_no_hardcoded_api_key(path):
    source = path.read_text(encoding="utf-8").replace(r'\"', '"')
    patterns = (
        r"(?i)\b\w*(?:api_?key|key)\w*(?:\s*:\s*[^=\n]+)?\s*=\s*['\"][a-z0-9]{20,}['\"]",
        r"\brf_[A-Za-z0-9_-]+\b",
    )
    for pattern in patterns:
        match = re.search(pattern, source)
        if match:
            line = source.count("\n", 0, match.start()) + 1
            pytest.fail(f"Potential hardcoded credential in {path.name} at line {line}", pytrace=False)


def test_pipeline_keeps_optional_dependencies_out_of_module_scope():
    def module_imports(node):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            return
        if isinstance(node, ast.Import):
            yield from (alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            yield from (f"{node.module}.{alias.name}" for alias in node.names)
        for child in ast.iter_child_nodes(node):
            yield from module_imports(child)

    tree = ast.parse(PIPELINE_PATH.read_text(encoding="utf-8"))
    optional = ("ultralytics", "roboflow", "google.colab")
    assert [
        name for name in module_imports(tree)
        if any(name == package or name.startswith(f"{package}.") for package in optional)
    ] == []
