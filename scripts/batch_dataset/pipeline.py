"""Video -> sharp, deduplicated frames -> YOLO pre-labels -> Roboflow upload.

Pure, unit-testable helpers for the Colab notebook ``scripts/colab_video_to_roboflow.ipynb``.
Heavy / Colab-only dependencies (``ultralytics``, ``roboflow``, ``google.colab``) are imported
lazily inside the functions that need them, never at module import time.

Design notes
------------
* Splits are made per *group* of videos (default: 1 video = 1 group, or via ``video_groups.csv``),
  so clips of the same fish/batch never land in two splits (no train/valid/test leakage).
* No Gaussian blur is applied anywhere here. Blur augmentation belongs in Roboflow ->
  Generate Version -> Train-only Augmentations.
* The Roboflow API key is read from the environment / Colab Secrets and is never logged.
"""

from __future__ import annotations

import csv
import json
import os
import random
import shutil
import struct
import subprocess
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterable, Iterator, Mapping, Sequence

import cv2
import numpy as np

SPLITS = ("train", "valid", "test")
VIDEO_EXTENSIONS = (".mp4", ".mov", ".avi", ".mkv", ".m4v", ".webm")
# Pre-label vocabulary: no disease names. The source model's class 0 is "Healthy"; every
# other source class (any defect) is collapsed into a single "body lesion" class.
PRELABEL_CLASSES = {0: "healthy tilapia", 1: "body lesion"}
PRELABEL_MODES = ("lesion_boxes", "none")
_SOURCE_HEALTHY_ID = 0
_SOURCE_CLASS_COUNT = 3
DEFAULT_DEDUP_THRESHOLD = 0  # 0 = dedup off: keep every sampled frame (matches the study)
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


def load_video_groups(groups_csv: str | os.PathLike) -> dict[str, str]:
    """Read ``video_groups.csv`` (header ``filename,group_id``) -> ``{filename: group_id}``."""
    with Path(groups_csv).open(newline="", encoding="utf-8-sig") as fh:
        reader = csv.DictReader(fh)
        if not reader.fieldnames or {"filename", "group_id"} - {f.strip() for f in reader.fieldnames}:
            raise ValueError("video_groups.csv must have the header: filename,group_id")
        mapping: dict[str, str] = {}
        for row in reader:
            name = (row.get("filename") or "").strip()
            group = (row.get("group_id") or "").strip()
            if name and group:
                mapping[name] = group
    return mapping


def split_video_groups(
    video_paths: Iterable[str | os.PathLike],
    groups_csv: str | os.PathLike | None = None,
    ratios: Sequence[float] = (0.7, 0.2, 0.1),
    seed: int = 42,
) -> dict[str, list[Path]]:
    """Deterministically assign *groups* of videos to ``train`` / ``valid`` / ``test``.

    ``groups_csv`` (optional, ``filename,group_id``) keeps clips of the same fish or batch in
    the same split. Videos not listed, or all videos when no CSV is given, are their own
    group (1 video = 1 group). A CSV filename may be the full name or just the stem.
    The result depends only on the set of paths, the groups and ``seed``; no video (and no
    group) ever appears in more than one split.
    """
    paths = sorted({Path(p) for p in video_paths}, key=lambda p: str(p))
    mapping = load_video_groups(groups_csv) if groups_csv and Path(groups_csv).exists() else {}
    groups: dict[str, list[Path]] = {}
    for path in paths:
        gid = mapping.get(path.name, mapping.get(path.stem))
        key = f"csv:{gid}" if gid is not None else f"video:{path}"
        groups.setdefault(key, []).append(path)
    order = sorted(groups)  # stable base order, then seeded shuffle
    random.Random(seed).shuffle(order)
    n_train, n_valid, n_test = _split_counts(len(order), ratios)
    bounds = {
        "train": order[:n_train],
        "valid": order[n_train : n_train + n_valid],
        "test": order[n_train + n_valid : n_train + n_valid + n_test],
    }
    return {split: sorted((v for k in keys for v in groups[k]), key=lambda p: str(p)) for split, keys in bounds.items()}


def split_videos(
    video_paths: Iterable[str | os.PathLike],
    ratios: Sequence[float] = (0.7, 0.2, 0.1),
    seed: int = 42,
) -> dict[str, list[Path]]:
    """Video-level split with 1 video = 1 group (see :func:`split_video_groups`)."""
    return split_video_groups(video_paths, None, ratios, seed)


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
    dedup_threshold: int = DEFAULT_DEDUP_THRESHOLD,
) -> Iterator[tuple[int, np.ndarray, str]]:
    """Classify sampled frames as ``kept`` / ``blurry`` / ``duplicate``.

    Yields ``(frame_idx, frame, verdict)``. Duplicates are measured against the *last kept*
    frame, so a slow drift still eventually produces a new frame, while a static scene is
    collapsed to one image. ``dedup_threshold <= 0`` disables dedup (every sharp frame is kept).
    """
    last_hash: int | None = None
    for idx, frame in frames:
        if laplacian_variance(frame) < sharpness_min:
            yield idx, frame, "blurry"
            continue
        h = dhash(frame)
        if dedup_threshold > 0 and last_hash is not None and hamming(h, last_hash) <= dedup_threshold:
            yield idx, frame, "duplicate"
            continue
        last_hash = h
        yield idx, frame, "kept"


# ------------------------------------------------------------------ HDR (iPhone) handling
HDR_TRANSFERS = ("arib-std-b67", "smpte2084")  # HLG, PQ
_FFPROBE_FIELDS = "pix_fmt,color_transfer,color_primaries,avg_frame_rate,r_frame_rate"


def probe_video_stream(video_path: str | os.PathLike, runner: Callable[..., "subprocess.CompletedProcess"] = subprocess.run) -> dict | None:
    """First video stream's colour/frame-rate fields via ``ffprobe``; ``None`` if unavailable."""
    if runner is subprocess.run and shutil.which("ffprobe") is None:
        return None
    cmd = ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", f"stream={_FFPROBE_FIELDS}", "-of", "json", str(video_path)]
    try:
        proc = runner(cmd, capture_output=True, text=True, timeout=60)
        if proc.returncode != 0:
            return None
        streams = json.loads(proc.stdout or "{}").get("streams") or []
        return streams[0] if streams and isinstance(streams[0], dict) else None
    except (OSError, ValueError, TypeError, AttributeError, subprocess.SubprocessError):
        return None


def is_hdr_video(video_path: str | os.PathLike, runner: Callable[..., "subprocess.CompletedProcess"] = subprocess.run) -> bool:
    """True for HDR/10-bit sources (iPhone HLG/PQ ``.MOV``). ``False`` when ``ffprobe`` is unavailable.

    HDR means: ``pix_fmt`` contains ``10`` (e.g. ``yuv420p10le``), or ``color_transfer`` is
    ``arib-std-b67`` / ``smpte2084``, or ``color_primaries`` is ``bt2020``.
    """
    info = probe_video_stream(video_path, runner)
    if not info:
        return False
    return (
        "10" in str(info.get("pix_fmt", ""))
        or str(info.get("color_transfer", "")).lower() in HDR_TRANSFERS
        or str(info.get("color_primaries", "")).lower() == "bt2020"
    )


def _parse_rate(text: str | None) -> float:
    try:
        num, _, den = (text or "").partition("/")
        value = float(num) / (float(den) if den else 1.0)
        return value if value > 0 else 0.0
    except (ValueError, ZeroDivisionError):
        return 0.0


def build_tonemap_filter(fps: float, use_zscale: bool = True) -> str:
    """ffmpeg ``-vf`` chain: sample at ``fps`` then tone-map HDR (BT.2020) -> SDR BT.709 RGB.

    ``use_zscale=True``: ``zscale`` + ``tonemap=hable`` (best quality, needs libzimg).
    ``use_zscale=False``: ``colorspace=all=bt709:iall=bt2020:fast=1`` (works on any build).
    """
    sample = f"fps={fps:g}"
    if use_zscale:
        convert = (
            "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,"
            "tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p"
        )
    else:
        convert = "colorspace=all=bt709:iall=bt2020:fast=1,format=yuv420p"
    return f"{sample},{convert},scale=in_range=tv:in_color_matrix=bt709,format=rgb24"


def build_ffmpeg_command(video_path: str | os.PathLike, fps: float, use_zscale: bool = True) -> list[str]:
    """Command streaming tone-mapped frames to stdout as concatenated PNG images."""
    return [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-i", str(video_path),
        "-an", "-sn", "-vf", build_tonemap_filter(fps, use_zscale),
        "-f", "image2pipe", "-vcodec", "png", "-compression_level", "1", "pipe:1",
    ]


def has_zscale(runner: Callable[..., "subprocess.CompletedProcess"] = subprocess.run) -> bool:
    """Whether the host ffmpeg was built with the ``zscale`` filter (libzimg)."""
    try:
        proc = runner(["ffmpeg", "-hide_banner", "-filters"], capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.SubprocessError):
        return False
    return any(line.split()[1:2] == ["zscale"] for line in (proc.stdout or "").splitlines())


def _read_png_stream(stream) -> Iterator[bytes]:
    """Split a concatenated-PNG byte stream into individual PNG files."""
    sig = b"\x89PNG\r\n\x1a\n"
    while True:
        head = stream.read(8)
        if len(head) < 8:
            return
        if head != sig:
            raise RuntimeError("ffmpeg produced an unexpected stream")
        chunks = [head]
        while True:
            hdr = stream.read(8)
            if len(hdr) < 8:
                return
            (length,) = struct.unpack(">I", hdr[:4])
            body = stream.read(length + 4)  # data + CRC
            chunks += [hdr, body]
            if hdr[4:8] == b"IEND":
                break
        yield b"".join(chunks)


def _run_ffmpeg_frames(cmd: list[str]) -> Iterator[np.ndarray]:
    """Stream decoded frames from ffmpeg; raise ``RuntimeError`` if ffmpeg fails (even mid-video)."""
    try:
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    except OSError as exc:
        raise RuntimeError(f"Cannot launch ffmpeg ({type(exc).__name__})") from None
    completed = False
    try:
        for png in _read_png_stream(proc.stdout):
            frame = cv2.imdecode(np.frombuffer(png, np.uint8), cv2.IMREAD_COLOR)
            if frame is not None:
                yield frame
        completed = True
    finally:
        proc.stdout.close()
        try:
            code = proc.wait(timeout=15)  # natural exit status once stdout is drained
        except subprocess.TimeoutExpired:
            proc.kill()
            code = proc.wait()
    if completed and code != 0:
        raise RuntimeError(f"ffmpeg tone-mapping failed (exit {code})")


def _sample_frames_hdr(video_path: Path, fps: float, prefer_zscale: bool | None = None) -> Iterator[tuple[int, np.ndarray]]:
    """Yield ``(source_frame_idx, bgr_frame)`` after HDR -> SDR BT.709 tone-mapping via ffmpeg.

    Uses ``zscale``+``hable`` when available and falls back to ``colorspace`` automatically
    (also if the zscale pipeline fails before producing any frame).
    """
    info = probe_video_stream(video_path) or {}
    native = _parse_rate(info.get("avg_frame_rate")) or _parse_rate(info.get("r_frame_rate")) or 30.0
    step = max(1.0, native / fps)
    zscale = has_zscale() if prefer_zscale is None else prefer_zscale
    for use_zscale in ([True, False] if zscale else [False]):
        k = 0
        try:
            for frame in _run_ffmpeg_frames(build_ffmpeg_command(video_path, fps, use_zscale)):
                yield round(k * step), frame
                k += 1
            return
        except RuntimeError:
            if k > 0 or not use_zscale:
                raise
            # zscale unavailable at runtime and nothing emitted yet -> retry with colorspace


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
    dedup_threshold: int = DEFAULT_DEDUP_THRESHOLD,
    jpeg_quality: int = 95,
    hdr: bool | None = None,
) -> ExtractionStats:
    """Sample up to ``fps`` frames/second from a video, keep only sharp, non-duplicate ones.

    Kept frames are written as ``<video_stem>_f<frame_idx>.jpg`` into ``out_dir``.
    HDR sources (see :func:`is_hdr_video`; override with ``hdr=True/False``) are decoded through
    ffmpeg with HDR -> SDR BT.709 tone-mapping so frames are not washed out; SDR videos use the
    fast OpenCV path.
    """
    if fps <= 0:
        raise ValueError("fps must be > 0")
    video_path = Path(video_path)
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    stats = ExtractionStats(video=video_path.name)

    def counted() -> Iterator[tuple[int, np.ndarray]]:
        use_hdr = (is_hdr_video(video_path) if hdr is None else hdr) and shutil.which("ffmpeg") is not None
        for item in (_sample_frames_hdr(video_path, fps) if use_hdr else _sample_frames(video_path, fps)):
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
    dedup_threshold: int = DEFAULT_DEDUP_THRESHOLD,
    groups_csv: str | os.PathLike | None = None,
    on_video: Callable[[ExtractionStats], None] | None = None,
) -> list[ExtractionStats]:
    """Group-aware split of videos, then extract each into ``<dataset_dir>/<split>/images``."""
    video_paths = list(video_paths)
    stems = [Path(v).stem for v in video_paths]
    dupes = sorted({s for s in stems if stems.count(s) > 1})
    if dupes:
        raise ValueError(f"Videos share a filename stem (frames would overwrite each other): {dupes}")
    splits = split_video_groups(video_paths, groups_csv, ratios, seed)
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


def assert_source_model_classes(names: Mapping[int, str]) -> None:
    """Sanity-check the existing weights: 3 classes with class 0 = healthy (by index, not by name)."""
    got = {int(k): str(v) for k, v in dict(names).items()}
    if len(got) != _SOURCE_CLASS_COUNT or got.get(_SOURCE_HEALTHY_ID, "").strip().lower() != "healthy":
        raise AssertionError(f"Unexpected source model classes (need 3 classes, class 0 = Healthy): {got}")


def remap_class(source_id: int) -> int:
    """Source healthy -> 0 ("healthy tilapia"); any other source class -> 1 ("body lesion")."""
    return 0 if int(source_id) == _SOURCE_HEALTHY_ID else 1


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
    mode: str = "lesion_boxes",
) -> dict[str, int]:
    """Write YOLO ``.txt`` labels next to every extracted image, plus ``classes.txt``.

    ``mode="lesion_boxes"``: run the model and write boxes using ``PRELABEL_CLASSES``
    (0 healthy tilapia, 1 body lesion); no disease names ever appear in the output.
    ``mode="none"``: write only ``classes.txt``; no model is loaded, no label files are made,
    so fish polygons are drawn from scratch in Roboflow.

    Layout: ``<dataset_dir>/<split>/images/*.jpg`` -> ``<dataset_dir>/<split>/labels/*.txt``.
    Pass ``detector``/``names`` to inject a model (used by tests); otherwise ``weights_path``
    is loaded with ultralytics. Returns ``{"images": n, "boxes": n, "empty": n}``.
    """
    if mode not in PRELABEL_MODES:
        raise ValueError(f"mode must be one of {PRELABEL_MODES}, got {mode!r}")
    root = Path(dataset_dir)
    write_classes_file(root, PRELABEL_CLASSES)
    totals = {"images": 0, "boxes": 0, "empty": 0}
    if mode == "none":
        return totals
    if detector is None:
        if weights_path is None:
            raise ValueError("weights_path or detector is required")
        detector, names = load_yolo_detector(weights_path, conf, imgsz)
    if names is None:
        raise ValueError("names are required with a custom detector")
    assert_source_model_classes(names)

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
            lines = boxes_to_yolo_lines(
                [(remap_class(c), x1, y1, x2, y2) for c, x1, y1, x2, y2 in detector(img)], w, h
            )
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
    palette = {0: (80, 175, 76), 1: (60, 60, 230)}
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


def manifest_split_conflicts(dataset_dir: str | os.PathLike, manifest_path: str | os.PathLike, project: str | None = None) -> list[str]:
    """Filenames already uploaded under a *different* split than the dataset now assigns.

    Re-splitting after uploading would leak a batch across remote splits; start a new manifest
    (and a fresh Roboflow batch/project) instead.
    """
    path = Path(manifest_path)
    if not path.exists():
        return []
    uploaded: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        try:
            rec = json.loads(line)
            if project is None or rec.get("project") in (None, project):
                uploaded[rec["file"]] = rec.get("split")
        except (json.JSONDecodeError, KeyError, TypeError, AttributeError):
            continue
    root = Path(dataset_dir)
    return sorted(
        img.name
        for split in SPLITS
        for img in (root / split / "images").glob("*.jpg")
        if uploaded.get(img.name) not in (None, split)
    )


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
    conflicts = manifest_split_conflicts(dataset_dir, manifest_path, scope)
    if conflicts:
        raise ValueError(
            f"{len(conflicts)} frames were uploaded under a different split (e.g. {conflicts[0]}). "
            "The split/groups changed after uploading; use a new manifest file and Roboflow project/batch."
        )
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
        else dict(PRELABEL_CLASSES)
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
