"""Marker-free fish-shaped photos for exercising the vision pipeline."""

import cv2
import numpy as np


def fish_photo(*, blur=False, dark=False):
    rng = np.random.default_rng(0)
    image = rng.integers(140, 175, (640, 960, 3), dtype=np.uint8)
    cv2.ellipse(image, (440, 320), (205, 78), 0, 0, 360, (55, 95, 125), -1)
    tail = np.array([[615, 320], [755, 230], [740, 410]], dtype=np.int32)
    cv2.fillConvexPoly(image, tail, (55, 95, 125))
    cv2.circle(image, (285, 300), 12, (20, 20, 20), -1)
    if blur:
        image = cv2.GaussianBlur(image, (31, 31), 12)
    if dark:
        image = image // 5
    return image
