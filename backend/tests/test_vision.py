from synth import fish_photo

from tilapiers.vision import quality


def test_blurry_photo_fails_quality():
    q = quality.assess(fish_photo(blur=True))
    assert not q["ok"]
    assert any("blurry" in x.lower() for x in q["reasons"])


def test_sharp_photo_passes_quality():
    assert quality.assess(fish_photo())["ok"]
