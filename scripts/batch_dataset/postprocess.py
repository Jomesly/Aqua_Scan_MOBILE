"""Post-verification dataset processing for YOLOv11s training (Notebook #2).

Runs on the dataset exported from Roboflow *after* manual verification:

* :func:`blur_outside_polygons` / :func:`blur_dataset` - Gaussian blur of everything *outside*
  the labeled fish region(s), applied identically to train, valid and test.
* :func:`augment_rotations` - 90/180/270 degree rotated copies (4x total) on **train only**.
* :func:`detections_match` - PyTorch vs ONNX parity check helper.

Pure OpenCV/NumPy: no ultralytics / roboflow / Colab imports. Label files use the YOLO txt
format: boxes ``cls xc yc w h`` (5 tokens) or polygons ``cls x1 y1 x2 y2 ... xn yn`` (all
coordinates normalized to 0-1).
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Iterable, Mapping, Sequence

import cv2
import numpy as np

SPLITS = ("train", "valid", "test")
IMAGE_EXTENSIONS = (".jpg", ".jpeg", ".png")
ROTATIONS = (90, 180, 270)
_ROT_SUFFIXES = tuple(f"_rot{a}" for a in ROTATIONS)
_BLUR_MARKER = ".blurred_outside_polygons"


# ----------------------------------------------------------------------- label parsing
def parse_label_line(line: str) -> tuple[int, list[tuple[float, float]], str] | None:
    """Parse one YOLO line -> ``(class_id, normalized_points, kind)``; ``None`` if invalid.

    ``kind`` is ``"box"`` (5 tokens; points = the 4 corners) or ``"polygon"`` (>= 3 points).
    """
    parts = line.split()
    if len(parts) < 5:
        return None
    try:
        cls = int(float(parts[0]))
        vals = [float(v) for v in parts[1:]]
    except ValueError:
        return None
    if len(parts) == 5:
        xc, yc, w, h = vals
        pts = [(xc - w / 2, yc - h / 2), (xc + w / 2, yc - h / 2), (xc + w / 2, yc + h / 2), (xc - w / 2, yc + h / 2)]
        return cls, pts, "box"
    if len(vals) % 2 != 0 or len(vals) < 6:
        return None
    return cls, list(zip(vals[0::2], vals[1::2])), "polygon"


def polygons_from_labels(lines: Iterable[str], width: int, height: int) -> list[np.ndarray]:
    """Pixel-space polygons (N x 2 float arrays) from YOLO label lines (boxes become rectangles)."""
    polys = []
    for line in lines:
        parsed = parse_label_line(line)
        if parsed is None:
            continue
        pts = np.array(parsed[1], dtype=np.float64) * np.array([width, height], dtype=np.float64)
        polys.append(pts)
    return polys


# ------------------------------------------------------------------------------ blur
def polygon_mask(shape: tuple[int, int], polygons: Sequence[np.ndarray]) -> np.ndarray:
    """Boolean mask (h, w), True inside any polygon (boundary pixels included)."""
    h, w = shape[:2]
    mask = np.zeros((h, w), dtype=np.uint8)
    for poly in polygons:
        pts = np.round(np.asarray(poly, dtype=np.float64)).astype(np.int32).reshape(-1, 1, 2)
        if len(pts) >= 3:
            cv2.fillPoly(mask, [pts], 1)
    return mask.astype(bool)


def blur_outside_polygons(img: np.ndarray, polygons: Sequence[np.ndarray], ksize: int = 31) -> np.ndarray:
    """Gaussian-blur everything *outside* the polygon mask(s); pixels inside stay identical.

    ``polygons`` are pixel-space ``(N, 2)`` arrays. With no (valid) polygons the image is
    returned unchanged, because blurring an unlabeled image entirely would destroy the fish.
    ``ksize`` is forced to an odd number >= 1.
    """
    out = img.copy()
    mask = polygon_mask(img.shape, polygons)
    if not mask.any():
        return out
    k = max(1, int(ksize)) | 1
    blurred = cv2.GaussianBlur(img, (k, k), 0)
    out[~mask] = blurred[~mask]
    return out


def _image_files(images_dir: Path) -> list[Path]:
    if not images_dir.is_dir():
        return []
    return sorted(p for p in images_dir.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTENSIONS)


def blur_dataset(dataset_root: str | os.PathLike, ksize: int = 31, splits: Sequence[str] = SPLITS, force: bool = False) -> dict[str, int]:
    """Blur the background of every labeled image in train/valid/test, **in place**.

    Expects the Roboflow YOLO layout ``<root>/<split>/images`` + ``<root>/<split>/labels``.
    Images with no label file / no labels are left untouched. A marker file in each split makes
    re-runs a no-op (blurring twice would blur the background twice) unless ``force=True``.
    """
    root = Path(dataset_root)
    counts = {"blurred": 0, "skipped_unlabeled": 0, "skipped_already_done": 0}
    for split in splits:
        split_dir = root / split
        marker = split_dir / _BLUR_MARKER
        if marker.exists() and not force:
            counts["skipped_already_done"] += len(_image_files(split_dir / "images"))
            continue
        for img_path in _image_files(split_dir / "images"):
            label_path = split_dir / "labels" / f"{img_path.stem}.txt"
            img = cv2.imread(str(img_path))
            lines = label_path.read_text(encoding="utf-8").splitlines() if label_path.exists() else []
            polys = polygons_from_labels(lines, img.shape[1], img.shape[0]) if img is not None else []
            if img is None or not polys:
                counts["skipped_unlabeled"] += 1
                continue
            _write_image(img_path, blur_outside_polygons(img, polys, ksize))
            counts["blurred"] += 1
        if split_dir.is_dir():
            marker.write_text("done\n", encoding="utf-8")
    return counts


def _write_image(path: Path, img: np.ndarray) -> None:
    params = [cv2.IMWRITE_JPEG_QUALITY, 95] if path.suffix.lower() in (".jpg", ".jpeg") else []
    if not cv2.imwrite(str(path), img, params):
        raise RuntimeError(f"Failed to write {path.name}")


# -------------------------------------------------------------------------- rotation
def rotate_point(x: float, y: float, angle: int) -> tuple[float, float]:
    """Rotate a normalized point clockwise by 90/180/270 degrees (matches ``cv2.rotate``)."""
    if angle == 90:
        return 1.0 - y, x
    if angle == 180:
        return 1.0 - x, 1.0 - y
    if angle == 270:
        return y, 1.0 - x
    raise ValueError(f"angle must be one of {ROTATIONS}")


def rotate_label_line(line: str, angle: int) -> str | None:
    """Rotate one YOLO box/polygon line clockwise by ``angle``; ``None`` for invalid lines."""
    parsed = parse_label_line(line)
    if parsed is None:
        return None
    cls, pts, kind = parsed
    if kind == "box":
        xc, yc, w, h = (float(v) for v in line.split()[1:])
        nx, ny = rotate_point(xc, yc, angle)
        if angle in (90, 270):
            w, h = h, w
        return f"{cls} {nx:.6f} {ny:.6f} {w:.6f} {h:.6f}"
    rotated = [rotate_point(x, y, angle) for x, y in pts]
    return f"{cls} " + " ".join(f"{c:.6f}" for pt in rotated for c in pt)


_CV_ROTATE = {90: cv2.ROTATE_90_CLOCKWISE, 180: cv2.ROTATE_180, 270: cv2.ROTATE_90_COUNTERCLOCKWISE}


def augment_rotations(train_dir: str | os.PathLike) -> int:
    """Add 90/180/270 degree rotated copies of every **train** image (4x total).

    ``train_dir`` is the split folder holding ``images/`` and ``labels/``. Copies are named
    ``<stem>_rot90.jpg`` etc. with matching ``.txt`` labels (boxes and polygons rotated
    exactly). Existing copies are skipped (idempotent) and copies are never re-rotated.
    Never call this on valid/test. Returns the number of new images created.
    """
    train = Path(train_dir)
    images_dir, labels_dir = train / "images", train / "labels"
    created = 0
    for img_path in _image_files(images_dir):
        if img_path.stem.endswith(_ROT_SUFFIXES):
            continue
        img = None
        label_path = labels_dir / f"{img_path.stem}.txt"
        lines = label_path.read_text(encoding="utf-8").splitlines() if label_path.exists() else []
        for angle in ROTATIONS:
            stem = f"{img_path.stem}_rot{angle}"
            out_img = images_dir / f"{stem}{img_path.suffix}"
            if out_img.exists():
                continue
            if img is None:
                img = cv2.imread(str(img_path))
                if img is None:
                    break
            if label_path.exists():  # label first: the image's existence is the "done" marker
                rotated = [r for r in (rotate_label_line(ln, angle) for ln in lines) if r]
                (labels_dir / f"{stem}.txt").write_text("\n".join(rotated) + ("\n" if rotated else ""), encoding="utf-8")
            _write_image(out_img, cv2.rotate(img, _CV_ROTATE[angle]))
            created += 1
    return created


# -------------------------------------------------------------------------- preview
def draw_yolo_labels(img: np.ndarray, lines: Iterable[str], names: Mapping[int, str] | None = None) -> np.ndarray:
    """Draw YOLO boxes and polygons (normalized) on a copy of ``img`` for sanity grids."""
    out = img.copy()
    h, w = out.shape[:2]
    palette = [(80, 175, 76), (60, 60, 230), (0, 140, 255), (255, 160, 0)]
    for line in lines:
        parsed = parse_label_line(line)
        if parsed is None:
            continue
        cls, pts, _kind = parsed
        color = palette[cls % len(palette)]
        px = np.round(np.array(pts) * np.array([w, h])).astype(np.int32).reshape(-1, 1, 2)
        cv2.polylines(out, [px], True, color, max(2, w // 300))
        label = (names or {}).get(cls, str(cls))
        cv2.putText(out, str(label), tuple(int(v) for v in px[0, 0]), cv2.FONT_HERSHEY_SIMPLEX, max(0.5, w / 1200), color, 2)
    return out


# ---------------------------------------------------------------------- ONNX parity
Detection = tuple[int, float, float, float, float, float]  # (cls, conf, x1, y1, x2, y2)


def detections_match(a: Sequence[Detection], b: Sequence[Detection], tol_px: float = 3.0, conf_tol: float = 0.05) -> bool:
    """True when two detection lists agree: same count, classes, and boxes/confidences within tolerance."""
    if len(a) != len(b):
        return False
    remaining = list(b)
    for da in sorted(a, key=lambda d: -d[1]):  # greedy match: robust to confidence re-ranking
        for i, db in enumerate(remaining):
            if da[0] == db[0] and abs(da[1] - db[1]) <= conf_tol and all(abs(x - y) <= tol_px for x, y in zip(da[2:], db[2:])):
                del remaining[i]
                break
        else:
            return False
    return True
