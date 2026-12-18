import re
from pathlib import Path

import pytest


REPO_ROOT = Path(__file__).resolve().parents[2]
ANDROID_CONSTANTS = "frontend/android/app/src/main/java/com/aquascan/mobile/vision/VisionModels.kt"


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
    for path, definition in definitions:
        source = (REPO_ROOT / path).read_text(encoding="utf-8")
        values = re.findall(rf"^[ \t]*{definition}\s*=\s*(\d+\.\d+)[fF]?\b", source, re.MULTILINE)
        assert [float(value) for value in values] == [expected], (path, definition)
