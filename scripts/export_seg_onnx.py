"""Export backend/models/yolo11s_batch_seg.pt (YOLO11s-seg, 1 class: tilapia) to ONNX and verify parity.

The ONNX model is decoded on the phone by OnnxBatchSegmenter.kt. `letterbox()` and `decode_seg()` below are
the NumPy reference of that Kotlin decoder, step for step, so the parity check here proves both the export
and the decode algorithm against Ultralytics PyTorch `predict()`.

Usage:
    python scripts/export_seg_onnx.py            # export, then check parity
    python scripts/export_seg_onnx.py --check    # check parity of the already exported model
"""

from __future__ import annotations

import argparse
import shutil
import sys
import tempfile
from pathlib import Path

import cv2
import numpy as np

REPO_ROOT = Path(__file__).resolve().parent.parent
PT_WEIGHTS = REPO_ROOT / "backend" / "models" / "yolo11s_batch_seg.pt"
ONNX_OUT = REPO_ROOT / "frontend" / "android" / "app" / "src" / "main" / "assets" / "models" / "yolo11s_batch_seg.onnx"
DEMO_DIR = REPO_ROOT / "docs" / "demo-photos"

IMGSZ = 640
OPSET = 17
SEG_CONF = 0.65
NMS_IOU = 0.45
MAX_FISH = 50
PRE_NMS_MAX = 300
PAD_VALUE = 114
NUM_COEFFS = 32
MIN_BOX_IOU = 0.85
MIN_MASK_IOU = 0.80


def letterbox_bgr(img_bgr: np.ndarray, size: int = IMGSZ):
    """Ultralytics LetterBox(auto=False): scale to fit, pad centred with 114. Returns (padded, gain, pad_x, pad_y)."""
    h, w = img_bgr.shape[:2]
    gain = min(size / h, size / w)
    new_w, new_h = int(round(w * gain)), int(round(h * gain))
    dw, dh = (size - new_w) / 2, (size - new_h) / 2
    top, bottom = int(round(dh - 0.1)), int(round(dh + 0.1))
    left, right = int(round(dw - 0.1)), int(round(dw + 0.1))
    resized = cv2.resize(img_bgr, (new_w, new_h), interpolation=cv2.INTER_LINEAR) if (new_w, new_h) != (w, h) else img_bgr
    padded = cv2.copyMakeBorder(resized, top, bottom, left, right, cv2.BORDER_CONSTANT, value=(PAD_VALUE,) * 3)
    return padded, gain, float(left), float(top)


def letterbox(img_bgr: np.ndarray, size: int = IMGSZ):
    """Letterboxed NCHW float32 RGB/255 blob. Returns (blob, gain, pad_x, pad_y)."""
    padded, gain, pad_x, pad_y = letterbox_bgr(img_bgr, size)
    rgb = cv2.cvtColor(padded, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    return np.transpose(rgb, (2, 0, 1))[None, ...], gain, pad_x, pad_y


def iou_xyxy(a, b) -> float:
    ix1, iy1 = max(a[0], b[0]), max(a[1], b[1])
    ix2, iy2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    union = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1]) + max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def crop_rect(box, img_w: int, img_h: int, pad: float = 0.06):
    """Box padded by `pad` of its width/height on each side, clamped to the image: (x, y, w, h) ints."""
    bw, bh = box[2] - box[0], box[3] - box[1]
    x0 = int(np.floor(max(0.0, box[0] - pad * bw)))
    y0 = int(np.floor(max(0.0, box[1] - pad * bh)))
    x1 = int(np.ceil(min(float(img_w), box[2] + pad * bw)))
    y1 = int(np.ceil(min(float(img_h), box[3] + pad * bh)))
    return x0, y0, max(0, x1 - x0), max(0, y1 - y0)


def crop_mask_logits(coeffs, protos, gain, pad_x, pad_y, rect, box):
    """Mask of one fish at crop size (uint8 0/255).

    Logits = coeffs . protos (160x160), sampled bilinearly straight into crop pixels (proto px = letterbox px / 4),
    zeroed outside the unpadded box, thresholded at 0 (= sigmoid > 0.5), as Ultralytics process_mask_native does.
    """
    c, mh, mw = protos.shape
    logits = (coeffs.astype(np.float32) @ protos.reshape(c, -1)).reshape(mh, mw)
    x0, y0, w, h = rect
    s = gain * mh / IMGSZ
    # dst (u, v) -> src proto coord: ((x0 + u + 0.5) * gain + pad_x) / 4 - 0.5
    m = np.array([[s, 0.0, ((x0 + 0.5) * gain + pad_x) * mh / IMGSZ - 0.5],
                  [0.0, s, ((y0 + 0.5) * gain + pad_y) * mh / IMGSZ - 0.5]], dtype=np.float64)
    sampled = cv2.warpAffine(logits, m, (w, h), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP,
                             borderMode=cv2.BORDER_REPLICATE)
    mask = (sampled > 0).astype(np.uint8) * 255
    bx0 = int(np.clip(np.floor(box[0]) - x0, 0, w))
    by0 = int(np.clip(np.floor(box[1]) - y0, 0, h))
    bx1 = int(np.clip(np.ceil(box[2]) - x0, 0, w))
    by1 = int(np.clip(np.ceil(box[3]) - y0, 0, h))
    keep = np.zeros_like(mask)
    keep[by0:by1, bx0:bx1] = 255
    return cv2.bitwise_and(mask, keep)


def decode_seg(out0, out1, gain, pad_x, pad_y, img_hw, conf=SEG_CONF, iou=NMS_IOU, max_det=MAX_FISH):
    """Decode YOLO11-seg outputs [1,37,8400] + [1,32,160,160] into fish (photo coordinates).

    Returns (fish, found_before_cap); each fish is {box, seg_conf, rect, mask} with mask at crop size.
    found_before_cap counts boxes after NMS; fish with an empty mask are dropped after the cap, as in Ultralytics.
    """
    img_h, img_w = img_hw
    p = out0[0]
    if p.shape[0] != 5 + NUM_COEFFS:
        p = p.T
    scores = p[4]
    idx = np.nonzero(scores >= conf)[0]
    idx = idx[np.argsort(-scores[idx], kind="stable")][:PRE_NMS_MAX]
    cands = []
    for a in idx:
        cx, cy, bw, bh = (float(v) for v in p[0:4, a])
        cands.append(([cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2], float(scores[a]), int(a)))
    kept = []
    while cands:
        best = cands.pop(0)
        kept.append(best)
        cands = [c for c in cands if iou_xyxy(best[0], c[0]) < iou]
    found = len(kept)
    fish = []
    for lb, score, a in kept[:max_det]:
        box = [min(max((lb[0] - pad_x) / gain, 0.0), img_w), min(max((lb[1] - pad_y) / gain, 0.0), img_h),
               min(max((lb[2] - pad_x) / gain, 0.0), img_w), min(max((lb[3] - pad_y) / gain, 0.0), img_h)]
        rect = crop_rect(box, img_w, img_h)
        mask = crop_mask_logits(p[5:, a], out1[0], gain, pad_x, pad_y, rect, box) if rect[2] and rect[3] else None
        # Ultralytics SegmentationPredictor keeps only predictions whose mask is non-empty.
        if mask is None or not mask.any():
            continue
        fish.append({"box": box, "seg_conf": score, "rect": rect, "mask": mask})
    return fish, found


def run_onnx(session, img_bgr, conf=SEG_CONF):
    blob, gain, pad_x, pad_y = letterbox(img_bgr)
    outs = session.run(None, {session.get_inputs()[0].name: blob})
    out0 = next(o for o in outs if o.ndim == 3)
    out1 = next(o for o in outs if o.ndim == 4)
    return decode_seg(out0, out1, gain, pad_x, pad_y, img_bgr.shape[:2], conf=conf)


def export_model() -> None:
    import onnx
    from ultralytics import YOLO

    if not PT_WEIGHTS.exists():
        raise FileNotFoundError(f"PyTorch weights not found: {PT_WEIGHTS}")
    ONNX_OUT.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        tmp_pt = Path(tmp) / PT_WEIGHTS.name
        shutil.copy2(PT_WEIGHTS, tmp_pt)
        model = YOLO(str(tmp_pt))
        assert model.task == "segment", f"Expected a segment model, got {model.task}"
        assert dict(model.names) == {0: "tilapia"}, f"Unexpected classes: {model.names}"
        exported = Path(model.export(format="onnx", imgsz=IMGSZ, opset=OPSET, dynamic=False, simplify=False,
                                     half=False, nms=False))
        shutil.copy2(exported, ONNX_OUT)

    proto = onnx.load(str(ONNX_OUT))
    onnx.checker.check_model(proto)
    opset = next(op.version for op in proto.opset_import if op.domain in ("", "ai.onnx"))
    assert opset == OPSET, f"Unexpected opset {opset}"
    print(f"Exported {ONNX_OUT} ({ONNX_OUT.stat().st_size / 1e6:.1f} MB), opset={opset}")


def check_io(session) -> None:
    inp = session.get_inputs()[0]
    shapes = sorted(([int(d) for d in o.shape] for o in session.get_outputs()), key=len)
    print(f"ONNX I/O: {inp.name} {inp.shape} -> {[o.name for o in session.get_outputs()]} {shapes}")
    assert list(inp.shape) == [1, 3, IMGSZ, IMGSZ], f"Expected static input [1,3,640,640], got {inp.shape}"
    assert shapes == [[1, 5 + NUM_COEFFS, 8400], [1, NUM_COEFFS, 160, 160]], f"Unexpected outputs {shapes}"


def montage(paths, cols=3, cell=(640, 480)) -> np.ndarray:
    """2x3 grid of demo photos: a multi-fish test image."""
    cells = [cv2.resize(cv2.imread(str(p)), cell, interpolation=cv2.INTER_AREA) for p in paths]
    rows = [np.hstack(cells[i:i + cols]) for i in range(0, len(cells), cols)]
    return np.vstack(rows)


def sample_images():
    singles = sorted(DEMO_DIR.glob("*sideA.jpg"))
    assert len(singles) >= 6, f"Need 6 demo photos in {DEMO_DIR}, found {len(singles)}"
    images = [(p.name, cv2.imread(str(p))) for p in singles]
    images.append(("montage_2x3", montage(singles[:6])))
    return images


def full_mask(f, img_hw) -> np.ndarray:
    out = np.zeros(img_hw, dtype=bool)
    if f["mask"] is not None:
        x0, y0, w, h = f["rect"]
        out[y0:y0 + h, x0:x0 + w] = f["mask"] > 0
    return out


def pytorch_fish(model, img):
    """PyTorch predict on the same 640x640 letterbox the phone feeds ONNX, mapped back to photo coordinates."""
    padded, gain, pad_x, pad_y = letterbox_bgr(img)
    h, w = img.shape[:2]
    res = model.predict(padded, conf=SEG_CONF, iou=NMS_IOU, max_det=MAX_FISH, imgsz=IMGSZ, retina_masks=True,
                        verbose=False)[0]
    if res.boxes is None or not len(res.boxes):
        return [], []
    boxes = [[min(max((b[0] - pad_x) / gain, 0.0), w), min(max((b[1] - pad_y) / gain, 0.0), h),
              min(max((b[2] - pad_x) / gain, 0.0), w), min(max((b[3] - pad_y) / gain, 0.0), h)]
             for b in res.boxes.xyxy.cpu().numpy().tolist()]
    nw, nh = int(round(w * gain)), int(round(h * gain))
    masks = [cv2.resize(m[int(pad_y):int(pad_y) + nh, int(pad_x):int(pad_x) + nw].astype(np.uint8), (w, h),
                        interpolation=cv2.INTER_NEAREST) > 0 for m in res.masks.data.cpu().numpy() > 0.5]
    return boxes, masks


def match_pairs(boxes_a, boxes_b):
    """Greedy one-to-one matching by highest box IoU first. Returns [(i, j, iou)]."""
    pairs = sorted(((iou_xyxy(a, b), i, j) for i, a in enumerate(boxes_a) for j, b in enumerate(boxes_b)),
                   reverse=True)
    used_a, used_b, out = set(), set(), []
    for v, i, j in pairs:
        if i not in used_a and j not in used_b:
            used_a.add(i)
            used_b.add(j)
            out.append((i, j, v))
    return out


def verify_parity() -> bool:
    import onnxruntime as ort
    from ultralytics import YOLO

    session = ort.InferenceSession(str(ONNX_OUT), providers=["CPUExecutionProvider"])
    check_io(session)
    model = YOLO(str(PT_WEIGHTS))
    all_ok = True
    for name, img in sample_images():
        pt_boxes, pt_masks = pytorch_fish(model, img)
        fish, _ = run_onnx(session, img)
        pairs = match_pairs(pt_boxes, [f["box"] for f in fish])
        box_ious = [v for _, _, v in pairs]
        mask_ious = []
        for i, j, _ in pairs:
            om = full_mask(fish[j], img.shape[:2])
            union = np.logical_or(pt_masks[i], om).sum()
            mask_ious.append(float(np.logical_and(pt_masks[i], om).sum() / union) if union else 1.0)
        ok = (len(pt_boxes) == len(fish) and all(v >= MIN_BOX_IOU for v in box_ious)
              and all(v >= MIN_MASK_IOU for v in mask_ious))
        all_ok &= ok
        print(f"{'PASS' if ok else 'FAIL'} {name:32s} PT fish={len(pt_boxes):2d} ONNX fish={len(fish):2d} "
              f"min box IoU={min(box_ious, default=1.0):.3f} min mask IoU={min(mask_ious, default=1.0):.3f}")
    print("PARITY PASS" if all_ok else "PARITY FAIL")
    return all_ok


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="only check parity of the exported model")
    args = parser.parse_args(argv)
    if not args.check:
        export_model()
    return 0 if verify_parity() else 1


if __name__ == "__main__":
    sys.exit(main())
