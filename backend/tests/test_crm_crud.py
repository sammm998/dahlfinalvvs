"""Kunder, kontakter och uppgifter ska gå att lägga upp för hand.

Tidigare uppstod en kund bara som sidoeffekt av att en affär fick ett kundnamn, och en uppgift
kunde bara hänga på en affär. Här provas att båda går att skapa, ändra och ta bort direkt, och
att en egen uppgift utan affär syns i Min dag och i uppgiftslistan.
"""
import datetime as dt
import os
import tempfile
import uuid

_TMP = tempfile.mkdtemp(prefix="crm-crud-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/crm.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-crm-crud-only-0123456789abcdef"

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import crm_api, crm_crud, crm_fas3  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (crm_api.router, crm_fas3.router, crm_crud.router):
    app.include_router(r)
client = TestClient(app)


def _user(role="member", name="Säljare Anna"):
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@crud.test", password_hash=hash_password("x" * 12),
                 role=role, name=name)
        db.add(u); db.commit(); db.refresh(u)
        return u.id, {"Authorization": f"Bearer {create_token(u)}"}


def _namn():
    return f"Kund-{uuid.uuid4().hex[:6]}"


# ---------------------------------------------------------------- kunder
def test_kund_skapas_for_hand_utan_affar():
    _, h = _user()
    namn = _namn()
    r = client.post("/api/crm/customers", json={"name": namn, "org_no": "556677-8899"}, headers=h)
    assert r.status_code == 201, r.text
    k = r.json()
    assert k["name"] == namn and k["org_no"] == "556677-8899"
    assert k["affarer"] == 0 and k["contacts"] == []
    # och den syns i listan
    lista = client.get("/api/crm/customers", headers=h).json()
    assert any(x["id"] == k["id"] for x in lista)


def test_samma_kundnamn_tva_ganger_avvisas():
    _, h = _user()
    namn = _namn()
    assert client.post("/api/crm/customers", json={"name": namn}, headers=h).status_code == 201
    r = client.post("/api/crm/customers", json={"name": namn}, headers=h)
    assert r.status_code == 409
    assert namn in r.json()["detail"]


def test_kund_utan_namn_avvisas():
    _, h = _user()
    assert client.post("/api/crm/customers", json={"name": "   "}, headers=h).status_code in (409, 422)


def test_kund_gar_att_andra():
    _, h = _user()
    kid = client.post("/api/crm/customers", json={"name": _namn()}, headers=h).json()["id"]
    nytt = _namn()
    r = client.patch(f"/api/crm/customers/{kid}", json={"name": nytt, "motor_customer_id": "4711"}, headers=h)
    assert r.status_code == 200
    assert r.json()["name"] == nytt and r.json()["motor_customer_id"] == "4711"


def test_kund_kan_inte_byta_till_upptaget_namn():
    _, h = _user()
    a = client.post("/api/crm/customers", json={"name": _namn()}, headers=h).json()
    b = client.post("/api/crm/customers", json={"name": _namn()}, headers=h).json()
    assert client.patch(f"/api/crm/customers/{b['id']}", json={"name": a["name"]}, headers=h).status_code == 409


# ---------------------------------------------------------------- kontakter
def test_kontakt_laggs_till_andras_och_tas_bort():
    _, h = _user()
    kid = client.post("/api/crm/customers", json={"name": _namn()}, headers=h).json()["id"]
    r = client.post(f"/api/crm/customers/{kid}/contacts",
                    json={"name": "Erik Ek", "email": "erik@kund.se", "role": "Inköp"}, headers=h)
    assert r.status_code == 201, r.text
    cid = r.json()["id"]
    assert client.get(f"/api/crm/customers/{kid}", headers=h).json()["contacts"][0]["name"] == "Erik Ek"

    assert client.patch(f"/api/crm/contacts/{cid}", json={"phone": "070-1234567"}, headers=h).json()["phone"] == "070-1234567"
    assert client.delete(f"/api/crm/contacts/{cid}", headers=h).status_code == 204
    assert client.get(f"/api/crm/customers/{kid}", headers=h).json()["contacts"] == []


def test_kontakt_pa_okand_kund_ger_404():
    _, h = _user()
    assert client.post("/api/crm/customers/finns-inte/contacts", json={"name": "X"}, headers=h).status_code == 404


# ---------------------------------------------------------------- uppgifter
def test_egen_uppgift_utan_affar():
    _, h = _user()
    forfaller = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=2)).isoformat()
    r = client.post("/api/crm/tasks", json={"title": "Ring Exempelkunden om måtten", "due_at": forfaller}, headers=h)
    assert r.status_code == 201, r.text
    t = r.json()
    assert t["deal_id"] is None and t["done"] is False

    # syns bland mina uppgifter ...
    mina = client.get("/api/crm/tasks?scope=mine", headers=h).json()
    rad = next(x for x in mina if x["id"] == t["id"])
    assert rad["affar"] == "Egen uppgift"
    # ... och i Min dag
    dag = client.get("/api/crm/my-day", headers=h).json()
    assert any(x["id"] == t["id"] for x in dag["uppgifter"])


def test_egen_uppgift_kan_bockas_av_och_tas_bort():
    _, h = _user()
    tid = client.post("/api/crm/tasks", json={"title": "Boka möte"}, headers=h).json()["id"]
    assert client.patch(f"/api/crm/tasks/{tid}", json={"done": True}, headers=h).json()["done"] is True
    assert client.delete(f"/api/crm/tasks/{tid}", headers=h).status_code == 204
    assert client.delete(f"/api/crm/tasks/{tid}", headers=h).status_code == 404


def test_annans_egen_uppgift_ar_privat():
    _, h1 = _user()
    _, h2 = _user()
    tid = client.post("/api/crm/tasks", json={"title": "Privat påminnelse"}, headers=h1).json()["id"]
    # den andra säljaren ser den inte och kan varken ändra eller ta bort den
    assert all(x["id"] != tid for x in client.get("/api/crm/tasks?scope=mine", headers=h2).json())
    assert client.patch(f"/api/crm/tasks/{tid}", json={"done": True}, headers=h2).status_code == 404
    assert client.delete(f"/api/crm/tasks/{tid}", headers=h2).status_code == 404


def test_uppgift_pa_affar_fungerar_som_forr():
    _, h = _user()
    d = client.post("/api/crm/deals", json={"title": "Linden etapp 2", "customer": _namn(),
                                            "value_sek": 250000}, headers=h).json()
    r = client.post("/api/crm/tasks", json={"title": "Skicka offert", "deal_id": d["id"]}, headers=h)
    assert r.status_code == 201
    assert r.json()["deal_id"] == d["id"]
    mina = client.get("/api/crm/tasks?scope=mine", headers=h).json()
    assert any(x["id"] == r.json()["id"] and x["affar"] == "Linden etapp 2" for x in mina)


def test_uppgift_pa_okand_affar_ger_404():
    _, h = _user()
    assert client.post("/api/crm/tasks", json={"title": "X", "deal_id": "finns-inte"}, headers=h).status_code == 404


def test_kalkylator_far_inte_lagga_upp_kund():
    _, h = _user(role="kalkylator")
    assert client.post("/api/crm/customers", json={"name": _namn()}, headers=h).status_code == 403
    assert client.post("/api/crm/tasks", json={"title": "X"}, headers=h).status_code == 403
