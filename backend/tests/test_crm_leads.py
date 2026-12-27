"""Lead: ärendet innan det är en affär, poängsättningen och omvandlingen.

Poängen är viktig att hålla ärlig: den ska spegla hur komplett och hur stort ärendet är,
inte hur gärna någon vill att det ska bli en affär.
"""
import os
import tempfile
import uuid

_TMP = tempfile.mkdtemp(prefix="crm-leads-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/crm.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-crm-leads-only-0123456789abcdef"

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import crm_api, crm_leads  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
app.include_router(crm_api.router)
app.include_router(crm_leads.router)
client = TestClient(app)


def _user(role="member"):
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@lead.test", password_hash=hash_password("x" * 12),
                 role=role, name="Säljare")
        db.add(u); db.commit(); db.refresh(u)
        return u.id, {"Authorization": f"Bearer {create_token(u)}"}


def _lead(h, **kw):
    kropp = {"name": "Erik Ek", "company": "Exempel Rör AB " + uuid.uuid4().hex[:5]}
    kropp.update(kw)
    r = client.post("/api/crm/leads", json=kropp, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


def test_lead_skapas_och_far_poang():
    _, h = _user()
    l = _lead(h, email="erik@exempelror.se", phone="070-1234567", scope="VVS", value_hint_sek=600000,
              source="rekommendation")
    # 20 e-post + 10 telefon + 20 omfattning + 30 (tak) värde + 20 rekommendation = 100
    assert l["poang"] == 100 and l["status"] == "ny"


def test_tomt_lead_far_lag_poang():
    _, h = _user()
    l = _lead(h, source="kall")
    assert l["poang"] == 0


def test_poangen_rattas_nar_uppgifter_fylls_i():
    _, h = _user()
    l = _lead(h, source="webb")           # 10
    assert l["poang"] == 10
    r = client.patch(f"/api/crm/leads/{l['id']}", json={"email": "e@f.se", "scope": "Badrum"}, headers=h)
    assert r.json()["poang"] == 50        # 10 + 20 + 20


def test_okand_kalla_avvisas():
    _, h = _user()
    assert client.post("/api/crm/leads", json={"name": "X", "source": "tarotkort"},
                       headers=h).status_code == 422


def test_lead_utan_namn_avvisas():
    _, h = _user()
    assert client.post("/api/crm/leads", json={"name": "  "}, headers=h).status_code == 422


def test_listan_sorterar_hetast_forst():
    _, h = _user()
    _lead(h, source="kall")
    stark = _lead(h, email="a@b.se", phone="07", scope="VVS", value_hint_sek=900000, source="rekommendation")
    lista = client.get("/api/crm/leads", headers=h).json()
    assert lista[0]["id"] == stark["id"]


def test_annans_lead_ar_osynligt():
    _, h1 = _user()
    _, h2 = _user()
    l = _lead(h1)
    assert all(x["id"] != l["id"] for x in client.get("/api/crm/leads", headers=h2).json())
    assert client.patch(f"/api/crm/leads/{l['id']}", json={"status": "kontaktad"}, headers=h2).status_code == 404


def test_omvandling_ger_kund_kontakt_och_affar():
    _, h = _user()
    l = _lead(h, email="erik@exempelror.se", phone="070-1", scope="VVS", value_hint_sek=250000)
    r = client.post(f"/api/crm/leads/{l['id']}/omvandla", json={}, headers=h)
    assert r.status_code == 201, r.text
    j = r.json()
    assert j["lead"]["status"] == "omvandlad"
    assert j["affar"]["stage"] == "Förfrågan"
    assert j["affar"]["value_sek"] == 250000
    # kunden finns med kontaktpersonen
    kund = next(k for k in client.get("/api/crm/customers", headers=h).json() if k["id"] == j["kund_id"])
    assert any(c["name"] == "Erik Ek" for c in kund["contacts"])
    # och affären ligger i pipelinen
    assert any(d["id"] == j["affar"]["id"] for d in client.get("/api/crm/deals", headers=h).json())


def test_omvandling_tar_titel_och_varde_som_anges():
    _, h = _user()
    l = _lead(h, value_hint_sek=100000)
    j = client.post(f"/api/crm/leads/{l['id']}/omvandla",
                    json={"titel": "Linden etapp 3", "varde_sek": 480000}, headers=h).json()
    assert j["affar"]["title"] == "Linden etapp 3" and j["affar"]["value_sek"] == 480000


def test_lead_omvandlas_bara_en_gang():
    _, h = _user()
    l = _lead(h)
    assert client.post(f"/api/crm/leads/{l['id']}/omvandla", json={}, headers=h).status_code == 201
    assert client.post(f"/api/crm/leads/{l['id']}/omvandla", json={}, headers=h).status_code == 409
    assert client.patch(f"/api/crm/leads/{l['id']}", json={"note": "sent"}, headers=h).status_code == 409


def test_omvandlat_lead_tas_inte_bort():
    _, h = _user()
    l = _lead(h)
    client.post(f"/api/crm/leads/{l['id']}/omvandla", json={}, headers=h)
    assert client.delete(f"/api/crm/leads/{l['id']}", headers=h).status_code == 409


def test_avfardat_lead_tas_bort():
    _, h = _user()
    l = _lead(h)
    client.patch(f"/api/crm/leads/{l['id']}", json={"status": "avfärd"}, headers=h)
    assert client.delete(f"/api/crm/leads/{l['id']}", headers=h).status_code == 204


def test_kalkylator_far_inte_skapa_lead():
    _, h = _user(role="kalkylator")
    assert client.post("/api/crm/leads", json={"name": "X"}, headers=h).status_code == 403
