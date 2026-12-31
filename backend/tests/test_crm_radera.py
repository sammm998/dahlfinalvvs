"""Ta bort en affär: ägaren tar bort sin tidiga affär, säljchefen vilken som helst, och det affären ägde följer med."""
import os
import tempfile
import uuid

_TMP = tempfile.mkdtemp(prefix="crm-radera-")
os.environ.setdefault("VVS_DATABASE_URL", f"sqlite:///{_TMP}/crm.db")
os.environ.setdefault("VVS_STORAGE_ROOT", os.path.join(_TMP, "storage"))
os.environ.setdefault("VVS_SECRET_KEY", "test-secret-for-crm-radera-0123456789abcdef")

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import crm_api  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.crm_models import CrmDeal, CrmEvent, CrmTask  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
app.include_router(crm_api.router)
client = TestClient(app)


def _user(role="member"):
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@example.com", password_hash=hash_password("x" * 12), role=role, name="Exempel")
        db.add(u); db.commit(); db.refresh(u)
        return u.id, {"Authorization": f"Bearer {create_token(u)}"}


def _deal(h):
    r = client.post("/api/crm/deals", json={"title": "Exempelaffär", "customer": "Exempel Rör & Värme " + uuid.uuid4().hex[:6],
                                            "value_sek": 1000, "heat": "kall"}, headers=h)
    assert r.status_code == 201, r.text
    d = r.json()["id"]
    assert client.post(f"/api/crm/deals/{d}/tasks", json={"title": "Ring kunden"}, headers=h).status_code == 201
    return d


def test_agaren_tar_bort_sin_tidiga_affar_med_allt_den_agde():
    _, h = _user()
    d = _deal(h)
    r = client.delete(f"/api/crm/deals/{d}", headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["rader"] >= 3
    with SessionLocal() as db:
        assert db.get(CrmDeal, d) is None
        assert db.query(CrmTask).filter(CrmTask.deal_id == d).count() == 0
        assert db.query(CrmEvent).filter(CrmEvent.deal_id == d).count() == 0
    assert client.get(f"/api/crm/deals/{d}", headers=h).status_code == 404


def test_en_affar_som_gatt_till_kunden_tar_bara_saljchefen_bort():
    _, h = _user()
    _, chef = _user("säljchef")
    d = _deal(h)
    assert client.patch(f"/api/crm/deals/{d}", json={"stage": "Offert skickad"}, headers=h).status_code == 200
    r = client.delete(f"/api/crm/deals/{d}", headers=h)
    assert r.status_code == 409 and "säljchef" in r.json()["detail"]
    assert client.delete(f"/api/crm/deals/{d}", headers=chef).status_code == 200


def test_ingen_annan_saljare_tar_bort_affaren():
    _, h = _user()
    _, annan = _user()
    d = _deal(h)
    assert client.delete(f"/api/crm/deals/{d}", headers=annan).status_code in (403, 404)
    with SessionLocal() as db:
        assert db.get(CrmDeal, d) is not None
