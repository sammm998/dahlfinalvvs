"""Flödesbildens steg 15 och prefab-sidoflödena.

Steg 15: offerten går ut som PDF, Excel eller webblänk - Excel-filen har bara kundsäkra fält.
U2/G2-U4/G4: priset från tillverkaren läggs in som ett prefab-alternativ, kunden väljer det som andra
positioner, och beställningen blir en order till tillverkaren för just de valda prefab-positionerna.
"""
import io
import os
import tempfile
import uuid

_TMP = tempfile.mkdtemp(prefix="crm-prefab-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/crm.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-prefab-excel-0123456789abcdef"

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from openpyxl import load_workbook  # noqa: E402

from app import avlopp_api, crm_api, crm_fas1_api, crm_page, crm_positioner, crm_uppdrag  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (crm_api.router, crm_api.public, crm_page.page, crm_fas1_api.router, crm_fas1_api.public,
          crm_positioner.router, crm_uppdrag.router, avlopp_api.router):
    app.include_router(r)
client = TestClient(app)


def _user(role="member", email=None):
    with SessionLocal() as db:
        u = User(email=email or f"{uuid.uuid4().hex[:8]}@prefab.test", password_hash=hash_password("x" * 12),
                 role=role, name="Person")
        db.add(u); db.commit(); db.refresh(u)
        return u.id, {"Authorization": f"Bearer {create_token(u)}"}


def _offert(h):
    d = client.post("/api/crm/deals", json={"title": "Kv. Prov " + uuid.uuid4().hex[:4], "customer": "Provbygg AB"},
                    headers=h).json()
    v = client.post(f"/api/crm/deals/{d['id']}/offers", headers=h, json={"titel": "VS", "kund": "Provbygg AB", "rader": [
        {"rsk": "1111111", "beskrivning": "Spillvatten badrum", "antal": 12, "enhet": "st", "inkop_sek": 3000, "marginal_procent": 20},
        {"rsk": "2222222", "beskrivning": "WC-stol", "antal": 12, "enhet": "st", "inkop_sek": 1500, "marginal_procent": 20}]}).json()
    return d, v


def test_offerten_som_excel_har_bara_kundsakra_falt():
    _, h = _user()
    _, v = _offert(h)
    r = client.get(f"/api/crm/offers/{v['id']}/excel", headers=h)
    assert r.status_code == 200 and "spreadsheetml" in r.headers["content-type"]
    ws = load_workbook(io.BytesIO(r.content)).active
    celler = " ".join(str(c.value) for rad in ws.iter_rows() for c in rad if c.value is not None).lower()
    assert "spillvatten badrum" in celler and "wc-stol" in celler
    assert "inköp" not in celler and "marginal" not in celler and "3000" not in celler
    # någon annans offert syns inte
    _, h2 = _user()
    assert client.get(f"/api/crm/offers/{v['id']}/excel", headers=h2).status_code == 404
    # kunden laddar ner samma fil via sin länk
    s = client.post(f"/api/crm/offers/{v['id']}/send", headers=h, json={"amne": "Offert"}).json()
    tok = s["url_path"].split("/")[-1]
    k = client.get(f"/o/{tok}/excel")
    assert k.status_code == 200 and k.content[:2] == b"PK"


def test_prefab_alternativ_blir_order_till_tillverkaren():
    _, admin = _user("admin")
    _, h = _user()
    _user(email="order@knappens.test")
    client.put("/api/avlopp/tillverkare", headers=admin, json={"konton": ["@knappens.test"]})
    d, v = _offert(h)
    a = client.post(f"/api/crm/offers/{v['id']}/alternativ", headers=h, json={
        "alternativ_till": "1", "beskrivning": "Prefab avloppsgroda, färdigsvetsad", "fabrikat": "Knappens Prefab",
        "grupp": "prefab", "pris_sek": 30000})
    assert a.status_code == 201 and a.json()["grupp"] == "prefab"
    jf = client.get(f"/api/crm/offers/{v['id']}/jamfor", headers=h).json()
    assert "prefab" in jf["per_grupp_sek"]
    s = client.post(f"/api/crm/offers/{v['id']}/send", headers=h, json={"amne": "Offert"}).json()
    tok = s["url_path"].split("/")[-1]
    poster = client.get(f"/api/public/o/{tok}/positioner").json()["poster"]
    alt = poster[0]["alternativ"][0]
    assert client.post(f"/api/public/o/{tok}/positioner/{alt['id']}", json={"vald": True}).status_code == 200
    assert client.post(f"/api/public/o/{tok}/positioner/{poster[1]['id']}", json={"vald": True}).status_code == 200
    o = client.post(f"/api/crm/offers/{v['id']}/bestallning", headers=h)
    assert o.status_code == 201, o.text
    pre = o.json()["prefab"]
    assert [p["beskrivning"] for p in pre] == ["Prefab avloppsgroda, färdigsvetsad"]
    assert len(o.json()["rader"]) == 2           # WC-stolen är en vanlig position, inte prefab
    tl = client.get(f"/api/crm/deals/{d['id']}", headers=h).json()["timeline"]
    assert any("Order till Knappens: 1 prefab-positioner, 30000 kr, skickad till 1 mottagare" in e["text"] for e in tl)
    # en andra registrering skapar ingen ny order
    assert client.post(f"/api/crm/offers/{v['id']}/bestallning", headers=h).json()["redan_registrerad"] is True


def test_okand_alternativgrupp_avvisas():
    _, h = _user()
    _, v = _offert(h)
    r = client.post(f"/api/crm/offers/{v['id']}/alternativ", headers=h, json={
        "alternativ_till": "1", "beskrivning": "X", "grupp": "hemlig", "pris_sek": 1})
    assert r.status_code == 422
