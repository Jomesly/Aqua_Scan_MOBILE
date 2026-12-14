import ast
import re
import shlex

import cv2
import numpy as np
import pytest

import postprocess
from test_pipeline import TRAIN_NOTEBOOK_PATH, notebook_assignments, notebook_code_cells


@pytest.fixture
def noise_image():
    return np.random.default_rng(37).integers(0, 256, (80, 120, 3), dtype=np.uint8)


def write_sample(split_dir, image, label=None, name="fish.jpg"):
    image_path = split_dir / "images" / name
    label_path = split_dir / "labels" / f"{image_path.stem}.txt"
    image_path.parent.mkdir(parents=True, exist_ok=True)
    assert cv2.imwrite(str(image_path), image)
    if label is not None:
        label_path.parent.mkdir(parents=True, exist_ok=True)
        label_path.write_text(label + "\n", encoding="utf-8")
    return image_path, label_path


@pytest.mark.parametrize("ksize", [30, 31])
def test_blur_outside_polygons_preserves_inside_pixels(noise_image, ksize):
    polygon = np.array([[35, 20], [85, 20], [85, 60], [35, 60]])
    interior = np.zeros(noise_image.shape[:2], dtype=bool)
    interior[20:61, 35:86] = True
    original = noise_image.copy()

    blurred = postprocess.blur_outside_polygons(noise_image, [polygon], ksize=ksize)

    np.testing.assert_array_equal(blurred[interior], original[interior])
    np.testing.assert_array_equal(noise_image, original)
    assert np.any(blurred[~interior] != original[~interior])
    # This background strip is far enough from the mask boundary for the Laplacian.
    original_edges = cv2.Laplacian(original[:, :30], cv2.CV_64F)
    blurred_edges = cv2.Laplacian(blurred[:, :30], cv2.CV_64F)
    assert blurred_edges.var() < original_edges.var()


def test_blur_outside_polygons_leaves_empty_mask_unchanged(noise_image):
    original = noise_image.copy()

    np.testing.assert_array_equal(postprocess.blur_outside_polygons(noise_image, []), original)


def test_polygons_from_labels_converts_boxes_and_polygons_to_pixels():
    labels = ["0 0.5 0.5 0.5 0.5", "1 0.25 0.25 0.75 0.25 0.5 0.75", "invalid"]

    box, polygon = postprocess.polygons_from_labels(labels, width=100, height=80)

    np.testing.assert_array_equal(box, [[25, 20], [75, 20], [75, 60], [25, 60]])
    np.testing.assert_array_equal(polygon, [[25, 20], [75, 20], [50, 60]])


def test_blur_dataset_updates_all_splits_once_and_skips_unlabeled(tmp_path, noise_image):
    polygon = "1 0.25 0.25 0.75 0.25 0.75 0.75 0.25 0.75"
    labeled = [write_sample(tmp_path / split, noise_image, polygon, "labeled.png") for split in ("train", "valid", "test")]
    unlabeled, _ = write_sample(tmp_path / "train", noise_image, name="no_label.png")
    empty, _ = write_sample(tmp_path / "test", noise_image, "", "empty_label.png")
    originals = {path: path.read_bytes() for path in (unlabeled, empty)}

    assert postprocess.blur_dataset(tmp_path) == {"blurred": 3, "skipped_unlabeled": 2, "skipped_already_done": 0}
    for image_path, label_path in labeled:
        blurred = cv2.imread(str(image_path))
        np.testing.assert_array_equal(blurred[20:61, 30:91], noise_image[20:61, 30:91])
        assert np.any(blurred[:, :25] != noise_image[:, :25])
        assert label_path.read_text(encoding="utf-8") == polygon + "\n"
    assert all(path.read_bytes() == before for path, before in originals.items())
    after_first_run = {path: path.read_bytes() for path, _ in labeled}

    assert postprocess.blur_dataset(tmp_path) == {"blurred": 0, "skipped_unlabeled": 0, "skipped_already_done": 5}
    assert all(path.read_bytes() == before for path, before in (after_first_run | originals).items())


@pytest.mark.parametrize(
    ("angle", "point", "polygon"),
    [
        (90, (0.7, 0.2), [(0.7, 0.2), (0.6, 0.7), (0.2, 0.4)]),
        (180, (0.8, 0.7), [(0.8, 0.7), (0.3, 0.6), (0.6, 0.2)]),
        (270, (0.3, 0.8), [(0.3, 0.8), (0.4, 0.3), (0.8, 0.6)]),
    ],
)
def test_rotate_label_line_rotates_every_polygon_vertex_clockwise(angle, point, polygon):
    assert postprocess.rotate_point(0.2, 0.3, angle) == pytest.approx(point)
    rotated = postprocess.rotate_label_line("1 0.2 0.3 0.7 0.4 0.4 0.8", angle)
    class_id, *coords = rotated.split()

    assert class_id == "1"
    np.testing.assert_allclose(np.array(coords, dtype=float).reshape(-1, 2), polygon, atol=1e-6)


@pytest.mark.parametrize(
    ("label", "vertices"),
    [
        ("0 0.3 0.35 0.3 0.3", [[18, 16], [54, 16], [54, 40], [18, 40]]),
        ("1 0.15 0.2 0.45 0.225 0.25 0.5", [[18, 16], [54, 18], [30, 40]]),
    ],
    ids=["box", "polygon"],
)
def test_augment_rotations_aligns_images_and_labels(tmp_path, label, vertices):
    image = np.zeros((80, 120, 3), dtype=np.uint8)
    cv2.fillPoly(image, [np.array(vertices, dtype=np.int32)], (255, 255, 255))
    train = tmp_path / "train"
    source_path, source_label = write_sample(train, image, label)
    for split in ("valid", "test"):
        write_sample(tmp_path / split, image, label)
    untouched = {path: path.read_bytes() for path in tmp_path.rglob("*") if path.is_file()}

    assert postprocess.augment_rotations(train) == 3

    rotations = {90: cv2.ROTATE_90_CLOCKWISE, 180: cv2.ROTATE_180, 270: cv2.ROTATE_90_COUNTERCLOCKWISE}
    source = cv2.imread(str(source_path))
    for angle, rotate_code in rotations.items():
        rotated_path = source_path.with_stem(f"fish_rot{angle}")
        rotated_label = source_label.with_stem(f"fish_rot{angle}").read_text(encoding="utf-8").strip()
        assert rotated_label.split()[0] == label.split()[0]
        assert len(rotated_label.split()) == len(label.split())
        rotated = cv2.imread(str(rotated_path))
        assert rotated is not None
        bright = rotated[:, :, 0] > 128
        np.testing.assert_array_equal(bright, cv2.rotate(source, rotate_code)[:, :, 0] > 128)
        ys, xs = np.where(bright)
        height, width = bright.shape
        (points,) = postprocess.polygons_from_labels([rotated_label], width, height)
        np.testing.assert_allclose(
            [*points.min(axis=0), *points.max(axis=0)], [xs.min(), ys.min(), xs.max(), ys.max()], atol=1.01,
        )

    assert postprocess.augment_rotations(train) == 0
    assert {path.stem for path in source_path.parent.iterdir()} == {"fish", "fish_rot90", "fish_rot180", "fish_rot270"}
    assert {path.stem for path in source_label.parent.iterdir()} == {"fish", "fish_rot90", "fish_rot180", "fish_rot270"}
    for split in ("valid", "test"):
        assert {path for path in (tmp_path / split).rglob("*") if path.is_file()} == {
            path for path in untouched if path.is_relative_to(tmp_path / split)
        }
    assert all(path.read_bytes() == before for path, before in untouched.items())


def test_draw_yolo_labels_draws_box_and_polygon_without_changing_input():
    image = np.zeros((100, 160, 3), dtype=np.uint8)
    labels = ["0 0.25 0.5 0.25 0.4", "1 0.625 0.3 0.875 0.3 0.75 0.7"]

    drawn = postprocess.draw_yolo_labels(image, labels, {0: "fish", 1: "lesion"})

    assert not image.any()
    assert drawn[70, 40].any()  # bottom edge of the box
    assert drawn[30, 120].any()  # top edge of the triangle
    assert not drawn[90, 80].any()


DETECTION = (0, 0.8, 10.0, 20.0, 40.0, 50.0)
OTHER_DETECTION = (1, 0.7, 60.0, 65.0, 80.0, 85.0)


@pytest.mark.parametrize(
    ("first", "second", "match"),
    [
        ([], [], True),
        ([DETECTION], [], False),
        ([DETECTION, OTHER_DETECTION], [OTHER_DETECTION, DETECTION], True),
        ([DETECTION], [(0, 0.77, 13.0, 18.0, 41.0, 50.0)], True),
        ([DETECTION], [(1, 0.8, 10.0, 20.0, 40.0, 50.0)], False),
        ([DETECTION], [(0, 0.73, 10.0, 20.0, 40.0, 50.0)], False),
        ([DETECTION], [(0, 0.8, 14.0, 20.0, 40.0, 50.0)], False),
    ],
    ids=["empty", "count", "reordered", "within-tolerance", "class", "confidence", "coordinates"],
)
def test_detections_match(first, second, match):
    assert postprocess.detections_match(first, second) is match


def test_detections_match_allows_confidence_order_to_change_within_tolerance():
    first = [DETECTION, (1, 0.79, 60.0, 65.0, 80.0, 85.0)]
    second = [(0, 0.79, 10.0, 20.0, 40.0, 50.0), (1, 0.8, 60.0, 65.0, 80.0, 85.0)]

    assert postprocess.detections_match(first, second)


def cell_calls(source, function_name):
    return [
        node for node in ast.walk(ast.parse(source))
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == function_name
    ]


def test_training_notebook_has_five_ordered_cells_with_expected_configuration():
    code = notebook_code_cells(TRAIN_NOTEBOOK_PATH)
    installed = set()
    for line in code[0].splitlines():
        if line.lstrip().startswith("!pip install "):
            installed.update(shlex.split(line, comments=True)[2:])
    assert {"ultralytics", "roboflow", "onnx", "onnxruntime"} <= installed

    config = notebook_assignments(code[1])
    expected = {
        "ROBOFLOW_WORKSPACE": "aquascanbatch",
        "ROBOFLOW_PROJECT": "aqua-scan-batch",
        "ROBOFLOW_VERSION": 1,
        "TASK_TYPE": "segment",
        "EPOCHS": 100,
        "IMGSZ": 640,
    }
    assert {name: ast.literal_eval(config[name]) for name in expected} == expected
    base_model = config["BASE_MODEL"]
    assert isinstance(base_model, ast.IfExp)
    assert ast.unparse(base_model.test) == "TASK_TYPE == 'segment'"
    assert ast.literal_eval(base_model.body) == "yolo11s-seg.pt"
    assert ast.literal_eval(base_model.orelse) == "yolo11s.pt"
    assert re.search(r"\buserdata\.get\(\s*(['\"])ROBOFLOW_API_KEY\1\s*\)", code[1])

    (blur,) = cell_calls(code[2], "blur_dataset")
    assert len(blur.args) == 1 and ast.unparse(blur.args[0]) == "root"
    assert all(keyword.arg not in (None, "splits") for keyword in blur.keywords)
    (augment,) = cell_calls(code[2], "augment_rotations")
    assert len(augment.args) == 1 and ast.unparse(augment.args[0]) == "root / 'train'"
    (export,) = cell_calls(code[4], "export")
    assert any(keyword.arg == "opset" and ast.literal_eval(keyword.value) == 17 for keyword in export.keywords)
