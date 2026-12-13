from tilapiers.rules import evaluation

LABELS = ["Normal", "Watch", "Needs action"]


def test_perfect_agreement_kappa_one():
    pairs = [("Normal", "Normal"), ("Watch", "Watch"), ("Needs action", "Needs action")]
    r = evaluation.agreement(pairs, LABELS)
    assert r["accuracy"] == 1.0 and r["kappa_w"] == 1.0


def test_neighbor_disagreement_gets_partial_credit():
    near = [("Normal", "Normal"), ("Watch", "Normal"), ("Needs action", "Needs action"), ("Watch", "Watch")]
    far = [("Normal", "Normal"), ("Needs action", "Normal"), ("Needs action", "Needs action"), ("Watch", "Watch")]
    assert evaluation.agreement(near, LABELS)["kappa_w"] > evaluation.agreement(far, LABELS)["kappa_w"]


def test_refer_recall():
    pairs = [("Needs action", "Needs action"), ("Normal", "Needs action"), ("Normal", "Normal")]
    assert evaluation.refer_recall(pairs) == 0.5


def test_error_stats():
    r = evaluation.error_stats([(10, 11), (20, 18)])
    assert r["n"] == 2 and r["mae"] == 1.5
