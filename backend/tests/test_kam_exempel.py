"""KAM-exemplet: en förhandling med påhittat underlag läggs in en gång per användare och går att räkna på."""
import os
import tempfile
import uuid

_TMP = tempfile.mkdtemp(prefix="kam-ex-")
os.environ.setdefault("VVS_DATABASE_URL", f"sqlite:///{_TMP}/kam.db")
os.environ.setdefault("VVS_STORAGE_ROOT", os.path.join(_TMP, "storage"))
os.environ.setdefault("VVS_SECRET_KEY", "test-secret-for-kam-exempel-only-0123456789abcdef")

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import kam_exempel, kam_negotiation  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (kam_negotiation.router, kam_exempel.router):
    app.include_router(r)
client = TestClient(app)


def _h():
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@kam.test", password_hash=hash_password("x" * 12), role="member", name="KAM")
        db.add(u); db.commit(); db.refresh(u)
        return {"Authorization": f"Bearer {create_token(u)}"}


def test_underlaget_ar_detsamma_varje_gang():
    assert kam_exempel.underlag() == kam_exempel.underlag()


def test_exemplet_laggs_in_en_gang_och_har_data():
    h = _h()
    assert client.get("/api/kam/exempel", headers=h).json()["finns"] is False
    r = client.post("/api/kam/exempel", headers=h).json()
    nid = r["id"]
    assert r["redan"] is False
    assert client.post("/api/kam/exempel", headers=h).json() == {"id": nid, "redan": True}
    n = client.get(f"/api/kam/negotiations/{nid}", headers=h).json()
    assert n["customer"] == "Exempel Rör & Värme AB" and n["job"]["state"] == "done"
    assert n["totals"]["kund"]["nn_nu"] > 0 and n["n_adjusted"] == 3
    st = n["data_status"]
    assert st["with_pg"] and st["with_brutto_ny"] and st["rabattbrev"] and st["baskets"]["kund"] and st["baskets"]["riks"]
    g = client.get(f"/api/kam/negotiations/{nid}/groups", headers=h).json()
    assert len(g["groups"]) == 14 and g["supplier_info"] and g["segments"]
    justerad = next(x for x in g["groups"] if x["kg"] == "XV1010")
    assert justerad["rab_ny"] == justerad["rab_nu"] - 2.0
    assert client.get(f"/api/kam/negotiations/{nid}/insights", headers=h).status_code == 200
    assert client.get(f"/api/kam/negotiations/{nid}/presentation", headers=h).status_code == 200
    # en annan användare får sitt eget exempel
    assert client.post("/api/kam/exempel", headers=_h()).json()["id"] != nid
    assert client.delete("/api/kam/exempel", headers=h).json()["fanns"] is True
    assert client.get(f"/api/kam/negotiations/{nid}", headers=h).status_code == 404
