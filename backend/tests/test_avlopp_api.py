"""Prefab Avlopp: tillverkarens parametrar syns bara för tillverkaren (krav 11.19), priset för alla."""
import math
import os
import tempfile
import uuid

_TMP = tempfile.mkdtemp(prefix="avlopp-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/a.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-avlopp-0123456789abcdef"

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import avlopp_api  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
app.include_router(avlopp_api.router)
client = TestClient(app)

P = {"paslag": 20, "svetspris": 25, "timkostnad": 500, "tg": 10}


def _user(role="member", email=None):
    with SessionLocal() as db:
        u = User(email=email or f"{uuid.uuid4().hex[:8]}@test.se", password_hash=hash_password("x" * 12), role=role)
        db.add(u); db.commit(); db.refresh(u)
        return {"Authorization": f"Bearer {create_token(u)}"}


def test_bara_tillverkaren_ser_och_andrar_parametrarna():
    admin = _user("admin")
    saljare = _user()
    tillv = _user(email="kalkyl@tillverkaren.test")
    assert client.get("/api/avlopp/behorighet", headers=saljare).json()["tillverkare"] is False
    assert client.put("/api/avlopp/tillverkare", json={"konton": ["@tillverkaren.test"]}, headers=saljare).status_code == 403
    assert client.put("/api/avlopp/tillverkare", json={"konton": ["@tillverkaren.test"]}, headers=admin).status_code == 200
    assert client.get("/api/avlopp/behorighet", headers=tillv).json()["tillverkare"] is True

    assert client.put("/api/avlopp/parametrar", json=P, headers=saljare).status_code == 403
    assert client.get("/api/avlopp/parametrar", headers=saljare).status_code == 403
    r = client.put("/api/avlopp/parametrar", json=P, headers=tillv)
    assert r.status_code == 200 and r.json()["parametrar"]["paslag"] == 20
    assert client.get("/api/avlopp/parametrar", headers=tillv).json()["parametrar"]["tg"] == 10


def test_saljaren_far_priset_men_inte_parametrarna():
    admin = _user("admin")
    client.put("/api/avlopp/parametrar", json=P, headers=admin)
    saljare = _user()
    r = client.post("/api/avlopp/pris", json={"rader": [{"nyckel": "typ1", "material": 600, "svetsar": 10}]},
                    headers=saljare)
    assert r.status_code == 200
    body = r.json()
    forvantat = math.ceil((600 + 600 * 0.20 + 10 * 25) / 0.9)
    assert body == {"priser": {"typ1": forvantat}}
    assert "paslag" not in r.text and "tg" not in r.text


def test_utan_parametrar_ges_inget_pris():
    with SessionLocal() as db:
        from app.db import ServiceSetting
        row = db.get(ServiceSetting, avlopp_api.PARAMETRAR)
        if row:
            db.delete(row); db.commit()
    r = client.post("/api/avlopp/pris", json={"rader": [{"nyckel": "x", "material": 1, "svetsar": 1}]}, headers=_user())
    assert r.status_code == 409


def test_startvarden_fran_miljon_skriver_inte_over(monkeypatch):
    from app import avlopp_api as A
    from app.db import ServiceSetting, SessionLocal
    with SessionLocal() as db:
        for k in (A.TILLVERKARE, A.PARAMETRAR):
            r = db.get(ServiceSetting, k)
            if r:
                db.delete(r)
        db.commit()
    monkeypatch.setenv("VVS_AVLOPP_TILLVERKARE", "@exempel.se, pelle@annat.se")
    monkeypatch.setenv("VVS_AVLOPP_PARAMETRAR", "paslag=10,svetspris=5,timkostnad=100,tg=20")
    A.seed_fran_miljon()
    with SessionLocal() as db:
        assert A._varde(db, A.TILLVERKARE)["konton"] == ["@exempel.se", "pelle@annat.se"]
        assert A.parametrar(db) == {"paslag": 10.0, "svetspris": 5.0, "timkostnad": 100.0, "tg": 20.0}
        A._spara(db, A.PARAMETRAR, {"paslag": 1, "svetspris": 1, "timkostnad": 1, "tg": 1}, "")
    A.seed_fran_miljon()                       # en omstart skriver inte över det som ändrats i portalen
    with SessionLocal() as db:
        assert A.parametrar(db)["paslag"] == 1.0
