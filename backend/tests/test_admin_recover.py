import os
import tempfile

_TMP = tempfile.mkdtemp(prefix="adm-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/a.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-admin-recover-0123456789"

from app import admin_recover  # noqa: E402
from app.auth import hash_password  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)


def test_kontot_blir_admin_en_gang(monkeypatch):
    monkeypatch.setenv("VVS_ADMIN_RECOVER_EMAIL", "Agare@Exempel.se")
    assert admin_recover.run() == "saknas"
    with SessionLocal() as db:
        db.add(User(email="agare@exempel.se", password_hash=hash_password("x" * 12), role="member")); db.commit()
    assert admin_recover.run() == "klar"
    with SessionLocal() as db:
        u = db.query(User).filter(User.email == "agare@exempel.se").one()
        assert u.role == "admin"
        u.role = "member"; db.commit()           # en senare nedgradering ska stå sig
    assert admin_recover.run() == "redan gjort"
    with SessionLocal() as db:
        assert db.query(User).filter(User.email == "agare@exempel.se").one().role == "member"


def test_utan_variabel_gors_inget(monkeypatch):
    monkeypatch.delenv("VVS_ADMIN_RECOVER_EMAIL", raising=False)
    assert admin_recover.run() is None


def test_engangslank_for_nytt_losenord(monkeypatch, capsys):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app import admin_recover as R
    from app.auth import hash_password, verify_password
    from app.db import SessionLocal, User
    with SessionLocal() as db:
        u = db.query(User).filter(User.email == "glomt@exempel.se").first()
        if u is None:
            db.add(User(email="glomt@exempel.se", password_hash=hash_password("gammalt-losen-1"), role="admin"))
            db.commit()
    monkeypatch.setenv("VVS_PASSWORD_RESET_EMAIL", "glomt@exempel.se")
    token = R.skapa_aterstallning()
    assert token and token in capsys.readouterr().out
    app = FastAPI(); app.include_router(R.router); c = TestClient(app)
    assert c.get("/api/auth/nytt-losenord?nyckel=fel").status_code == 410
    assert c.get(f"/api/auth/nytt-losenord?nyckel={token}").status_code == 200
    assert c.post("/api/auth/nytt-losenord", data={"nyckel": token, "losenord": "kort", "igen": "kort"}).status_code == 400
    r = c.post("/api/auth/nytt-losenord", data={"nyckel": token, "losenord": "ett-nytt-losen-2027", "igen": "ett-nytt-losen-2027"})
    assert r.status_code == 200
    with SessionLocal() as db:
        assert verify_password("ett-nytt-losen-2027", db.query(User).filter(User.email == "glomt@exempel.se").one().password_hash)
    # engångs
    assert c.post("/api/auth/nytt-losenord", data={"nyckel": token, "losenord": "x" * 12, "igen": "x" * 12}).status_code == 410
