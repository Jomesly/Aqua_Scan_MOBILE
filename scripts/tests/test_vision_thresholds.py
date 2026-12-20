import re
from pathlib import Path

import pytest


REPO_ROOT = Path(__file__).resolve().parents[2]
ANDROID_CONSTANTS = "frontend/android/app/src/main/java/com/aquascan/mobile/vision/VisionModels.kt"
BACKEND_SEGMENTATION = "backend/tilapiers/vision/segmentation.py"
REFERENCE_SEGMENTATION = "scripts/export_seg_onnx.py"


def assert_constants(expected, definitions):
    for path, definition in definitions:
        source = (REPO_ROOT / path).read_text(encoding="utf-8")
        values = re.findall(rf"^[ \t]*{definition}\s*=\s*(\d+(?:\.\d+)?)[fF]?\b", source, re.MULTILINE)
        assert [float(value) for value in values] == [expected], (path, definition)


@pytest.mark.parametrize(("expected", "definitions"), [
    pytest.param(0.45, [
        (ANDROID_CONSTANTS, r"const val DEFAULT_SEG_CONF"),
        ("frontend/src/lib/batchPostProcess.js", r"export const DEFAULT_SEG_CONF"),
        ("backend/tilapiers/vision/segmentation.py", r"SEG_CONF"),
        ("backend/tilapiers/services.py", r"BATCH_SEG_CONF"),
        ("backend/tilapiers/vision/pipeline.py", r"def process_batch_photo\([^\n]*\bseg_conf"),
        ("scripts/export_seg_onnx.py", r"SEG_CONF"),
    ], id="batch-confidence"),
    pytest.param(0.55, [
        (ANDROID_CONSTANTS, r"const val SEG_NMS_IOU"),
        ("backend/tilapiers/vision/segmentation.py", r"NMS_IOU"),
        ("scripts/export_seg_onnx.py", r"NMS_IOU"),
    ], id="batch-nms-iou"),
    pytest.param(0.45, [
        (ANDROID_CONSTANTS, r"const val NMS_IOU"),
        ("frontend/src/lib/visionPostProcess.js", r"export const DEFAULT_NMS_IOU"),
        ("scripts/export_onnx.py", r"NMS_IOU"),
    ], id="single-fish-nms-iou"),
])
def test_vision_thresholds_across_layers(expected, definitions):
    assert_constants(expected, definitions)


@pytest.mark.parametrize(("name", "expected"), [
    ("GIANT_BLOB_MIN_CONTAINED", 2),
    ("GIANT_BLOB_CONTAIN_RATIO", 0.80),
    ("GIANT_BLOB_MIN_DETECTIONS", 2),
    ("GIANT_BLOB_AREA_RATIO", 0.35),
    ("GIANT_BLOB_FILL_RATIO", 0.45),
])
def test_giant_blob_constants_across_layers(name, expected):
    assert_constants(expected, [
        (ANDROID_CONSTANTS, rf"const val {name}"),
        (BACKEND_SEGMENTATION, name),
        (REFERENCE_SEGMENTATION, name),
    ])
