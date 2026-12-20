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
        after NMS before the cap.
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
        found = len(boxes)
        fish = []
        for box, score, poly in list(zip(boxes, confs, polygons))[:MAX_BATCH_FISH]:
            box = [min(max(box[0], 0.0), w), min(max(box[1], 0.0), h), min(max(box[2], 0.0), w),
                   min(max(box[3], 0.0), h)]
            rect = crop_rect(box, w, h)
            if not rect[2] or not rect[3]:
                continue
            mask = polygon_crop_mask(poly, rect, box)
            if not mask.any():
                continue
            fish.append({"box": box, "seg_conf": float(score), "rect": rect, "mask": mask})
        return fish, found

    def info(self):
        return {"name": self.name, "available": self.available, "error": self.error}
