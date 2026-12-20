"""Batch fish segmenter (YOLO11s-seg, one class: tilapia) for batch photo mode.

Stage 1 of `pipeline.process_batch_photo()`. The phone runs the same weights exported to ONNX
(scripts/export_seg_onnx.py checks the two agree). Masks come back as polygons and are drawn at crop size,
so a 12 MP photo with 50 fish never holds 50 full-size masks in memory.
"""

import logging
import math
import threading
from pathlib import Path

import cv2
import numpy as np

log = logging.getLogger(__name__)

SEG_CONF = 0.45
NMS_IOU = 0.55
MAX_BATCH_FISH = 50
PRE_CAP_MAX = 300
CROP_PAD = 0.06
IMGSZ = 640
# Giant-blob sanity guard (matches OnnxBatchSegmenter.kt & scripts/export_seg_onnx.py).
GIANT_BLOB_MIN_CONTAINED = 2
GIANT_BLOB_CONTAIN_RATIO = 0.80
GIANT_BLOB_MIN_DETECTIONS = 2
GIANT_BLOB_AREA_RATIO = 0.35
GIANT_BLOB_FILL_RATIO = 0.45


def box_area(box):
    return max(0.0, float(box[2]) - float(box[0])) * max(0.0, float(box[3]) - float(box[1]))


def inter_area(a, b):
    ix = max(0.0, min(float(a[2]), float(b[2])) - max(float(a[0]), float(b[0])))
    iy = max(0.0, min(float(a[3]), float(b[3])) - max(float(a[1]), float(b[1])))
    return ix * iy


def filter_giant_blobs(boxes, img_hw, mask_fg_fn):
    """Return indices of post-NMS detections passing the giant-blob sanity guard.

    Applied right after NMS and before the MAX_BATCH_FISH cap. Drops any detection M if:
      (a) Merged-blob wrap: >= 2 other smaller detections have >= 80% of their box area inside M.
      (b) Hollow oversized wrap: >= 2 detections survive NMS, M's box covers > 35% of image area,
          and its mask fill ratio (maskForegroundPixels / boxAreaPixels) is < 0.45.

    `mask_fg_fn(idx)` is called lazily only when rule (b) requires a fill check.
    """
    n = len(boxes)
    img_h, img_w = img_hw
    img_area = float(img_w) * float(img_h)
    areas = [box_area(b) for b in boxes]
    kept = []
    for i in range(n):
        area_m = areas[i]
        box_m = boxes[i]
        contained = 0
        merged_wrap = False
        for j in range(n):
            if j == i:
                continue
            area_s = areas[j]
            if area_s > 0.0 and area_s < area_m:
                if inter_area(boxes[j], box_m) / area_s >= GIANT_BLOB_CONTAIN_RATIO:
                    contained += 1
                    if contained >= GIANT_BLOB_MIN_CONTAINED:
                        merged_wrap = True
                        break
        if merged_wrap:
            continue
        if (n >= GIANT_BLOB_MIN_DETECTIONS and img_area > 0.0 and area_m > 0.0
                and area_m / img_area > GIANT_BLOB_AREA_RATIO):
            fg_pixels = mask_fg_fn(i)
            if float(fg_pixels) / area_m < GIANT_BLOB_FILL_RATIO:
                continue
        kept.append(i)
    return kept


def crop_rect(box, img_w, img_h, pad=CROP_PAD):
    """Box padded by `pad` of its width/height on each side, clamped to the photo: (x, y, w, h)."""
    bw, bh = box[2] - box[0], box[3] - box[1]
    x0 = math.floor(max(0.0, box[0] - pad * bw))
    y0 = math.floor(max(0.0, box[1] - pad * bh))
    x1 = math.ceil(min(float(img_w), box[2] + pad * bw))
    y1 = math.ceil(min(float(img_h), box[3] + pad * bh))
    return x0, y0, max(0, x1 - x0), max(0, y1 - y0)


def polygon_crop_mask(polygon, rect, box):
    """Fill a photo-coordinate polygon into a crop-sized uint8 mask (0/255), cut to the unpadded box."""
    x0, y0, w, h = rect
    mask = np.zeros((h, w), dtype=np.uint8)
    if polygon is None or len(polygon) < 3:
        return mask
    pts = np.round(np.asarray(polygon, dtype=np.float64) - (x0, y0)).astype(np.int32)
    cv2.fillPoly(mask, [pts], 255)
    keep = np.zeros_like(mask)
    bx0, by0 = max(0, math.floor(box[0]) - x0), max(0, math.floor(box[1]) - y0)
    bx1, by1 = min(w, math.ceil(box[2]) - x0), min(h, math.ceil(box[3]) - y0)
    keep[by0:by1, bx0:bx1] = 255
    return cv2.bitwise_and(mask, keep)


class Segmenter:
    def __init__(self, weights_path):
        self.path = Path(weights_path) if weights_path else None
        self.name = self.path.stem if self.path else "none"
        self.available = False
        self.error = None
        self._model = None
        self._lock = threading.Lock()
        if not self.path or not self.path.exists():
            self.error = f"Weights not found: {self.path}"
            return
        try:
            from ultralytics import YOLO

            self._model = YOLO(str(self.path))
            if self._model.task != "segment" or list(dict(self._model.names).values()) != ["tilapia"]:
                self.error = f"Expected a 1-class tilapia segment model, got {self._model.task} {self._model.names}"
                return
            self.available = True
        except Exception as exc:  # pragma: no cover - depends on the local install
            log.exception("Could not load batch segmentation model")
            self.error = f"Could not load model: {exc}"

    def predict(self, img_bgr, conf=SEG_CONF):
        """Every tilapia in the photo, highest confidence first, capped at 50.

        Returns (fish, found): fish = [{box, seg_conf, rect, mask}] with mask uint8 at rect size; found = fish
        after NMS and the giant-blob guard, before the cap.
        """
        if not self.available:
            return [], 0
        h, w = img_bgr.shape[:2]
        with self._lock:  # Ultralytics models are not thread-safe
            res = self._model.predict(img_bgr, conf=conf, iou=NMS_IOU, max_det=PRE_CAP_MAX, imgsz=IMGSZ,
                                      verbose=False)[0]
        if res.boxes is None or res.masks is None:
            return [], 0
        boxes = res.boxes.xyxy.cpu().numpy().tolist()
        confs = res.boxes.conf.cpu().numpy().tolist()
        polygons = res.masks.xy
        clamped_boxes = [
            [min(max(float(b[0]), 0.0), float(w)), min(max(float(b[1]), 0.0), float(h)),
             min(max(float(b[2]), 0.0), float(w)), min(max(float(b[3]), 0.0), float(h))]
            for b in boxes
        ]
        cached_masks = {}

        def mask_fg(i):
            box = clamped_boxes[i]
            rect = crop_rect(box, w, h)
            if not rect[2] or not rect[3]:
                return 0
            mask = polygon_crop_mask(polygons[i], rect, box)
            fg = int(np.count_nonzero(mask))
            if float(fg) / box_area(box) >= GIANT_BLOB_FILL_RATIO:
                cached_masks[i] = (rect, mask)
            return fg

        filtered = filter_giant_blobs(clamped_boxes, (h, w), mask_fg)
        found = len(filtered)
        fish = []
        for i in filtered[:MAX_BATCH_FISH]:
            box = clamped_boxes[i]
            cached = cached_masks.pop(i, None)
            if cached is not None:
                rect, mask = cached
            else:
                rect = crop_rect(box, w, h)
                if not rect[2] or not rect[3]:
                    continue
                mask = polygon_crop_mask(polygons[i], rect, box)
            if not mask.any():
                continue
            fish.append({"box": box, "seg_conf": float(confs[i]), "rect": rect, "mask": mask})
        cached_masks.clear()
        return fish, found

    def info(self):
        return {"name": self.name, "available": self.available, "error": self.error}
