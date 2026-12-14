"""Video -> sharp, deduplicated frames -> YOLO pre-labels -> Roboflow upload.

Pure, unit-testable helpers for the Colab notebook ``scripts/colab_video_to_roboflow.ipynb``.
Heavy / Colab-only dependencies (``ultralytics``, ``roboflow``, ``google.colab``) are imported
lazily inside the functions that need them, never at module import time.

Design notes
------------
* Splits are made per *video file*, so frames from one video never land in two splits
  (no train/valid/test leakage between near-identical consecutive frames).
* No Gaussian blur is applied anywhere here. Blur augmentation belongs in Roboflow ->
  Generate Version -> Train-only Augmentations.
* The Roboflow API key is read from the environment / Colab Secrets and is never logged.
"""

from __future__ import annotations

import json
import os
import random
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterable, Iterator, Mapping, Sequence

import cv2
import numpy as np

SPLITS = ("train", "valid", "test")
VIDEO_EXTENSIONS = (".mp4", ".mov", ".avi", ".mkv", ".m4v", ".webm")
EXPECTED_CLASSES = {0: "Healthy", 1: "Aeromonas", 2: "TiLV"}
IMGSZ = 640
_SHARPNESS_MAX_SIDE = 640  # measure sharpness at a resolution-independent scale


# --------------------------------------------------------------------------- splitting
def find_videos(video_dir: str | os.PathLike) -> list[Path]:
    """Return all video files directly inside ``video_dir`` (sorted, case-insensitive ext)."""
    root = Path(video_dir)
    return sorted(
        (p for p in root.iterdir() if p.is_file() and p.suffix.lower() in VIDEO_EXTENSIONS),
        key=lambda p: p.name,
    )


def _split_counts(n: int, ratios: Sequence[float]) -> tuple[int, int, int]:
    """Number of videos per (train, valid, test). Graceful for tiny ``n``.

    n=0 -> 0/0/0, n=1 -> 1/0/0, n=2 -> 1/1/0, n>=3 -> every split gets at least one video.
    """
    if len(ratios) != 3 or any(r < 0 for r in ratios) or sum(ratios) <= 0:
        raise ValueError("ratios must be three non-negative numbers with a positive sum")
    if n <= 0:
        return 0, 0, 0
    total = float(sum(ratios))
    want_valid = round(n * ratios[1] / total)
    want_test = round(n * ratios[2] / total)
    if n >= 3:
        want_valid = max(1, want_valid) if ratios[1] > 0 else want_valid
        want_test = max(1, want_test) if ratios[2] > 0 else want_test
    elif n == 2:
        want_valid, want_test = (1 if ratios[1] > 0 else 0), 0
    else:
        want_valid = want_test = 0
    # Always keep at least one training video; shrink test then valid if needed.
    while n - want_valid - want_test < 1 and (want_valid or want_test):
        if want_test:
            want_test -= 1
        else:
            want_valid -= 1
    return n - want_valid - want_test, want_valid, want_test


def split_videos(
    video_paths: Iterable[str | os.PathLike],
    ratios: Sequence[float] = (0.7, 0.2, 0.1),
    seed: int = 42,
) -> dict[str, list[Path]]:
    """Deterministically assign whole videos to ``train`` / ``valid`` / ``test``.

    The result depends only on the *set* of paths and ``seed`` (input order is ignored),
    and no video ever appears in more than one split.
    """
    paths = sorted({Path(p) for p in video_paths}, key=lambda p: str(p))
    order = list(paths)
    random.Random(seed).shuffle(order)
    n_train, n_valid, n_test = _split_counts(len(order), ratios)
    return {
        "train": sorted(order[:n_train], key=lambda p: str(p)),
        "valid": sorted(order[n_train : n_train + n_valid], key=lambda p: str(p)),
        "test": sorted(order[n_train + n_valid : n_train + n_valid + n_test], key=lambda p: str(p)),
    }


# ------------------------------------------------------------------- frame quality tools
def _to_gray(img: np.ndarray) -> np.ndarray:
    if img.ndim == 2:
        return img
    return cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)


def laplacian_variance(img: np.ndarray) -> float:
    """Variance of the Laplacian (higher = sharper). Measured at <=640 px longest side."""
    gray = _to_gray(img)
    h, w = gray.shape[:2]
    longest = max(h, w)
    if longest > _SHARPNESS_MAX_SIDE:
        scale = _SHARPNESS_MAX_SIDE / longest
        gray = cv2.resize(gray, (max(1, round(w * scale)), max(1, round(h * scale))), interpolation=cv2.INTER_AREA)
    return float(cv2.Laplacian(gray, cv2.CV_64F).var())


def dhash(img: np.ndarray, hash_size: int = 8) -> int:
    """64-bit difference hash: compares horizontally adjacent pixels of a 9x8 thumbnail."""
    gray = _to_gray(img)
    small = cv2.resize(gray, (hash_size + 1, hash_size), interpolation=cv2.INTER_AREA)
    bits = small[:, 1:] > small[:, :-1]
    value = 0
    for bit in bits.flatten():
        value = (value << 1) | int(bit)
    return value


def hamming(a: int, b: int) -> int:
    return bin(a ^ b).count("1")


@dataclass
class ExtractionStats:
    video: str
    split: str = ""
    sampled: int = 0
    dropped_blurry: int = 0
    dropped_duplicate: int = 0
    kept: int = 0
    files: list[str] = field(default_factory=list)


def select_frames(
    frames: Iterable[tuple[int, np.ndarray]],
    sharpness_min: float = 60.0,
    dedup_threshold: int = 6,
) -> Iterator[tuple[int, np.ndarray, str]]:
    """Classify sampled frames as ``kept`` / ``blurry`` / ``duplicate``.

    Yields ``(frame_idx, frame, verdict)``. Duplicates are measured against the *last kept*
    frame, so a slow drift still eventually produces a new frame, while a static scene is
    collapsed to one image.
    """
    last_hash: int | None = None
    for idx, frame in frames:
        if laplacian_variance(frame) < sharpness_min:
            yield idx, frame, "blurry"
            continue
        h = dhash(frame)
        if last_hash is not None and hamming(h, last_hash) <= dedup_threshold:
            yield idx, frame, "duplicate"
            continue
        last_hash = h
        yield idx, frame, "kept"


def _sample_frames(video_path: Path, fps: float) -> Iterator[tuple[int, np.ndarray]]:
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"Cannot open video: {video_path.name}")
    try:
        native = cap.get(cv2.CAP_PROP_FPS) or 0.0
        if native <= 0 or native != native:
            native = 30.0
        step = max(1.0, native / fps)
        k = 0
        idx = 0
        next_idx = 0
        while True:
            if not cap.grab():
                break
            if idx >= next_idx:
                ok, frame = cap.retrieve()
                if ok and frame is not None:
                    yield idx, frame
                k += 1
                next_idx = round(k * step)
            idx += 1
    finally:
        cap.release()


def extract_frames(
    video_path: str | os.PathLike,
    out_dir: str | os.PathLike,
    fps: float = 5.0,
    sharpness_min: float = 60.0,
    dedup_threshold: int = 6,
    jpeg_quality: int = 95,
) -> ExtractionStats:
    """Sample up to ``fps`` frames/second from a video, keep only sharp, non-duplicate ones.

    Kept frames are written as ``<video_stem>_f<frame_idx>.jpg`` into ``out_dir``.
    """
    if fps <= 0:
        raise ValueError("fps must be > 0")
    video_path = Path(video_path)
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    stats = ExtractionStats(video=video_path.name)

    def counted() -> Iterator[tuple[int, np.ndarray]]:
        for item in _sample_frames(video_path, fps):
            stats.sampled += 1
            yield item

    for idx, frame, verdict in select_frames(counted(), sharpness_min, dedup_threshold):
        if verdict == "blurry":
            stats.dropped_blurry += 1
        elif verdict == "duplicate":
            stats.dropped_duplicate += 1
        else:
            name = f"{video_path.stem}_f{idx}.jpg"
            if not cv2.imwrite(str(out / name), frame, [cv2.IMWRITE_JPEG_QUALITY, jpeg_quality]):
                raise RuntimeError(f"Failed to write {name}")
            stats.kept += 1
            stats.files.append(name)
    return stats


def extract_dataset(
    video_paths: Iterable[str | os.PathLike],
    dataset_dir: str | os.PathLike,
    ratios: Sequence[float] = (0.7, 0.2, 0.1),
    seed: int = 42,
    fps: float = 5.0,
    sharpness_min: float = 60.0,
    dedup_threshold: int = 6,
    on_video: Callable[[ExtractionStats], None] | None = None,
) -> list[ExtractionStats]:
    """Split videos, then extract each into ``<dataset_dir>/<split>/images``."""
    video_paths = list(video_paths)
    stems = [Path(v).stem for v in video_paths]
    dupes = sorted({s for s in stems if stems.count(s) > 1})
    if dupes:
        raise ValueError(f"Videos share a filename stem (frames would overwrite each other): {dupes}")
    splits = split_videos(video_paths, ratios, seed)
    rows: list[ExtractionStats] = []
    for split in SPLITS:
        for video in splits[split]:
            stats = extract_frames(video, Path(dataset_dir) / split / "images", fps, sharpness_min, dedup_threshold)
            stats.split = split
            rows.append(stats)
            if on_video:
                on_video(stats)
    return rows


def format_summary_table(rows: Sequence[ExtractionStats]) -> str:
    """Plain-text per-video summary: split, sampled, dropped blurry, dropped duplicate, kept."""
    headers = ("video", "split", "sampled", "blurry", "duplicate", "kept")
    body = [(r.video, r.split, r.sampled, r.dropped_blurry, r.dropped_duplicate, r.kept) for r in rows]
    total = ("TOTAL", "", sum(r[2] for r in body), sum(r[3] for r in body), sum(r[4] for r in body), sum(r[5] for r in body))
    table = [headers, *body, total]
    widths = [max(len(str(row[i])) for row in table) for i in range(len(headers))]

    def line(row: Sequence[object]) -> str:
        return "  ".join(str(c).ljust(widths[i]) if i < 2 else str(c).rjust(widths[i]) for i, c in enumerate(row))

    sep = "-" * len(line(headers))
    return "\n".join([line(headers), sep, *(line(r) for r in body), sep, line(total)])


# ------------------------------------------------------------------------ pre-labeling
def boxes_to_yolo_lines(
    detections: Iterable[tuple[int, float, float, float, float]],
    width: int,
    height: int,
) -> list[str]:
    """Convert ``(class_id, x1, y1, x2, y2)`` pixel boxes to normalized YOLO label lines.

    Coordinates are clamped to the image; boxes that collapse to zero area are skipped.
    """
    if width <= 0 or height <= 0:
        raise ValueError("width and height must be positive")
    lines: list[str] = []
    for cls, x1, y1, x2, y2 in detections:
        x1, x2 = sorted((min(max(float(x1), 0.0), width), min(max(float(x2), 0.0), width)))
        y1, y2 = sorted((min(max(float(y1), 0.0), height), min(max(float(y2), 0.0), height)))
        bw, bh = x2 - x1, y2 - y1
        if bw <= 0 or bh <= 0:
            continue
        xc, yc = (x1 + x2) / 2 / width, (y1 + y2) / 2 / height
        lines.append(f"{int(cls)} {xc:.6f} {yc:.6f} {bw / width:.6f} {bh / height:.6f}")
    return lines


def assert_expected_classes(names: Mapping[int, str]) -> None:
    got = {int(k): v for k, v in dict(names).items()}
    if got != EXPECTED_CLASSES:
        raise AssertionError(f"Model classes {got} != expected {EXPECTED_CLASSES}")


def write_classes_file(dataset_dir: str | os.PathLike, names: Mapping[int, str]) -> Path:
    path = Path(dataset_dir) / "classes.txt"
    path.parent.mkdir(parents=True, exist_ok=True)
    ordered = sorted((int(k), v) for k, v in dict(names).items())
    path.write_text("\n".join(v for _, v in ordered) + "\n", encoding="utf-8")
    return path


Detector = Callable[[np.ndarray], list[tuple[int, float, float, float, float]]]


def load_yolo_detector(weights_path: str | os.PathLike, conf: float = 0.25, imgsz: int = IMGSZ) -> tuple[Detector, dict[int, str]]:
    """Load ultralytics weights lazily. Returns ``(detect_fn, class_names)``.

    Images are *stretched* to ``imgsz`` x ``imgsz`` (no letterbox), matching how the model
    was trained / is served in the app. Boxes are mapped back to original pixels.
    """
    from ultralytics import YOLO  # lazy: only available in Colab / full env

    model = YOLO(str(weights_path))
    names = {int(k): v for k, v in dict(model.names).items()}

    def detect(img_bgr: np.ndarray) -> list[tuple[int, float, float, float, float]]:
        h, w = img_bgr.shape[:2]
        square = cv2.resize(img_bgr, (imgsz, imgsz))
        res = model.predict(square, conf=conf, imgsz=imgsz, verbose=False)[0]
        sx, sy = w / imgsz, h / imgsz
        out = []
        for box in res.boxes:
            x1, y1, x2, y2 = (float(v) for v in box.xyxy[0].tolist())
            out.append((int(box.cls), x1 * sx, y1 * sy, x2 * sx, y2 * sy))
        return out

    return detect, names


def prelabel_frames(
    dataset_dir: str | os.PathLike,
    weights_path: str | os.PathLike | None = None,
    conf: float = 0.25,
    imgsz: int = IMGSZ,
    detector: Detector | None = None,
    names: Mapping[int, str] | None = None,
) -> dict[str, int]:
    """Write YOLO ``.txt`` labels next to every extracted image, plus ``classes.txt``.

    Layout: ``<dataset_dir>/<split>/images/*.jpg`` -> ``<dataset_dir>/<split>/labels/*.txt``.
    Pass ``detector``/``names`` to inject a model (used by tests); otherwise ``weights_path``
    is loaded with ultralytics. Returns ``{"images": n, "boxes": n, "empty": n}``.
    """
    if detector is None:
        if weights_path is None:
            raise ValueError("weights_path or detector is required")
        detector, names = load_yolo_detector(weights_path, conf, imgsz)
    if names is None:
        raise ValueError("names are required with a custom detector")
    assert_expected_classes(names)
    root = Path(dataset_dir)
    write_classes_file(root, names)

    totals = {"images": 0, "boxes": 0, "empty": 0}
    for split in SPLITS:
        images_dir = root / split / "images"
        if not images_dir.is_dir():
            continue
        labels_dir = root / split / "labels"
        labels_dir.mkdir(parents=True, exist_ok=True)
        for img_path in sorted(images_dir.glob("*.jpg")):
            img = cv2.imread(str(img_path))
            if img is None:
                continue
            h, w = img.shape[:2]
            lines = boxes_to_yolo_lines(detector(img), w, h)
            (labels_dir / f"{img_path.stem}.txt").write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
            totals["images"] += 1
            totals["boxes"] += len(lines)
            totals["empty"] += 0 if lines else 1
    return totals


def read_yolo_labels(label_path: str | os.PathLike) -> list[tuple[int, float, float, float, float]]:
    path = Path(label_path)
    if not path.exists():
        return []
    out = []
    for line in path.read_text(encoding="utf-8").splitlines():
        parts = line.split()
        if len(parts) == 5:
            out.append((int(parts[0]), *(float(p) for p in parts[1:])))
    return out


def draw_yolo_boxes(img_bgr: np.ndarray, labels: Iterable[tuple[int, float, float, float, float]], names: Mapping[int, str]) -> np.ndarray:
    """Return a copy of ``img_bgr`` with normalized YOLO boxes drawn on it."""
    out = img_bgr.copy()
    h, w = out.shape[:2]
    palette = {0: (80, 175, 76), 1: (0, 140, 255), 2: (60, 60, 230)}
    for cls, xc, yc, bw, bh in labels:
        x1, y1 = int((xc - bw / 2) * w), int((yc - bh / 2) * h)
        x2, y2 = int((xc + bw / 2) * w), int((yc + bh / 2) * h)
        color = palette.get(cls, (255, 0, 255))
        cv2.rectangle(out, (x1, y1), (x2, y2), color, max(2, w // 300))
        cv2.putText(out, str(names.get(cls, cls)), (x1, max(14, y1 - 4)), cv2.FONT_HERSHEY_SIMPLEX, max(0.5, w / 1200), color, 2)
    return out


def sample_images(dataset_dir: str | os.PathLike, n: int = 9, seed: int = 0) -> list[Path]:
    """Pick up to ``n`` random extracted images (any split) for the preview grid."""
    imgs = sorted(Path(dataset_dir).glob("*/images/*.jpg"))
    return random.Random(seed).sample(imgs, min(n, len(imgs)))


# ------------------------------------------------------------------------ Roboflow upload
def get_api_key(env: Mapping[str, str] | None = None, secrets_getter: Callable[[str], str] | None = None) -> str:
    """Read ``ROBOFLOW_API_KEY`` from the environment, then Colab Secrets. Never hardcoded."""
    env = os.environ if env is None else env
    key = env.get("ROBOFLOW_API_KEY")
    if not key and secrets_getter is not None:
        try:
            key = secrets_getter("ROBOFLOW_API_KEY")
        except Exception:  # secret missing / access not granted
            key = None
    if not key:
        raise RuntimeError(
            "ROBOFLOW_API_KEY not found. In Colab: left sidebar -> key icon (Secrets) -> add "
            "ROBOFLOW_API_KEY and enable Notebook access."
        )
    return key


def load_manifest(manifest_path: str | os.PathLike, project: str | None = None) -> set[str]:
    """Filenames already uploaded. Tolerates a truncated last line from an interrupted run.

    With ``project`` ("workspace/project"), only entries uploaded to that project count, so
    reusing a manifest after switching projects does not skip uploads.
    """
    path = Path(manifest_path)
    done: set[str] = set()
    if not path.exists():
        return done
    for line in path.read_text(encoding="utf-8").splitlines():
        try:
            rec = json.loads(line)
            if project is None or rec.get("project") in (None, project):  # no project key = legacy/hand-made entry
                done.add(rec["file"])
        except (json.JSONDecodeError, KeyError, TypeError, AttributeError):
            continue
    return done


def _append_manifest(manifest_path: Path, filename: str, split: str, project: str | None = None) -> None:
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    needs_newline = False
    if manifest_path.exists() and manifest_path.stat().st_size > 0:
        with manifest_path.open("rb") as rb:
            rb.seek(-1, os.SEEK_END)
            needs_newline = rb.read(1) != b"\n"  # interrupted run left a partial line
    with manifest_path.open("a", encoding="utf-8") as fh:
        if needs_newline:
            fh.write("\n")
        rec = {"file": filename, "split": split, "project": project, "ts": int(time.time())}
        fh.write(json.dumps(rec) + "\n")
        fh.flush()
        os.fsync(fh.fileno())


def plan_uploads(
    dataset_dir: str | os.PathLike, manifest_path: str | os.PathLike, project: str | None = None
) -> list[tuple[str, Path, Path | None]]:
    """``(split, image, label_or_None)`` for every image not yet in the manifest."""
    done = load_manifest(manifest_path, project)
    root = Path(dataset_dir)
    plan = []
    for split in SPLITS:
        for img in sorted((root / split / "images").glob("*.jpg")):
            if img.name in done:
                continue
            label = root / split / "labels" / f"{img.stem}.txt"
            plan.append((split, img, label if label.exists() and label.stat().st_size > 0 else None))
    return plan


def upload_to_roboflow(
    dataset_dir: str | os.PathLike,
    manifest_path: str | os.PathLike,
    workspace: str,
    project_name: str,
    api_key: str | None = None,
    dry_run: bool = True,
    batch_name: str = "batch-videos-prelabeled",
    is_prediction: bool = False,
    project=None,
    log: Callable[[str], None] = print,
) -> dict[str, int]:
    """Upload ``image + .txt`` pairs preserving the train/valid/test split. Resumable.

    * ``dry_run=True`` (default): prints the plan, touches neither the network nor the manifest.
    * Every successful upload is appended to ``manifest_path`` (JSONL) immediately, so a
      crashed/interrupted Colab run resumes without re-uploading.
    * ``project`` can be injected (tests); otherwise the ``roboflow`` SDK is imported lazily.
    * The API key is never printed; error messages are scrubbed of it.
    """
    scope = f"{workspace}/{project_name}"
    plan = plan_uploads(dataset_dir, manifest_path, scope)
    skipped = len(load_manifest(manifest_path, scope))
    counts = {"planned": len(plan), "uploaded": 0, "failed": 0, "already_done": skipped}
    per_split = {s: sum(1 for p in plan if p[0] == s) for s in SPLITS}
    log(f"{'DRY RUN - ' if dry_run else ''}{len(plan)} to upload {per_split}, {skipped} already in manifest")
    if dry_run:
        log("Dry run: nothing uploaded. Set DRY_RUN = False to upload for real.")
        return counts

    names_path = Path(dataset_dir) / "classes.txt"
    if project is None:
        key = api_key or get_api_key()
        try:
            from roboflow import Roboflow  # lazy

            project = Roboflow(api_key=key).workspace(workspace).project(project_name)
        except Exception as exc:  # scrub the key from connection/setup errors
            raise RuntimeError(f"Roboflow setup failed ({type(exc).__name__}): {str(exc).replace(key, '***')[:200]}") from None
    else:
        key = api_key or ""
    labelmap = (
        {i: n.strip() for i, n in enumerate(names_path.read_text(encoding="utf-8").splitlines()) if n.strip()}
        if names_path.exists()
        else dict(EXPECTED_CLASSES)
    )

    manifest = Path(manifest_path)
    for split, img, label in plan:
        try:
            kwargs = dict(image_path=str(img), split=split, batch_name=batch_name, num_retry_uploads=3)
            if label is not None:
                kwargs.update(annotation_path=str(label), annotation_labelmap=labelmap, is_prediction=is_prediction)
            project.upload(**kwargs)
        except Exception as exc:  # keep going; failures are retried on the next run
            msg = str(exc).replace(key, "***") if key else str(exc)
            log(f"FAILED {img.name}: {type(exc).__name__}: {msg[:200]}")
            counts["failed"] += 1
            continue
        _append_manifest(manifest, img.name, split, scope)
        counts["uploaded"] += 1
        if counts["uploaded"] % 25 == 0:
            log(f"  uploaded {counts['uploaded']}/{len(plan)}")
    log(f"Done: {counts['uploaded']} uploaded, {counts['failed']} failed (re-run to retry failures).")
    return counts
