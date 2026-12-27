"""Flödesbilden steg för steg där den tidigare brast.

- Steg 9 → 14 → 16: alternativen (global brand, prefab U2/G2) följer med när offerten projektprisanpassas till en
  ny version, med samma procentuella ändring som sin föreskrivna position, så att kunden kan kryssa dem.
- Steg 21: ordern går direkt till M3 eller via webbshoppen, kanalen skrivs till CRM, och orderraderna finns som fil.
"""
import os
import tempfile
import uuid

_TMP = tempfile.mkdtemp(prefix="crm-flode-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/crm.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-flodesbild-0123456789abcdef"

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import crm_api, crm_positioner, crm_prisanpassning, crm_uppdrag  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (crm_api.router, crm_positioner.router, crm_uppdrag.router, crm_prisanpassning.router):
    app.include_router(r)
client = TestClient(app)


def _user(role="admin"):
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@flode.test", password_hash=hash_password("x" * 12), role=role, name="P")
        db.add(u); db.commit(); db.refresh(u)
        return {"Authorization": f"Bearer {create_token(u)}"}


def _offert(h):
    d = client.post("/api/crm/deals", json={"title": "Flöde " + uuid.uuid4().hex[:5], "customer": "Kund"}, headers=h).json()
    rader = [{"rsk": "1000001", "beskrivning": "Rör", "antal": 100, "enhet": "m", "inkop_sek": 20, "marginal_procent": 50, "key": "r"},
             {"rsk": "1000002", "beskrivning": "Hängare", "antal": 10, "enhet": "st", "inkop_sek": 100, "marginal_procent": 50, "key": "h"}]
    v = client.post(f"/api/crm/deals/{d['id']}/offers", json={"titel": "O", "rader": rader}, headers=h).json()
    return d, v


def _poster(h, vid):
    return client.get(f"/api/crm/offers/{vid}/lines", headers=h).json()["poster"]


def test_alternativen_foljer_med_nar_priset_anpassas():
    h = _user()
    d, v = _offert(h)
    p = _poster(h, v["id"])
    r = client.post(f"/api/crm/offers/{v['id']}/alternativ", headers=h,
                    json={"alternativ_till": p[0]["pos"], "beskrivning": "Rör, annat märke", "grupp": "global", "pris_sek": 2000})
    assert r.status_code == 201, r.text
    client.post(f"/api/crm/offers/{v['id']}/alternativ", headers=h,
                json={"alternativ_till": p[1]["pos"], "beskrivning": "Prefab-hängare", "grupp": "prefab", "pris_sek": 1000})
    pa = client.post(f"/api/crm/offers/{v['id']}/prisanpassning", json={"procent": 10}, headers=h)
    assert pa.status_code == 201, pa.text
    offers = client.get(f"/api/crm/deals/{d['id']}", headers=h).json()["offers"]
    ny = max(offers, key=lambda o: o["number"])
    assert ny["id"] != v["id"]
    q = _poster(h, ny["id"])
    alt = {a["beskrivning"]: a for x in q for a in x.get("alternativ", [])}
    assert set(alt) == {"Rör, annat märke", "Prefab-hängare"}
    assert alt["Rör, annat märke"]["pris_sek"] == 1800          # samma 10 % som det föreskrivna
    assert alt["Prefab-hängare"]["pris_sek"] == 900
    assert alt["Rör, annat märke"]["alternativ_till"] == q[0]["pos"]


def test_order_direkt_till_m3_eller_via_webbshoppen_med_orderfil():
    h = _user()
    for kanal, status in (("m3", "till_m3"), ("webbshop", "till_webbshop")):
        d, v = _offert(h)
        p = _poster(h, v["id"])
        client.patch(f"/api/crm/offers/{v['id']}/lines/{p[0]['id']}/val", json={"vald": True}, headers=h)
        o = client.post(f"/api/crm/offers/{v['id']}/bestallning", json={"kanal": kanal}, headers=h)
        assert o.status_code == 201, o.text
        o = o.json()
        assert o["status"] == status and o["kanal"] == kanal
        # en gång per version, kanalen ändras inte av ett andra klick
        igen = client.post(f"/api/crm/offers/{v['id']}/bestallning", json={"kanal": "m3"}, headers=h).json()
        assert igen["redan_registrerad"] and igen["kanal"] == kanal
        tl = client.get(f"/api/crm/deals/{d['id']}", headers=h).json()["timeline"]
        vag = "direkt till M3" if kanal == "m3" else "via webbshoppen"
        assert any("Beställning registrerad" in e["text"] and vag in e["text"] for e in tl)
        f = client.get(f"/api/crm/orders/{o['id']}/orderfil", headers=h)
        assert f.status_code == 200 and f.headers["content-type"].startswith("text/csv")
        rader = f.text.strip().split("\r\n")
        assert rader[0].startswith("Rad;Pos;Artikel (RSK)") and len(rader) == 1 + len(o["rader"])
        assert "1000001" in rader[1]
    d, v = _offert(h)
    p = _poster(h, v["id"])
    client.patch(f"/api/crm/offers/{v['id']}/lines/{p[0]['id']}/val", json={"vald": True}, headers=h)
    assert client.post(f"/api/crm/offers/{v['id']}/bestallning", json={"kanal": "fax"}, headers=h).status_code == 422
    # utan kropp: M3 som förval, som förut
    o = client.post(f"/api/crm/offers/{v['id']}/bestallning", headers=h).json()
    assert o["kanal"] == "m3"


def test_orderfilen_ar_bara_for_den_som_ser_affaren():
    h = _user()
    _, v = _offert(h)
    p = _poster(h, v["id"])
    client.patch(f"/api/crm/offers/{v['id']}/lines/{p[0]['id']}/val", json={"vald": True}, headers=h)
    o = client.post(f"/api/crm/offers/{v['id']}/bestallning", json={"kanal": "m3"}, headers=h).json()
    annan = _user("member")
    assert client.get(f"/api/crm/orders/{o['id']}/orderfil", headers=annan).status_code == 404
    assert client.get("/api/crm/orders/finns-inte/orderfil", headers=h).status_code == 404


def test_utfall_och_orsak_skrivs_till_affarens_historik():
    h = _user()
    d, v = _offert(h)
    p = _poster(h, v["id"])
    r = client.patch(f"/api/crm/offers/{v['id']}/lines/{p[0]['id']}/status", headers=h,
                     json={"status": "forlorad", "forlust_orsak": "konkurrent", "konkurrent": "Bolag B"})
    assert r.status_code == 200, r.text
    client.patch(f"/api/crm/offers/{v['id']}/lines/{p[1]['id']}/status", headers=h, json={"status": "sald"})
    tl = [e["text"] for e in client.get(f"/api/crm/deals/{d['id']}", headers=h).json()["timeline"]]
    assert any(t.startswith(f"Pos {p[0]['pos']} förlorad: konkurrent (Bolag B)") for t in tl)
    assert any(t == f"Pos {p[1]['pos']} såld" for t in tl)
