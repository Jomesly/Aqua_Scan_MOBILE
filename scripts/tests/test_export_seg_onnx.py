import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from export_seg_onnx import crop_rect, decode_seg, filter_giant_blobs, letterbox  # noqa: E402


def model_outputs(anchors):
    """Each anchor contains cx, cy, width, height, score, and its first mask coefficient."""
    predictions = np.zeros((1, 37, 8400), dtype=np.float32)
    predictions[0, :6, :len(anchors)] = np.asarray(anchors).T
    protos = np.zeros((1, 32, 160, 160), dtype=np.float32)
    protos[0, 0] = 1
    return predictions, protos


@pytest.mark.parametrize(("other_boxes", "expected"), [
    pytest.param([(15, 15, 25, 25), (52, 30, 62, 40)], [1, 2], id="exactly-80-percent"),
    pytest.param([(15, 15, 25, 25)], [0, 1], id="one-contained"),
    pytest.param([(15, 15, 25, 25), (53, 30, 63, 40)], [0, 1, 2], id="below-80-percent"),
    pytest.param([(15, 15, 25, 25), (12, 10, 62, 50)], [0, 1, 2], id="equal-area"),
])
def test_filter_merged_wrap_counts_only_smaller_contained_boxes(other_boxes, expected):
    def unexpected_mask(_):
        pytest.fail("These boxes are too small to require a fill check")

    boxes = [(10, 10, 60, 50), *other_boxes]
    assert filter_giant_blobs(boxes, (100, 100), unexpected_mask) == expected


@pytest.mark.parametrize(("width", "foreground", "has_neighbor", "expected", "fill_checks"), [
    pytest.param(80, 1799, True, [1], [0], id="below-45-percent"),
    pytest.param(80, 1800, True, [0, 1], [0], id="exactly-45-percent"),
    pytest.param(70, 1000, True, [0, 1], [], id="exactly-35-percent-area"),
    pytest.param(80, 1000, False, [0], [], id="single-close-up"),
])
def test_filter_hollow_wrap_obeys_strict_boundaries(width, foreground, has_neighbor, expected, fill_checks):
    boxes = [(0, 0, width, 50)]
    if has_neighbor:
        boxes.append((85, 60, 95, 70))
    checked = []

    def mask_foreground(i):
        checked.append(i)
        return foreground

    assert filter_giant_blobs(boxes, (100, 100), mask_foreground) == expected
    assert checked == fill_checks


@pytest.mark.parametrize(("shape", "pad", "inside", "border"), [
    ((13, 32), (0, 9), (9, 0), (22, 0)),
    ((32, 13), (9, 0), (0, 9), (0, 22)),
])
def test_letterbox_splits_odd_padding_and_produces_normalized_rgb(shape, pad, inside, border):
    image = np.full((*shape, 3), (20, 65, 200), dtype=np.uint8)
    tensor, gain, pad_x, pad_y = letterbox(image, size=32)
    assert tensor.shape == (1, 3, 32, 32)
    assert tensor.dtype == np.float32
    assert (gain, pad_x, pad_y) == (1, *pad)
    np.testing.assert_allclose(tensor[0, :, inside[0], inside[1]], np.array([200, 65, 20]) / 255)
    np.testing.assert_allclose(tensor[0, :, border[0], border[1]], np.full(3, 114 / 255))


@pytest.mark.parametrize(("box", "want"), [
    ([0.2, 0.1, 99.7, 59.8], (0, 0, 100, 60)),
    ([10, 20, 30, 40], (8, 18, 24, 24)),
])
def test_crop_rect_pads_outward_and_clamps_to_the_original_image(box, want):
    assert crop_rect(box, img_w=100, img_h=60) == want


def test_decode_unpads_and_cuts_a_positive_mask_to_the_unpadded_box():
    predictions, protos = model_outputs([(80, 160, 80, 80, 0.9, 1)])
    fish, found = decode_seg(predictions, protos, 2, 0, 100, (220, 320))

    assert found == len(fish) == 1
    assert fish[0]["box"] == [20, 10, 60, 50]
    assert fish[0]["rect"] == (17, 7, 46, 46)
    want = np.zeros((46, 46), dtype=np.uint8)
    want[3:43, 3:43] = 255
    np.testing.assert_array_equal(fish[0]["mask"], want)


def test_decode_samples_nonuniform_logits_with_letterbox_padding_and_pixel_centers():
    predictions, protos = model_outputs([(20, 120, 40, 40, 0.9, 1)])
    protos[0, 0, :30] = -1
    fish, found = decode_seg(predictions, protos, 2, 0, 100, (220, 320))

    assert found == len(fish) == 1
    want = np.zeros((22, 22), dtype=np.uint8)
    want[10:20, :20] = 255
    np.testing.assert_array_equal(fish[0]["mask"], want)


def test_decode_keeps_scores_at_the_default_confidence():
    predictions, protos = model_outputs([
        (50, 50, 40, 40, 0.95, 1),
        (150, 50, 40, 40, 0.449, 1),
        (250, 50, 40, 40, 0.45, 1),
    ])
    fish, found = decode_seg(predictions, protos, 1, 0, 0, (640, 640))
    assert found == 2
    assert [item["box"][0] for item in fish] == [30, 230]
    assert [item["seg_conf"] for item in fish] == pytest.approx([0.95, 0.45])


def test_decode_suppresses_overlaps_at_the_default_nms_iou():
    predictions, protos = model_outputs([
        (50, 50, 20, 20, 0.95, 1),
        (50, 50, 11, 20, 0.9, 1),  # Nested box with IoU 0.55.
        (50, 50, 10, 20, 0.85, 1),  # Nested box with IoU 0.50.
    ])
    fish, found = decode_seg(predictions, protos, 1, 0, 0, (640, 640))
    assert found == 2
    assert [item["seg_conf"] for item in fish] == pytest.approx([0.95, 0.85])


def test_decode_filters_merged_wrap_before_counting_and_capping_at_fifty():
    small_fish = [
        (20 + i * 20, 20 + row * 20, 12, 12, 0.70 + (row * 10 + i) * 0.004, 1)
        for row in range(6) for i in range(10)
    ]
    predictions, protos = model_outputs([(110, 65, 220, 130, 0.99, 1), *small_fish])
    fish, found = decode_seg(predictions, protos, 1, 0, 0, (640, 640))
    assert found == 60
    assert len(fish) == 50
    assert fish[0]["seg_conf"] == pytest.approx(0.936)
    assert fish[-1]["seg_conf"] == pytest.approx(0.74)


@pytest.mark.parametrize(("width", "foreground_width", "has_neighbor", "keep_closeup"), [
    pytest.param(80, 32, True, False, id="hollow-wrap"),
    pytest.param(80, 36, True, True, id="exactly-45-percent-fill"),
    pytest.param(70, 32, True, True, id="exactly-35-percent-area"),
    pytest.param(80, 32, False, True, id="single-after-nms"),
])
def test_decode_applies_hollow_wrap_guard_to_post_nms_masks(width, foreground_width, has_neighbor, keep_closeup):
    # The second anchor is suppressed by NMS. The optional third anchor survives.
    anchors = [(width / 2, 25, width, 50, 0.95, 1), (width / 2, 25, width, 50, 0.90, 1)]
    if has_neighbor:
        anchors.append((90, 65, 10, 10, 0.85, 0))
    predictions, protos = model_outputs(anchors)
    protos[0, 0, :, foreground_width // 4:] = -1
    protos[0, 1] = 1
    predictions[0, 6, 2] = 1

    fish, found = decode_seg(predictions, protos, 1, 0, 0, (100, 100))

    expected = ([[0, 0, width, 50]] if keep_closeup else []) + ([[85, 60, 95, 70]] if has_neighbor else [])
    assert found == len(expected)
    assert [item["box"] for item in fish] == expected
    if keep_closeup:
        assert np.count_nonzero(fish[0]["mask"]) == foreground_width * 50


def test_decode_drops_zero_and_negative_logit_masks_without_changing_pre_cap_count():
    predictions, protos = model_outputs([
        (30, 30, 20, 20, 0.95, 0),
        (70, 30, 20, 20, 0.9, -1),
        (110, 30, 20, 20, 0.85, 1),
    ])
    fish, found = decode_seg(predictions, protos, 1, 0, 0, (640, 640))
    assert found == 3
    assert [item["box"] for item in fish] == [[100, 20, 120, 40]]
