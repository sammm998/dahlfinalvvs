"""Det som skickas till kunden är låst (07.14, 01.08), och en väntande prisanpassning stoppar utskicket (07.10)."""
import os
import tempfile
import uuid

_TMP = tempfile.mkdtemp(prefix="crm-las-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/crm.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-lasning-0123456789abcdef"

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import crm_api, crm_fas1_api, crm_positioner, crm_prisanpassning, crm_service as svc  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.crm_models import CrmOfferVersion  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (crm_api.router, crm_fas1_api.router, crm_positioner.router, crm_prisanpassning.router):
    app.include_router(r)
client = TestClient(app)


def _h(role="member"):
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@las.test", password_hash=hash_password("x" * 12), role=role)
        db.add(u); db.commit(); db.refresh(u)
        return {"Authorization": f"Bearer {create_token(u)}"}


def _offert(h):
    d = client.post("/api/crm/deals", json={"title": "Lås", "customer": "Kund AB"}, headers=h).json()
    v = client.post(f"/api/crm/deals/{d['id']}/offers", json={"titel": "O", "kund": "Kund AB", "projekt": "P", "rader": [
        {"rsk": "1234567", "beskrivning": "Rör", "antal": 10, "enhet": "m", "inkop_sek": 100, "marginal_procent": 30,
         "key": "r"}]}, headers=h).json()
    return d, v


def test_hashen_galler_det_som_skickas_och_skickad_version_ar_last():
    h = _h()
    _, v = _offert(h)
    r = client.post(f"/api/crm/offers/{v['id']}/send", json={"giltig_till": "2027-03-31"}, headers=h)
    assert r.status_code == 200, r.text
    with SessionLocal() as db:
        ver = db.get(CrmOfferVersion, v["id"])
        assert ver.snapshot_json["giltig_till"] == "2027-03-31"
        assert ver.snapshot_sha256 == svc.sha256_of(ver.snapshot_json)
    om = client.post(f"/api/crm/offers/{v['id']}/send", json={"giltig_till": "2027-12-31"}, headers=h)
    assert om.status_code == 409
    alt = client.post(f"/api/crm/offers/{v['id']}/alternativ",
                      json={"alternativ_till": "1", "beskrivning": "Annat rör", "pris_sek": 900}, headers=h)
    assert alt.status_code == 409


def test_vantande_prisanpassning_stoppar_utskicket():
    h = _h()
    _, v = _offert(h)
    p = client.post(f"/api/crm/offers/{v['id']}/prisanpassning", json={"procent": 40, "motiv": "Konkurrens"}, headers=h)
    assert p.status_code == 201 and p.json()["status"] == "vantar", p.text
    r = client.post(f"/api/crm/offers/{v['id']}/send", json={}, headers=h)
    assert r.status_code == 409 and "prisanpassning" in r.json()["detail"]
