from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import pytest

from tilapiers.vision.segmentation import Segmenter, filter_giant_blobs


def rectangular_polygon(box, foreground_width=None):
    left, top, right, bottom = box
    # OpenCV fills the last pixel of the polygon, while the box end is exclusive.
    last_x = right - 1 if foreground_width is None else left + foreground_width - 1
    return np.array([(left, top), (last_x, top), (last_x, bottom - 1), (left, bottom - 1)])


def predict_from_post_nms_boxes(boxes, polygons, img_hw):
    result = SimpleNamespace(
        boxes=SimpleNamespace(
            xyxy=Mock(**{"cpu.return_value.numpy.return_value": np.array(boxes, dtype=np.float32)}),
            conf=Mock(**{"cpu.return_value.numpy.return_value": np.linspace(0.99, 0.50, len(boxes))}),
        ),
        masks=SimpleNamespace(xy=polygons),
    )
    segmenter = Segmenter(None)
    segmenter.available = True
    segmenter._model = Mock()
    segmenter._model.predict.return_value = [result]
    return segmenter.predict(np.zeros((*img_hw, 3), dtype=np.uint8))


@pytest.fixture(params=["filter", "predict"])
def check_survivors(request):
    def check(boxes, img_hw, expected, foreground_width=None):
        if request.param == "filter":
            def mask_foreground(i):
                assert i == 0 and foreground_width is not None
                return foreground_width * (boxes[i][3] - boxes[i][1])

            assert filter_giant_blobs(boxes, img_hw, mask_foreground) == expected
        else:
            polygons = [rectangular_polygon(box) for box in boxes]
            if foreground_width is not None:
                polygons[0] = rectangular_polygon(boxes[0], foreground_width)

            fish, found = predict_from_post_nms_boxes(boxes, polygons, img_hw)

            assert found == len(expected)
            assert [item["box"] for item in fish] == [list(boxes[i]) for i in expected]
            if foreground_width is not None and 0 in expected:
                assert np.count_nonzero(fish[0]["mask"]) == foreground_width * (boxes[0][3] - boxes[0][1])

    return check


@pytest.mark.parametrize(("other_boxes", "expected"), [
    pytest.param([(15, 15, 25, 25), (52, 30, 62, 40)], [1, 2], id="exactly-80-percent"),
    pytest.param([(15, 15, 25, 25)], [0, 1], id="one-contained"),
    pytest.param([(15, 15, 25, 25), (53, 30, 63, 40)], [0, 1, 2], id="below-80-percent"),
    pytest.param([(15, 15, 25, 25), (12, 10, 62, 50)], [0, 1, 2], id="equal-area"),
])
def test_merged_wrap_uses_strictly_smaller_boxes(check_survivors, other_boxes, expected):
    check_survivors([(10, 10, 60, 50), *other_boxes], (100, 100), expected)


@pytest.mark.parametrize(("width", "foreground_width", "has_neighbor", "expected"), [
    pytest.param(80, 35, True, [1], id="below-45-percent"),
    pytest.param(80, 36, True, [0, 1], id="exactly-45-percent"),
    pytest.param(70, 30, True, [0, 1], id="exactly-35-percent-area"),
    pytest.param(80, 35, False, [0], id="single-close-up"),
])
def test_hollow_wrap_respects_boundaries_and_single_fish(check_survivors, width, foreground_width, has_neighbor, expected):
    boxes = [(0, 0, width, 50)]
    if has_neighbor:
        boxes.append((85, 60, 95, 70))
    check_survivors(boxes, (100, 100), expected, foreground_width)


def test_predict_filters_merged_wrap_before_count_and_cap():
    small_fish = [(x, y, x + 4, y + 4) for y in range(2, 56, 6) for x in range(2, 38, 6)]
    boxes = [(0, 0, 40, 56), *small_fish]
    polygons = [rectangular_polygon(box) for box in boxes]

    fish, found = predict_from_post_nms_boxes(boxes, polygons, (100, 100))

    assert found == 54
    assert len(fish) == 50
    assert [item["box"] for item in fish] == [list(box) for box in small_fish[:50]]
