"""Export backend/models/yolov8s_best.pt to ONNX and verify inference parity vs PyTorch.

Usage:
    python scripts/export_onnx.py
"""

from __future__ import annotations

import shutil
import sys
import tempfile
from pathlib import Path

import cv2
import numpy as np
import onnx
import onnxruntime as ort

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "backend"))

from tilapiers.vision.screening import DEFECT_OF_LABEL, IMGSZ, Screener  # noqa: E402

PT_WEIGHTS = REPO_ROOT / "backend" / "models" / "yolov8s_best.pt"
ONNX_OUT = REPO_ROOT / "frontend" / "android" / "app" / "src" / "main" / "assets" / "models" / "yolov8s_best.onnx"
SAMPLE_IMAGES = [
    REPO_ROOT / "frontend" / "public" / "landing" / "fish-erosion.jpg",
    REPO_ROOT / "frontend" / "public" / "landing" / "fish-healthy.jpg",
]
OPSET = 17
NMS_IOU = 0.45
DET_CONF = 0.25


def iou_xyxy(a: list[float], b: list[float]) -> float:
    ix1, iy1 = max(a[0], b[0]), max(a[1], b[1])
    ix2, iy2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    area_a = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
    area_b = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])
    union = area_a + area_b - inter
    return inter / union if union > 0 else 0.0


def nms_class_aware(dets: list[dict], iou_thresh: float = NMS_IOU) -> list[dict]:
    """Class-aware greedy NMS matching Ultralytics / Android Kotlin post-processing."""
    kept: list[dict] = []
    by_cls: dict[str, list[dict]] = {}
    for d in dets:
        by_cls.setdefault(d["cls"], []).append(d)
    for items in by_cls.values():
        items.sort(key=lambda x: x["conf"], reverse=True)
        while items:
            best = items.pop(0)
            kept.append(best)
            items = [other for other in items if iou_xyxy(best["box"], other["box"]) < iou_thresh]
    kept.sort(key=lambda x: x["conf"], reverse=True)
    return kept


def predict_onnx(session: ort.InferenceSession, names: dict[int, str], img_bgr: np.ndarray, conf: float) -> list[dict]:
    """Mirror exact preprocessing + post-processing used in Android Kotlin AquaVisionPlugin."""
    h, w = img_bgr.shape[:2]
    square = cv2.resize(img_bgr, (IMGSZ, IMGSZ))
    rgb = cv2.cvtColor(square, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    blob = np.transpose(rgb, (2, 0, 1))[None, ...]  # [1, 3, 640, 640]

    input_name = session.get_inputs()[0].name
    raw = session.run(None, {input_name: blob})[0]  # [1, 4 + num_classes, num_anchors]
    preds = raw[0]  # [7, 8400]
    if preds.shape[0] < preds.shape[1]:
        preds = preds.T  # [8400, 7]

    num_classes = preds.shape[1] - 4
    sx, sy = w / IMGSZ, h / IMGSZ
    candidates: list[dict] = []
    for row in preds:
        cx, cy, bw, bh = float(row[0]), float(row[1]), float(row[2]), float(row[3])
        scores = row[4 : 4 + num_classes]
        cls_id = int(np.argmax(scores))
        score = float(scores[cls_id])
        if score < conf:
            continue
        x1 = max(0.0, min(float(IMGSZ), cx - bw / 2.0))
        y1 = max(0.0, min(float(IMGSZ), cy - bh / 2.0))
        x2 = max(0.0, min(float(IMGSZ), cx + bw / 2.0))
        y2 = max(0.0, min(float(IMGSZ), cy + bh / 2.0))
        label = DEFECT_OF_LABEL[names[cls_id]]
        candidates.append({
            "cls": label,
            "conf": round(score, 4),
            "box": [round(x1 * sx, 1), round(y1 * sy, 1), round(x2 * sx, 1), round(y2 * sy, 1)],
        })
    return nms_class_aware(candidates, NMS_IOU)


def export_model() -> dict[int, str]:
    from ultralytics import YOLO

    if not PT_WEIGHTS.exists():
        raise FileNotFoundError(f"PyTorch weights not found: {PT_WEIGHTS}")

    ONNX_OUT.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        tmp_pt = Path(tmp) / PT_WEIGHTS.name
        shutil.copy2(PT_WEIGHTS, tmp_pt)
        model = YOLO(str(tmp_pt))
        names = dict(model.names)
        expected_names = {0: "Healthy", 1: "Aeromonas", 2: "TiLV"}
        assert names == expected_names, f"Unexpected class index mapping: {names} != {expected_names}"
        exported = Path(model.export(format="onnx", imgsz=IMGSZ, opset=OPSET, dynamic=False, simplify=False))
        shutil.copy2(exported, ONNX_OUT)

    model_proto = onnx.load(str(ONNX_OUT))
    onnx.checker.check_model(model_proto)
    opsets = [op.version for op in model_proto.opset_import if op.domain in ("", "ai.onnx")]
    assert opsets and 12 <= opsets[0] <= 17, f"Unexpected ONNX opset: {opsets}"
    print(f"Exported ONNX: {ONNX_OUT} ({ONNX_OUT.stat().st_size / 1e6:.2f} MB), opset={opsets[0]}, names={names}")
    return names


def verify_parity(names: dict[int, str]) -> None:
    session = ort.InferenceSession(str(ONNX_OUT), providers=["CPUExecutionProvider"])
    inp = session.get_inputs()[0]
    out = session.get_outputs()[0]
    print(f"ONNX I/O: input={inp.name} {inp.shape} ({inp.type}) -> output={out.name} {out.shape} ({out.type})")
    assert list(inp.shape) == [1, 3, IMGSZ, IMGSZ], f"Expected static [1, 3, 640, 640], got {inp.shape}"

    screener = Screener(PT_WEIGHTS)
    assert screener.available, f"Screener unavailable: {screener.error}"

    for img_path in SAMPLE_IMAGES:
        assert img_path.exists(), f"Missing sample image: {img_path}"
        img_bgr = cv2.imread(str(img_path))
        assert img_bgr is not None, f"Failed to read {img_path}"

        pt_dets = screener.predict(img_bgr, conf=DET_CONF)
        onnx_dets = predict_onnx(session, names, img_bgr, conf=DET_CONF)

        assert pt_dets, f"PyTorch produced no detections on {img_path.name}"
        assert onnx_dets, f"ONNX produced no detections on {img_path.name}"

        pt_top = pt_dets[0]
        onnx_top = onnx_dets[0]
        conf_diff = abs(pt_top["conf"] - onnx_top["conf"])
        box_iou = iou_xyxy(pt_top["box"], onnx_top["box"])

        print(
            f"Parity [{img_path.name}]: "
            f"PT={pt_top['cls']} ({pt_top['conf']:.4f}) box={pt_top['box']} | "
            f"ONNX={onnx_top['cls']} ({onnx_top['conf']:.4f}) box={onnx_top['box']} | "
            f"dConf={conf_diff:.4f}, IoU={box_iou:.4f}"
        )
        assert pt_top["cls"] == onnx_top["cls"], f"Class mismatch: {pt_top['cls']} vs {onnx_top['cls']}"
        assert conf_diff <= 0.03, f"Confidence drift {conf_diff:.4f} > 0.03"
        assert box_iou >= 0.85, f"Box IoU {box_iou:.4f} < 0.85"

    print("PARITY_VERIFIED_OK")


if __name__ == "__main__":
    class_names = export_model()
    verify_parity(class_names)
