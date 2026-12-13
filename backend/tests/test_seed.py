from pathlib import Path

import pytest
from fakes import FakeScreener

from tilapiers.auth import verify_password
from tilapiers.db import Database
from tilapiers.seed import seed_base
from tilapiers.services import Services


def test_demo_seed_statuses(settings):
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    svc = Services(Database(settings.db_path), settings, FakeScreener())
    seed_base(svc, demo=True)
    d = {p["pond"]["name"]: p["latest"] for p in svc.dashboard()["ponds"]}
    p1, p2 = d["Pond 1 - Earthen (demo)"], d["Pond 2 - Earthen (demo)"]
    assert (p1["health"], p1["readiness"]) == ("Normal", "Ready")
    assert p2["readiness"] == "Approaching"
    assert p2["health"] == "Needs action"
    assert svc.weight_model_info()["active"]["kind"] == "power"
    demo_fish = svc.db.all("SELECT length_cm, area_cm2, est_weight_g, scale_weight_g, ruler_length_cm, k FROM fish")
    assert len(demo_fish) == 180
    for fish in demo_fish:
        assert fish["length_cm"] is fish["area_cm2"] is fish["est_weight_g"] is None
        assert fish["k"] == pytest.approx(100 * fish["scale_weight_g"] / fish["ruler_length_cm"] ** 3, abs=0.0005)
    assert svc.pond_overview(svc.list_ponds()[0]["id"])["growth"]["method"] == "polynomial"
    ev = svc.evaluation()
    assert ev["health"]["n"] >= 5 and ev["readiness"]["n"] >= 5


def test_non_demo_seed_creates_operator_only(settings, monkeypatch):
    monkeypatch.setenv("TILAPIERS_OPERATOR_PASSWORD", "configured-operator-password")
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    svc = Services(Database(settings.db_path), settings, FakeScreener())
    seed_base(svc, demo=False)
    users = svc.db.all("SELECT username, full_name, role, active, pw_hash FROM users")
    assert len(users) == 1
    user = users[0]
    assert (user["username"], user["full_name"], user["role"], user["active"]) == ("operator", "Operator", "operator", 1)
    assert user["pw_hash"].startswith("pbkdf2_sha256$")
    assert verify_password("configured-operator-password", user["pw_hash"])
    assert svc.list_ponds() == []
    assert svc.get_content("faqs")["title"]


def test_demo_deactivates_legacy_accounts(settings):
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    svc = Services(Database(settings.db_path), settings, FakeScreener())
    legacy = [
        svc.create_user({"username": username, "password": f"{username}123"})
        for username in ("caretaker", "technician", "admin")
    ]
    before = svc.db.all("SELECT * FROM users ORDER BY id")
    seed_base(svc, demo=False)
    assert [svc.db.one("SELECT * FROM users WHERE id = ?", (user["id"],)) for user in legacy] == before
    assert svc.authenticate("caretaker", "caretaker123")["username"] == "caretaker"

    seed_base(svc, demo=True)
    assert [svc.db.one("SELECT * FROM users WHERE id = ?", (user["id"],)) for user in legacy] == [
        {**row, "active": 0} for row in before
    ]
    for user in legacy:
        assert svc.authenticate(user["username"], f"{user['username']}123") is None
    assert svc.db.all("SELECT username FROM users WHERE active = 1") == [{"username": "operator"}]


LEGACY_SEED_DIR = Path(__file__).parent / "legacy_seed"  # copies seeded by 55a0a16 (sampling board era)


def _legacy(name):
    return (LEGACY_SEED_DIR / name).read_text(encoding="utf-8").replace("\r\n", "\n")


@pytest.mark.parametrize("origin", ["server", "offline"])
def test_seed_replaces_unedited_legacy_help_and_keeps_edited_content(settings, origin):
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    svc = Services(Database(settings.db_path), settings, FakeScreener())
    seed_base(svc)
    originals = {key: svc.get_content(key) for key in ("faqs", "about")}
    svc.set_content("faqs", "Legacy FAQ", _legacy(f"{origin}_faqs.md"))
    svc.set_content("about", "Legacy about", _legacy(f"{origin}_about.md"))
    svc.set_content("field-notes", "My field notes", "Refer to technician if the checks confirm it.")
    svc.db.migrate_legacy()
    seed_base(svc)
    for key, expected in originals.items():
        restored = svc.get_content(key)
        assert (restored["title"], restored["body_md"]) == (expected["title"], expected["body_md"])
    edited = svc.get_content("field-notes")
    assert (edited["title"], edited["body_md"]) == ("My field notes", "Needs action if the checks confirm it.")
    svc.set_content("faqs", "Edited FAQ", "Refer to technician if the checks confirm it.")
    svc.db.migrate_legacy()
    seed_base(svc)
    edited_faq = svc.get_content("faqs")
    assert (edited_faq["title"], edited_faq["body_md"]) == ("Edited FAQ", "Needs action if the checks confirm it.")
    # An edited legacy page that still mentions the board is the operator's text: keep it, only swap the label.
    edited_legacy = _legacy(f"{origin}_faqs.md") + "\n\nOur pond 3 notes."
    svc.set_content("faqs", "Our FAQ", edited_legacy)
    svc.db.migrate_legacy()
    seed_base(svc)
    kept = svc.get_content("faqs")
    assert (kept["title"], kept["body_md"]) == ("Our FAQ", edited_legacy.replace("Refer to technician", "Needs action"))
