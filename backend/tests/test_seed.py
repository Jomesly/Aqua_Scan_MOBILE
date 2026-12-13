from fakes import FakeScreener

from tilapiers.auth import verify_password
from tilapiers.db import Database
from tilapiers.seed import seed_base
from tilapiers.services import Services


def test_demo_seed_statuses(settings):
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    svc = Services(Database(settings.db_path), settings, FakeScreener(), None)
    seed_base(svc, demo=True)
    d = {p["pond"]["name"]: p["latest"] for p in svc.dashboard()["ponds"]}
    p1, p2 = d["Pond 1 - Earthen (demo)"], d["Pond 2 - Earthen (demo)"]
    assert (p1["health"], p1["readiness"]) == ("Normal", "Ready")
    assert p2["readiness"] == "Approaching"
    assert p2["health"] == "Refer to technician"
    assert svc.weight_model_info()["active"]["kind"] == "ols"
    assert svc.pond_overview(svc.list_ponds()[0]["id"])["growth"]["method"] == "polynomial"
    ev = svc.evaluation()
    assert ev["health"]["n"] >= 5 and ev["readiness"]["n"] >= 5


def test_non_demo_seed_creates_operator_only(settings, monkeypatch):
    monkeypatch.setenv("TILAPIERS_OPERATOR_PASSWORD", "configured-operator-password")
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    svc = Services(Database(settings.db_path), settings, FakeScreener(), None)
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
    svc = Services(Database(settings.db_path), settings, FakeScreener(), None)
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
