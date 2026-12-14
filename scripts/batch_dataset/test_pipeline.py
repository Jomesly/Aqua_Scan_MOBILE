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
POSTPROCESS_PATH = PIPELINE_PATH.with_name("postprocess.py")
NOTEBOOK_PATH = PIPELINE_PATH.parents[1] / "colab_video_to_roboflow.ipynb"
TRAIN_NOTEBOOK_PATH = NOTEBOOK_PATH.with_name("colab_train_yolo11.ipynb")
SOURCE_CLASSES = {0: "Healthy", 1: "Aeromonas", 2: "TiLV"}
CLASS_TEXT = "healthy tilapia\nbody lesion\n"
SOURCE_FILES = (PIPELINE_PATH, POSTPROCESS_PATH, NOTEBOOK_PATH, TRAIN_NOTEBOOK_PATH)
SOURCE_CLASS_PATTERN = re.compile(r"aeromonas|tilv", re.IGNORECASE)
SPLITS = ("train", "valid", "test")


@pytest.mark.parametrize("count", [0, 1, 2, 3, 5, 10, 50])
def test_split_videos_is_order_independent_and_disjoint(tmp_path, count):
    videos = [tmp_path / f"batch_{index}.avi" for index in range(count)]

    splits = pipeline.split_videos(videos, seed=42)

    assert set(splits) == set(SPLITS)
    assert splits == pipeline.split_videos(reversed(videos), seed=42)
    assert splits == pipeline.split_video_groups(videos, seed=42)
    groups = [set(splits[split]) for split in SPLITS]
    assert all(left.isdisjoint(right) for left, right in combinations(groups, 2))
    assert set().union(*groups) == set(videos)
    assert sum(map(len, splits.values())) == count
    if count >= 1:
        assert splits["train"]
    if count >= 3:
        assert splits["valid"] and splits["test"]


def test_split_video_groups_keeps_csv_groups_intact(tmp_path):
    videos = [tmp_path / name for name in ("a.avi", "b.mp4", "c.avi", "d.mov", "unlisted.avi")]
    csv_path = tmp_path / "groups.csv"
    csv_path.write_text("filename,group_id\na.avi,batch-a\nb,batch-a\nc,batch-b\nd.mov,batch-b\n", encoding="utf-8")

    splits = pipeline.split_video_groups(videos, csv_path, ratios=(1, 1, 1), seed=42)

    assert splits == pipeline.split_video_groups(reversed(videos), csv_path, ratios=(1, 1, 1), seed=42)
    assert set(splits) == set(SPLITS)
    assert sum(map(len, splits.values())) == len(videos)
    assert {frozenset(paths) for paths in splits.values()} == {
        frozenset(videos[:2]), frozenset(videos[2:4]), frozenset(videos[4:]),
    }


@pytest.mark.parametrize("count", range(4))
def test_split_video_groups_handles_tiny_group_counts(tmp_path, count):
    csv_path = tmp_path / "groups.csv"
    names = [[f"group{index}_clip{clip}.avi" for clip in range(2)] for index in range(count)]
    csv_path.write_text(
        "filename,group_id\n" + "".join(f"{name},{index}\n" for index, group in enumerate(names) for name in group),
        encoding="utf-8",
    )
    groups = [frozenset(tmp_path / name for name in group) for group in names]

    splits = pipeline.split_video_groups([path for group in groups for path in group], csv_path)

    assert tuple(split for split in SPLITS if splits[split]) == SPLITS[:count]
    assert sum(map(len, splits.values())) == 2 * count
    assert {frozenset(paths) for paths in splits.values() if paths} == set(groups)


def test_split_video_groups_counts_distinct_unlisted_paths_as_separate_groups(tmp_path):
    videos = [tmp_path / folder / "clip.avi" for folder in ("first", "second", "third")]

    splits = pipeline.split_video_groups(videos)

    assert {tuple(paths) for paths in splits.values()} == {(video,) for video in videos}


def test_split_video_groups_rejects_bad_csv_header(tmp_path):
    csv_path = tmp_path / "groups.csv"
    csv_path.write_text("filename,batch\na.avi,batch-a\n", encoding="utf-8")

    with pytest.raises(ValueError, match="filename,group_id"):
        pipeline.split_video_groups([tmp_path / "a.avi"], csv_path)


def test_select_frames_keeps_identical_sharp_frames_by_default():
    sharp = np.random.default_rng(22).integers(0, 256, (64, 64, 3), dtype=np.uint8)
    frames = [sharp, sharp.copy(), sharp.copy()]

    assert [verdict for _, _, verdict in pipeline.select_frames(enumerate(frames))] == ["kept"] * 3
    assert [verdict for _, _, verdict in pipeline.select_frames(enumerate(frames), dedup_threshold=-1)] == ["kept"] * 3
    assert [verdict for _, _, verdict in pipeline.select_frames(enumerate(frames), dedup_threshold=6)] == [
        "kept", "duplicate", "duplicate",
    ]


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

    default_stats = pipeline.extract_frames(video, tmp_path / "default_images")

    assert (default_stats.sampled, default_stats.dropped_blurry, default_stats.dropped_duplicate, default_stats.kept) == (
        10, 1, 0, 9,
    )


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
        if frame.mean() <= 100:
            return []
        return [(0, 10, 5, 50, 25), (1, 20, 10, 40, 20), (2, 50, 25, 100, 50)]

    totals = pipeline.prelabel_frames(tmp_path, detector=detector, names=SOURCE_CLASSES, mode="lesion_boxes")

    assert totals == {"images": 3, "boxes": 6, "empty": 1}
    assert (tmp_path / "classes.txt").read_text(encoding="utf-8") == CLASS_TEXT
    expected = (
        "0 0.300000 0.300000 0.400000 0.400000\n"
        "1 0.300000 0.300000 0.200000 0.200000\n"
        "1 0.750000 0.750000 0.500000 0.500000\n"
    )
    assert (tmp_path / "train/labels/detected.txt").read_text(encoding="utf-8") == expected
    assert (tmp_path / "valid/labels/empty.txt").read_bytes() == b""
    assert (tmp_path / "test/labels/detected.txt").read_text(encoding="utf-8") == expected
    for path in tmp_path.rglob("*.txt"):
        assert not SOURCE_CLASS_PATTERN.search(path.read_text(encoding="utf-8")), path.name


@pytest.mark.parametrize("wrong_names", [{0: "Lesion", 1: "Healthy", 2: "Other"}, {0: "Healthy", 1: "Other"}])
def test_prelabel_frames_rejects_wrong_class_mapping(tmp_path, wrong_names):
    write_image(tmp_path, "train", "fish.jpg")

    with pytest.raises(AssertionError):
        pipeline.prelabel_frames(tmp_path, detector=lambda frame: [], names=wrong_names)

    assert not (tmp_path / "train/labels").exists()


def test_prelabel_none_writes_only_classes_without_detection(tmp_path, monkeypatch):
    image = write_image(tmp_path, "train", "fish.jpg")

    def unexpected_detection(*args):
        pytest.fail("Mode 'none' attempted to load or run the detector")

    monkeypatch.setattr(pipeline, "load_yolo_detector", unexpected_detection)
    totals = pipeline.prelabel_frames(tmp_path, weights_path=tmp_path / "unused.pt", mode="none")
    assert pipeline.prelabel_frames(tmp_path, detector=unexpected_detection, mode="none") == totals

    classes = tmp_path / "classes.txt"
    assert totals == {"images": 0, "boxes": 0, "empty": 0}
    assert classes.read_text(encoding="utf-8") == CLASS_TEXT
    assert {path for path in tmp_path.rglob("*") if path.is_file()} == {image, classes}


def test_prelabel_frames_rejects_unknown_mode(tmp_path):
    with pytest.raises(ValueError, match="mode"):
        pipeline.prelabel_frames(tmp_path, mode="polygon")

    assert not list(tmp_path.iterdir())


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
    (root / "classes.txt").write_text("body lesion\nhealthy tilapia\n", encoding="utf-8")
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
    assert first.calls[0]["annotation_labelmap"] == {0: "body lesion", 1: "healthy tilapia"}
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


def notebook_code_cells(path):
    notebook = json.loads(path.read_text(encoding="utf-8"))
    assert notebook["nbformat"] == 4
    code = ["".join(cell["source"]) for cell in notebook["cells"] if cell["cell_type"] == "code"]
    assert len(code) == 5
    for index, source in enumerate(code, start=1):
        assert source.lstrip().startswith(f"# CELL {index}:")
    return code


def notebook_assignments(source):
    return {
        target.id: node.value
        for node in ast.parse(source).body
        if isinstance(node, ast.Assign)
        for target in node.targets
        if isinstance(target, ast.Name)
    }


def test_notebook_has_five_ordered_cells_and_safe_defaults():
    code = notebook_code_cells(NOTEBOOK_PATH)
    assert not any(re.search(r"\bGaussianBlur\s*\(", source) for source in code)
    for package in ("ultralytics", "roboflow", "opencv-python-headless", "pillow"):
        assert re.search(rf"(?<![\w-]){re.escape(package)}(?![\w-])", code[0])
    defaults = {
        name: value.value for name, value in notebook_assignments(code[1]).items() if isinstance(value, ast.Constant)
    }
    assert defaults.items() >= {
        "VIDEO_DIR": "/content/drive/MyDrive/DATASET_TILAPIA/Batch Videos",
        "ROBOFLOW_WORKSPACE": "aquascanbatch",
        "ROBOFLOW_PROJECT": "aqua-scan-batch",
        "FPS": 5.0,
        "SHARPNESS_MIN": 60.0,
        "DEDUP_THRESHOLD": 0,
        "CONF": 0.25,
        "PRELABEL_MODE": "lesion_boxes",
    }.items()
    assert defaults["DRY_RUN"] is True
    assert re.search(r"\buserdata\.get\(\s*(['\"])ROBOFLOW_API_KEY\1\s*\)", code[1])


@pytest.mark.parametrize("path", SOURCE_FILES, ids=lambda path: path.name)
def test_source_does_not_contain_legacy_class_names(path):
    assert not SOURCE_CLASS_PATTERN.search(path.read_text(encoding="utf-8")), path.name


@pytest.mark.parametrize("path", SOURCE_FILES, ids=lambda path: path.name)
def test_source_has_no_hardcoded_api_key(path):
    source = path.read_text(encoding="utf-8").replace(r'\"', '"')
    patterns = (
        r"(?i)\b\w*(?:api_?key|key)\w*(?:\s*:\s*[^=\n]+)?\s*=\s*['\"][a-z0-9_-]{12,}['\"]",
        r"\brf_[A-Za-z0-9_-]+\b",
    )
    for pattern in patterns:
        match = re.search(pattern, source)
        if match:
            line = source.count("\n", 0, match.start()) + 1
            pytest.fail(f"Potential hardcoded credential in {path.name} at line {line}", pytrace=False)


@pytest.mark.parametrize("path", (PIPELINE_PATH, POSTPROCESS_PATH), ids=lambda path: path.name)
def test_pipeline_keeps_optional_dependencies_out_of_module_scope(path):
    def module_imports(node):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            return
        if isinstance(node, ast.Import):
            yield from (alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            yield from (f"{node.module}.{alias.name}" for alias in node.names)
        for child in ast.iter_child_nodes(node):
            yield from module_imports(child)

    tree = ast.parse(path.read_text(encoding="utf-8"))
    optional = ("ultralytics", "roboflow", "google.colab")
    assert [
        name for name in module_imports(tree)
        if any(name == package or name.startswith(f"{package}.") for package in optional)
    ] == []


@pytest.mark.parametrize(
    ("pix_fmt", "transfer", "primaries", "expected"),
    [
        pytest.param("yuv420p10le", "arib-std-b67", "bt2020", True, id="hlg"),
        pytest.param("yuv420p", "arib-std-b67", "bt709", True, id="hlg-transfer-only"),
        pytest.param("yuv420p", "smpte2084", "bt709", True, id="pq"),
        pytest.param("yuv420p10le", "bt709", "bt709", True, id="10-bit-only"),
        pytest.param("yuv420p", "bt709", "bt2020", True, id="bt2020-only"),
        pytest.param("yuv420p", "bt709", "bt709", False, id="sdr"),
    ],
)
def test_is_hdr_video_uses_ffprobe_stream_metadata(pix_fmt, transfer, primaries, expected):
    from subprocess import CompletedProcess

    video = Path("iPhone & family.mov")
    stream = {"pix_fmt": pix_fmt, "color_transfer": transfer, "color_primaries": primaries}

    def runner(command, **kwargs):
        assert command[0] == "ffprobe"
        assert command[-1] == str(video)
        assert command[command.index("-select_streams") + 1] == "v:0"
        entry = command[command.index("-show_entries") + 1]
        section, fields = entry.split("=", 1)
        assert section == "stream"
        assert {"pix_fmt", "color_transfer", "color_primaries"} <= set(fields.split(","))
        return CompletedProcess(command, 0, json.dumps({"streams": [stream]}))

    assert pipeline.is_hdr_video(video, runner=runner) is expected


@pytest.mark.parametrize(
    ("returncode", "stdout"),
    [
        pytest.param(1, '{"streams":[{"pix_fmt":"yuv420p10le"}]}', id="nonzero-exit"),
        pytest.param(0, "{malformed", id="invalid-json"),
        pytest.param(0, '{"streams":[]}', id="no-streams"),
    ],
)
def test_is_hdr_video_returns_false_for_unusable_probe_output(returncode, stdout):
    from subprocess import CompletedProcess

    def runner(command, **kwargs):
        return CompletedProcess(command, returncode, stdout)

    assert pipeline.is_hdr_video("clip.mov", runner=runner) is False


@pytest.mark.parametrize("failure", ["missing", "timeout"])
def test_is_hdr_video_returns_false_when_ffprobe_cannot_run(failure):
    from subprocess import TimeoutExpired

    def runner(command, **kwargs):
        if failure == "timeout":
            raise TimeoutExpired(command, kwargs["timeout"])
        raise FileNotFoundError("ffprobe")

    assert pipeline.is_hdr_video("clip.mov", runner=runner) is False


@pytest.mark.parametrize("use_zscale", [True, False], ids=["zscale", "colorspace"])
def test_ffmpeg_command_uses_selected_tonemap_filter(use_zscale):
    video = Path("iPhone & family.mov")
    filter_chain = pipeline.build_tonemap_filter(5, use_zscale)

    assert "fps=5" in filter_chain.split(",")
    if use_zscale:
        assert "zscale" in filter_chain
        assert "tonemap=tonemap=hable" in filter_chain
        assert "bt709" in filter_chain
    else:
        assert "colorspace=all=bt709:iall=bt2020:fast=1" in filter_chain.split(",")
        assert "zscale" not in filter_chain

    command = pipeline.build_ffmpeg_command(video, 5, use_zscale)
    assert command[0] == "ffmpeg"
    assert command[command.index("-i") + 1] == str(video)
    assert command[command.index("-vf") + 1] == filter_chain
    assert command[command.index("-f") + 1] == "image2pipe"


@pytest.mark.parametrize(
    ("filters", "expected"),
    [
        (" ... scale  V->V  Scale video\n ... zscale  V->V  Apply scaling\n", True),
        (" ... xzscale  V->V  Lookalike\n ... scale  V->V  Mentions zscale\n", False),
    ],
    ids=["filter-installed", "lookalikes-only"],
)
def test_has_zscale_matches_the_ffmpeg_filter_name(filters, expected):
    from subprocess import CompletedProcess

    def runner(command, **kwargs):
        assert command[0] == "ffmpeg"
        assert "-filters" in command
        return CompletedProcess(command, 0, filters)

    assert pipeline.has_zscale(runner=runner) is expected


@pytest.mark.parametrize("prefer_zscale", [True, False], ids=["retry-colorspace", "colorspace-only"])
def test_sample_frames_hdr_selects_colorspace_and_maps_indices(monkeypatch, prefer_zscale):
    frames = [np.full((2, 2, 3), value, dtype=np.uint8) for value in range(4)]
    filters = []

    def run_frames(command):
        filter_chain = command[command.index("-vf") + 1]
        filters.append(filter_chain)
        if "zscale=" in filter_chain:
            raise RuntimeError("zscale failed before output")
        yield from frames

    monkeypatch.setattr(pipeline, "probe_video_stream", lambda path: {"avg_frame_rate": "30/1"})
    monkeypatch.setattr(pipeline, "_run_ffmpeg_frames", run_frames)

    sampled = list(pipeline._sample_frames_hdr(Path("clip.mov"), fps=8, prefer_zscale=prefer_zscale))

    assert [index for index, _ in sampled] == [0, 4, 8, 11]
    for (_, actual), expected in zip(sampled, frames):
        np.testing.assert_array_equal(actual, expected)
    assert ["zscale=" in chain for chain in filters] == ([True, False] if prefer_zscale else [False])
    assert "colorspace=all=bt709:iall=bt2020:fast=1" in filters[-1].split(",")


def test_sample_frames_hdr_propagates_zscale_failure_after_output(monkeypatch):
    frame = np.zeros((2, 2, 3), dtype=np.uint8)

    def run_frames(command):
        assert "zscale=" in command[command.index("-vf") + 1]
        yield frame
        raise RuntimeError("zscale failed after output")

    monkeypatch.setattr(pipeline, "probe_video_stream", lambda path: {"avg_frame_rate": "30/1"})
    monkeypatch.setattr(pipeline, "_run_ffmpeg_frames", run_frames)

    samples = pipeline._sample_frames_hdr(Path("clip.mov"), fps=5, prefer_zscale=True)
    index, actual = next(samples)
    assert index == 0
    np.testing.assert_array_equal(actual, frame)
    with pytest.raises(RuntimeError, match="zscale failed after output"):
        next(samples)


def test_sample_frames_hdr_propagates_colorspace_failure_after_retry(monkeypatch):
    def run_frames(command):
        filter_chain = command[command.index("-vf") + 1]
        if "zscale=" in filter_chain:
            raise RuntimeError("zscale failed")
        assert "colorspace=" in filter_chain
        raise RuntimeError("colorspace failed")

    monkeypatch.setattr(pipeline, "probe_video_stream", lambda path: {"avg_frame_rate": "30/1"})
    monkeypatch.setattr(pipeline, "_run_ffmpeg_frames", run_frames)

    with pytest.raises(RuntimeError, match="colorspace failed"):
        list(pipeline._sample_frames_hdr(Path("clip.mov"), fps=5, prefer_zscale=True))


def test_read_png_stream_splits_concatenated_encoded_images():
    from io import BytesIO

    images = [np.full((3, 5, 3), 90, dtype=np.uint8), np.full((5, 4, 3), 240, dtype=np.uint8)]
    encoded = []
    for image in images:
        ok, png = cv2.imencode(".png", image)
        assert ok
        encoded.append(png.tobytes())

    assert list(pipeline._read_png_stream(BytesIO(b"".join(encoded)))) == encoded


def test_extract_frames_applies_blur_and_dedup_to_hdr_samples(tmp_path, monkeypatch):
    video = tmp_path / "sunset.mov"
    out_dir = tmp_path / "images"
    sharp = np.random.default_rng(54).integers(0, 256, (64, 64, 3), dtype=np.uint8)
    low_detail = np.zeros_like(sharp)
    low_detail[:, ::2] = 6

    def sample_hdr(path, fps):
        assert (path, fps) == (video, 8)
        yield 0, sharp
        yield 4, low_detail
        yield 8, sharp.copy()
        yield 11, 255 - sharp

    def unexpected_sdr(*args):
        pytest.fail("Forced HDR with ffmpeg available took the OpenCV path")

    def unexpected_probe(*args):
        pytest.fail("Forced HDR attempted auto-detection")

    monkeypatch.setattr(pipeline.shutil, "which", lambda command: "/fake/ffmpeg" if command == "ffmpeg" else None)
    monkeypatch.setattr(pipeline, "is_hdr_video", unexpected_probe)
    monkeypatch.setattr(pipeline, "_sample_frames", unexpected_sdr)
    monkeypatch.setattr(pipeline, "_sample_frames_hdr", sample_hdr)

    stats = pipeline.extract_frames(video, out_dir, fps=8, sharpness_min=200, dedup_threshold=6, hdr=True)

    assert (stats.sampled, stats.dropped_blurry, stats.dropped_duplicate, stats.kept) == (4, 1, 1, 2)
    assert stats.files == ["sunset_f0.jpg", "sunset_f11.jpg"]
    assert sorted(path.name for path in out_dir.iterdir()) == stats.files


@pytest.mark.parametrize(
    ("hdr", "detected_hdr", "ffmpeg_available", "expected_index"),
    [
        pytest.param(False, True, True, 3, id="forced-sdr"),
        pytest.param(None, False, True, 3, id="auto-detected-sdr"),
        pytest.param(None, True, True, 7, id="auto-detected-hdr"),
        pytest.param(None, True, False, 3, id="hdr-without-ffmpeg"),
    ],
)
def test_extract_frames_routes_based_on_hdr_and_ffmpeg(
    tmp_path, monkeypatch, hdr, detected_hdr, ffmpeg_available, expected_index,
):
    video = tmp_path / "clip.mov"
    frame = np.zeros((4, 4, 3), dtype=np.uint8)
    probed = []
    samplers = []

    def is_hdr(path):
        probed.append(path)
        return detected_hdr

    def sample_sdr(path, fps):
        samplers.append(("sdr", path, fps))
        return iter([(3, frame)])

    def sample_hdr(path, fps):
        samplers.append(("hdr", path, fps))
        return iter([(7, frame)])

    def which(command):
        assert command == "ffmpeg"
        return "/fake/ffmpeg" if ffmpeg_available else None

    monkeypatch.setattr(pipeline, "is_hdr_video", is_hdr)
    monkeypatch.setattr(pipeline, "_sample_frames", sample_sdr)
    monkeypatch.setattr(pipeline, "_sample_frames_hdr", sample_hdr)
    monkeypatch.setattr(pipeline.shutil, "which", which)

    stats = pipeline.extract_frames(video, tmp_path / "images", sharpness_min=0, hdr=hdr)

    assert probed == ([video] if hdr is None else [])
    assert samplers == [("hdr" if expected_index == 7 else "sdr", video, 5)]
    assert stats.files == [f"clip_f{expected_index}.jpg"]


def test_notebook_cell_4_imports_pipeline_before_using_it():
    source = next(cell for cell in notebook_code_cells(NOTEBOOK_PATH) if cell.lstrip().startswith("# CELL 4:"))
    tree = ast.parse("\n".join("" if line.lstrip().startswith("!") else line for line in source.splitlines()))
    path_inserts = [
        (node.lineno, node.col_offset) for node in tree.body
        if isinstance(node, ast.Expr) and ast.unparse(node.value) == "sys.path.insert(0, PIPELINE_DIR)"
    ]
    pipeline_imports = [
        (node.lineno, node.col_offset) for node in tree.body
        if isinstance(node, ast.Import) and any(alias.name == "pipeline" and alias.asname == "P" for alias in node.names)
    ]
    pipeline_uses = [
        (node.lineno, node.col_offset) for node in ast.walk(tree)
        if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name) and node.value.id == "P"
    ]

    assert path_inserts and pipeline_imports and pipeline_uses
    assert min(path_inserts) < min(pipeline_imports) < min(pipeline_uses)
