import csv
import io
import sqlite3
import zipfile
from contextlib import closing

import cv2
import pytest
from fakes import FakeScreener
from fastapi.testclient import TestClient
from itsdangerous import URLSafeTimedSerializer
from synth import fish_photo

from tilapiers.auth import COOKIE, hash_password
from tilapiers.main import create_app
from tilapiers.seed import seed_base


@pytest.fixture
def app_client(settings, monkeypatch):
    monkeypatch.setenv("TILAPIERS_OPERATOR_PASSWORD", "operator123")
    app = create_app(settings, screener=FakeScreener("Skin erosion", 0.8))
    with TestClient(app) as c:
        yield c


def login(c, user="operator", pw="operator123"):
    r = c.post("/api/auth/login", json={"username": user, "password": pw})
    assert r.status_code == 200, r.text
    return r.json()


def test_operator_login_and_me_has_no_role(settings):
    settings.demo = True
    with TestClient(create_app(settings, screener=FakeScreener())) as client:
        system = client.get("/api/system")
        assert system.status_code == 200
        assert "segmentation" not in system.json()
        assert system.json()["demo_accounts"] == [{"username": "operator", "password": "operator123"}]
        user = login(client)
        assert user["username"] == "operator"
        assert user["full_name"] == "Operator"
        assert "role" not in user
        assert "pw_hash" not in user
        me = client.get("/api/auth/me")
        assert me.status_code == 200
        assert me.json() == user
        profile = client.patch("/api/profile", json={"full_name": "Pond Operator"})
        assert profile.status_code == 200
        assert profile.json() == {**user, "full_name": "Pond Operator"}
        dashboard = client.get("/api/dashboard")
        assert dashboard.status_code == 200
        assert "review_count" not in dashboard.json()


def test_bad_login_rejected(app_client):
    r = app_client.post("/api/auth/login", json={"username": "operator", "password": "nope"})
    assert r.status_code == 401


def test_anonymous_gets_401(app_client):
    assert app_client.get("/api/ponds").status_code == 401


@pytest.mark.parametrize(("method", "path", "kwargs"), [
    ("PUT", "/api/thresholds", {"json": {"values": {"target_weight_g": 350}}}),
    ("POST", "/api/restore", {"files": {"file": ("b.zip", b"backup", "application/zip")}}),
    ("PUT", "/api/content/faqs", {"json": {"title": "FAQ", "body_md": "Updated FAQ"}}),
    ("POST", "/api/ponds", {"json": {"name": "Protected pond"}}),
    ("POST", "/api/weight-model/reset", {}),
])
def test_unauthenticated_mutations_401(app_client, method, path, kwargs):
    response = app_client.request(method, path, **kwargs)
    assert response.status_code == 401, response.text


def test_anonymous_logout_is_idempotent(app_client):
    operator = login(app_client)
    token = app_client.cookies[COOKIE]
    with closing(TestClient(app_client.app)) as anonymous:
        for _ in range(2):
            response = anonymous.post("/api/auth/logout")
            assert response.status_code == 200, response.text
            assert response.json() == {"ok": True}
    app_client.cookies.clear()
    response = app_client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 200, response.text
    assert response.json() == operator


def test_operator_never_gets_403(app_client):
    login(app_client)
    pond = app_client.post("/api/ponds", json={"name": "Operator pond"})
    assert pond.status_code == 201, pond.text
    pond_id = pond.json()["id"]
    round_response = app_client.post("/api/rounds", json={"pond_id": pond_id})
    assert round_response.status_code == 201, round_response.text
    round_id = round_response.json()["id"]
    fish = app_client.post(f"/api/rounds/{round_id}/fish", json={})
    assert fish.status_code == 201, fish.text
    fish_id = fish.json()["id"]
    draft = app_client.post("/api/rounds", json={"pond_id": pond_id})
    assert draft.status_code == 201, draft.text
    draft_id = draft.json()["id"]
    draft_fish = app_client.post(f"/api/rounds/{draft_id}/fish", json={})
    assert draft_fish.status_code == 201, draft_fish.text
    draft_fish_id = draft_fish.json()["id"]
    jpg = cv2.imencode(".jpg", fish_photo())[1].tobytes()
    backup = app_client.get("/api/backup")
    assert backup.status_code == 200
    for method, path, kwargs, expected in [
        ("PATCH", f"/api/ponds/{pond_id}", {"json": {"name": "Renamed"}}, 200),
        ("PATCH", f"/api/rounds/{round_id}", {"json": {"notes": "Checked"}}, 200),
        ("PATCH", f"/api/fish/{fish_id}", {"json": {"scale_weight_g": 120}}, 200),
        ("POST", f"/api/fish/{fish_id}/photos/A", {"files": {"file": ("a.jpg", jpg, "image/jpeg")}}, 200),
        ("POST", f"/api/rounds/{round_id}/complete", {}, 200),
        ("POST", f"/api/fish/{fish_id}/review", {"json": {"signs": "erosion"}}, 200),
        ("POST", f"/api/rounds/{round_id}/assessment", {"json": {"tech_readiness": "Not Ready"}}, 200),
        ("PUT", "/api/thresholds", {"json": {"values": {"target_weight_g": 350}}}, 200),
        ("POST", "/api/weight-model/fit", {"json": {}}, 400),
        ("POST", "/api/weight-model/reset", {}, 200),
        ("GET", "/api/evaluation", {}, 200),
        ("GET", "/api/export/fish.csv", {}, 200),
        ("GET", "/api/export/rounds.csv", {}, 200),
        ("PUT", "/api/content/faqs", {"json": {"title": "FAQ", "body_md": "Updated FAQ"}}, 200),
        ("DELETE", f"/api/fish/{draft_fish_id}", {}, 204),
        ("DELETE", f"/api/rounds/{draft_id}", {}, 204),
        ("POST", "/api/restore", {"files": {"file": ("b.zip", backup.content, "application/zip")}}, 200),
    ]:
        response = app_client.request(method, path, **kwargs)
        assert response.status_code == expected, (method, path, response.status_code, response.text)


@pytest.mark.parametrize(("method", "path"), [
    ("GET", "/api/users"),
    ("POST", "/api/users"),
    ("PATCH", "/api/users/1"),
    ("GET", "/api/review/queue"),
])
def test_user_and_review_queue_routes_gone(app_client, method, path):
    login(app_client)
    response = app_client.request(method, path, json={} if method != "GET" else None)
    assert response.status_code in (404, 405), response.text


def test_operator_creates_pond(app_client):
    login(app_client)
    response = app_client.post("/api/ponds", json={"name": "New pond", "stocked_count": 100})
    assert response.status_code == 201, response.text
    pond = response.json()
    assert (pond["name"], pond["stocked_count"]) == ("New pond", 100)
    assert app_client.get("/api/ponds").json() == [pond]


@pytest.mark.parametrize("credentials", ["cookie", "bearer"])
def test_logout_revokes_token(app_client, credentials):
    login(app_client)
    token = app_client.cookies[COOKIE]
    assert app_client.post("/api/auth/logout").status_code == 200
    assert COOKIE not in app_client.cookies
    if credentials == "cookie":
        app_client.cookies.set(COOKIE, token)
    else:
        app_client.headers["Authorization"] = f"Bearer {token}"
    assert app_client.get("/api/auth/me").status_code == 401


@pytest.mark.parametrize("credentials", ["cookie", "bearer"])
def test_password_change_revokes_token(app_client, credentials):
    login(app_client)
    token = app_client.cookies[COOKIE]
    response = app_client.post("/api/profile/password", json={
        "current_password": "operator123", "new_password": "new-operator-password",
    })
    assert response.status_code == 200, response.text
    assert COOKIE not in app_client.cookies
    if credentials == "cookie":
        app_client.cookies.set(COOKIE, token)
    else:
        app_client.headers["Authorization"] = f"Bearer {token}"
    assert app_client.get("/api/auth/me").status_code == 401
    app_client.cookies.clear()
    app_client.headers.pop("Authorization", None)
    assert login(app_client, pw="new-operator-password")["username"] == "operator"


def test_token_without_epoch_401(app_client, settings):
    user = login(app_client)
    token = app_client.cookies[COOKIE]
    serializer = URLSafeTimedSerializer(settings.secret_key, salt="tilapiers-session")
    legacy_token = serializer.dumps({"uid": user["id"]})
    app_client.cookies.clear()
    assert app_client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"}).json() == user
    assert app_client.get("/api/auth/me", headers={"Authorization": f"Bearer {legacy_token}"}).status_code == 401


def test_deactivated_user_token_401(app_client):
    svc = app_client.app.state.services
    svc.create_user({"username": "caretaker", "password": "legacy-password"})
    login(app_client, "caretaker", "legacy-password")
    assert app_client.get("/api/auth/me").status_code == 200
    seed_base(svc, demo=True)
    assert app_client.get("/api/auth/me").status_code == 401


def test_export_fish_csv_round_filter(app_client):
    login(app_client)
    pond = app_client.post("/api/ponds", json={"name": "QA pond"}).json()
    for code in ("First fish", "Second fish"):
        round_response = app_client.post("/api/rounds", json={"pond_id": pond["id"]})
        assert round_response.status_code == 201
        round_id = round_response.json()["id"]
        fish_response = app_client.post(f"/api/rounds/{round_id}/fish", json={"code": code})
        assert fish_response.status_code == 201
    path = "/api/export/fish.csv"
    unfiltered = app_client.get(path)
    assert unfiltered.status_code == 200
    assert [row["code"] for row in csv.DictReader(io.StringIO(unfiltered.text))] == ["First fish", "Second fish"]
    filtered = app_client.get(path, params={"round_id": round_id})
    assert filtered.status_code == 200
    assert [(row["round_id"], row["code"]) for row in csv.DictReader(io.StringIO(filtered.text))] == [
        (str(round_id), "Second fish")
    ]
    assert app_client.get(path, params={"round_id": "invalid"}).status_code in (400, 422)


def test_full_round_flow(app_client):
    login(app_client)
    pond = app_client.post("/api/ponds", json={"name": "Pond A", "stocked_count": 500}).json()
    response = app_client.post("/api/rounds", json={
        "pond_id": pond["id"], "days_of_culture": 90, "board_mode": True,
    })
    assert response.status_code == 201
    rnd = response.json()
    assert rnd["board_mode"] is False
    db = app_client.app.state.services.db
    assert db.one("SELECT board_mode FROM rounds WHERE id = ?", (rnd["id"],)) == {"board_mode": 0}
    patched = app_client.patch(f"/api/rounds/{rnd['id']}", json={"board_mode": True, "notes": "Checked"})
    assert patched.status_code == 200 and patched.json()["board_mode"] is False
    fish = app_client.post(f"/api/rounds/{rnd['id']}/fish", json={}).json()
    jpg = cv2.imencode(".jpg", fish_photo())[1].tobytes()
    r = app_client.post(f"/api/fish/{fish['id']}/photos/A", files={"file": ("a.jpg", jpg, "image/jpeg")})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["photo"]["ok"] and body["fish"]["cls"] == "Skin erosion"
    assert app_client.get(body["photo"]["annotated_url"]).status_code == 200
    assert body["fish"]["k"] is None
    measured = app_client.patch(f"/api/fish/{fish['id']}", json={"scale_weight_g": 120, "ruler_length_cm": 20})
    assert measured.status_code == 200
    assert measured.json()["k"] == 1.5
    done = app_client.post(f"/api/rounds/{rnd['id']}/complete").json()
    assert done["status"] == "completed"
    assert done["assessment"]["summary"]["avg_weight_g"] == 120
    assert done["assessment"]["health"]["status"] == "Needs action"
    r = app_client.post(f"/api/fish/{fish['id']}/review", json={"signs": "erosion", "note": "eye cloudy"})
    assert r.status_code == 200
    assert r.json()["reviewed_by"] == "operator"
    r = app_client.post(f"/api/rounds/{rnd['id']}/assessment",
                        json={"tech_health": "Needs action", "tech_readiness": "Not Ready"})
    assert r.status_code == 200
    assert r.json()["tech_by"] == "operator"
    ev = app_client.get("/api/evaluation").json()
    assert ev["health"]["n"] == 1 and ev["health"]["accuracy"] == 1.0


@pytest.mark.parametrize("extension", ["png", "pdf"])
def test_board_downloads_are_gone(app_client, extension):
    login(app_client)
    assert app_client.get(f"/api/board.{extension}").status_code == 404


def with_legacy_users(backup, tmp_path):
    db_path = tmp_path / "tilapiers.db"
    with zipfile.ZipFile(io.BytesIO(backup)) as archive:
        db_path.write_bytes(archive.read("tilapiers.db"))
    with closing(sqlite3.connect(db_path)) as conn, conn:
        conn.executescript("""
            DROP TABLE users;
            CREATE TABLE users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE,
                full_name TEXT,
                role TEXT NOT NULL CHECK (role IN ('caretaker', 'technician', 'admin')),
                pw_hash TEXT NOT NULL,
                active INTEGER NOT NULL DEFAULT 1,
                created_at REAL NOT NULL
            );
        """)
        conn.executemany(
            "INSERT INTO users (username, role, pw_hash, active, created_at) VALUES (?, ?, ?, 1, 0)",
            [(username, username, hash_password(f"{username}123"))
             for username in ("caretaker", "technician", "admin")],
        )
    legacy_backup = io.BytesIO()
    with zipfile.ZipFile(legacy_backup, "w") as archive:
        archive.write(db_path, "tilapiers.db")
    return legacy_backup.getvalue()


@pytest.mark.parametrize("legacy", [False, True], ids=["current", "legacy-demo"])
def test_backup_restore_round_trip(settings, monkeypatch, tmp_path, legacy):
    monkeypatch.setenv("TILAPIERS_OPERATOR_PASSWORD", "operator123")
    settings.demo = legacy
    with TestClient(create_app(settings, screener=FakeScreener())) as client:
        login(client)
        existing_names = [pond["name"] for pond in client.get("/api/ponds").json()]
        assert client.post("/api/ponds", json={"name": "Keep me"}).status_code == 201
        backup = client.get("/api/backup")
        assert backup.status_code == 200, backup.text
        blob = with_legacy_users(backup.content, tmp_path) if legacy else backup.content
        assert client.post("/api/ponds", json={"name": "After backup"}).status_code == 201
        response = client.post("/api/restore", files={"file": ("b.zip", blob, "application/zip")})
        assert response.status_code == 200, response.text

        if legacy:
            assert login(client)["username"] == "operator"
            admin = client.post("/api/auth/login", json={"username": "admin", "password": "admin123"})
            assert admin.status_code == 401, admin.text

        names = [pond["name"] for pond in client.get("/api/ponds").json()]
        assert names == sorted([*existing_names, "Keep me"])
