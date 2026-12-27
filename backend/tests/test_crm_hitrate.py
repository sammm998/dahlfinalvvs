"""Hitrate och orsaker över affärer (krav 09.01–09.16).

Acceptansen i Dahls underlag (09): tolv positioner, sju sålda, tre förlorade och två öppna ger rätt status och
hitrate, och tre revisioner av samma offert räknas som en affär.
"""
import os
import tempfile
import uuid

_TMP = tempfile.mkdtemp(prefix="crm-hit-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/crm.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-hitrate-0123456789abcdef"

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import crm_api, crm_hitrate, crm_positioner  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (crm_api.router, crm_positioner.router, crm_hitrate.router):
    app.include_router(r)
client = TestClient(app)


def _user(role="member"):
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@hit.test", password_hash=hash_password("x" * 12),
                 role=role, name="Säljare " + role)
        db.add(u); db.commit(); db.refresh(u)
        return u.id, {"Authorization": f"Bearer {create_token(u)}"}


def _rader(n=12):
    # pris = inköp × (1 + 0 %) × antal: position i kostar i × 1000 kr
    return [{"rsk": f"{1000000 + i}", "beskrivning": f"Pos {i}", "antal": 1, "enhet": "st",
             "inkop_sek": 1000 * i, "marginal_procent": 0, "key": f"k{i}",
             "kalkylgrupp": "VVS-rör" if i % 2 else "Radiatorer", "fabrikat": "Märke A" if i <= 6 else "Märke B"}
            for i in range(1, n + 1)]


def _affar(h, kund="Kund AB", versioner=1):
    d = client.post("/api/crm/deals", json={"title": "Affär " + uuid.uuid4().hex[:5], "customer": kund,
                                            "value_sek": 78000}, headers=h).json()
    v = None
    for _ in range(versioner):
        r = client.post(f"/api/crm/deals/{d['id']}/offers", json={"titel": "Offert", "kund": kund, "projekt": "P",
                                                                  "rader": _rader()}, headers=h)
        assert r.status_code in (200, 201), r.text
        v = r.json()
    return d, v


def _poster(h, vid):
    return client.get(f"/api/crm/offers/{vid}/lines", headers=h).json()["poster"]


def _utfall(h, v, sald, forlorad, orsak="pris"):
    ids = {p["pos"]: p["id"] for p in _poster(h, v["id"])}
    r = client.patch(f"/api/crm/offers/{v['id']}/lines/status",
                     json={"line_ids": [ids[str(i)] for i in sald], "status": "sald"}, headers=h)
    assert r.status_code == 200, r.text
    if not forlorad:
        return ids
    r = client.patch(f"/api/crm/offers/{v['id']}/lines/status",
                     json={"line_ids": [ids[str(i)] for i in forlorad], "status": "forlorad",
                           "forlust_orsak": orsak, "konkurrent": "Konkurrent X", "prisskillnad_sek": -1200},
                     headers=h)
    assert r.status_code == 200, r.text
    return ids


def test_tolv_positioner_sju_salda_tre_forlorade_tva_oppna():
    _, h = _user()
    d, v = _affar(h)
    _utfall(h, v, sald=[1, 2, 3, 4, 5, 6, 7], forlorad=[8, 9, 10])
    j = client.get(f"/api/crm/deals/{d['id']}/hitrate", headers=h).json()
    assert j["antal"] == {"oppen": 2, "sald": 7, "forlorad": 3}
    assert j["sald_sek"] == 28000 and j["forlorad_sek"] == 27000 and j["oppen_sek"] == 23000
    assert j["hitrate_procent"] == round(100 * 28000 / 55000, 1)
    assert j["hitrate_antal_procent"] == 70.0


def test_tre_revisioner_raknas_som_en_affar():
    _, h = _user("säljchef")
    kund = "Revisionskund " + uuid.uuid4().hex[:4]
    _, v = _affar(h, kund=kund, versioner=3)
    assert v["number"] == 3
    _utfall(h, v, sald=[1, 2, 3, 4, 5, 6, 7], forlorad=[8, 9, 10])
    j = client.get("/api/crm/hitrate?per=kund", headers=h).json()
    g = next(x for x in j["grupper"] if x["grupp"] == kund)
    assert g["poster"] == 12, "bara senaste versionen räknas, inte 36 positioner"
    assert g["antal"]["sald"] == 7


def test_uppdelning_per_varumarke_och_varugrupp_och_foreskrivet():
    _, h = _user("säljchef")
    _, v = _affar(h, kund="Varumärkeskund")
    _utfall(h, v, sald=[1, 7], forlorad=[2, 8])
    per = client.get("/api/crm/hitrate?per=varumarke", headers=h).json()
    namn = {g["grupp"] for g in per["grupper"]}
    assert {"Märke A", "Märke B"} <= namn
    vg = client.get("/api/crm/hitrate?per=varugrupp", headers=h).json()
    assert {"VVS-rör", "Radiatorer"} <= {g["grupp"] for g in vg["grupper"]}
    assert per["totalt"]["sald_foreskrivet_sek"] >= 8000 and per["totalt"]["sald_alternativ_sek"] == 0
    for p in ("kund", "saljare", "handlaggare", "distrikt", "period"):
        assert client.get(f"/api/crm/hitrate?per={p}", headers=h).status_code == 200
    assert client.get("/api/crm/hitrate?per=hittepa", headers=h).status_code == 422


def test_kunden_fick_inte_projektet_raknas_separat():
    _, h = _user()
    d, v = _affar(h)
    _utfall(h, v, sald=[1], forlorad=[2, 3], orsak="kunden fick inte projektet")
    j = client.get(f"/api/crm/deals/{d['id']}/hitrate", headers=h).json()
    assert j["kunden_fick_inte"] == {"antal": 2, "belopp_sek": 5000}
    assert j["hitrate_procent"] == round(100 * 1000 / 6000, 1)
    assert j["hitrate_exkl_kunden_procent"] == 100.0


def test_orsakslistan_ar_utokbar_men_grundorsakerna_star_kvar():
    _, saljare = _user()
    _, chef = _user("säljchef")
    assert client.post("/api/crm/hitrate/orsaker", json={"orsak": "Ramavtal"}, headers=saljare).status_code == 403
    r = client.post("/api/crm/hitrate/orsaker", json={"orsak": "Ramavtal"}, headers=chef)
    assert r.status_code == 201 and "ramavtal" in r.json()["orsaker"]
    d, v = _affar(saljare)
    ids = {p["pos"]: p["id"] for p in _poster(saljare, v["id"])}
    ok = client.patch(f"/api/crm/offers/{v['id']}/lines/{ids['1']}/status",
                      json={"status": "forlorad", "forlust_orsak": "ramavtal"}, headers=saljare)
    assert ok.status_code == 200, ok.text
    fel = client.patch(f"/api/crm/offers/{v['id']}/lines/{ids['2']}/status",
                       json={"status": "forlorad", "forlust_orsak": "påhittad"}, headers=saljare)
    assert fel.status_code == 422
    assert client.delete("/api/crm/hitrate/orsaker/pris", headers=chef).status_code == 422
    assert "ramavtal" not in client.delete("/api/crm/hitrate/orsaker/ramavtal", headers=chef).json()["orsaker"]


def test_delvis_sald_position_delas_efter_antal():
    _, h = _user()
    d = client.post("/api/crm/deals", json={"title": "Delad", "customer": "Del AB"}, headers=h).json()
    v = client.post(f"/api/crm/deals/{d['id']}/offers", json={"titel": "O", "kund": "Del AB", "projekt": "P", "rader": [
        {"rsk": "1234567", "beskrivning": "Radiator", "antal": 10, "enhet": "st", "inkop_sek": 1000,
         "marginal_procent": 0, "key": "r"}]}, headers=h).json()
    rad = _poster(h, v["id"])[0]
    r = client.post(f"/api/crm/offers/{v['id']}/lines/{rad['id']}/dela",
                    json={"sald_antal": 6, "rest_status": "forlorad", "forlust_orsak": "leveranstid"}, headers=h)
    assert r.status_code == 200, r.text
    poster = _poster(h, v["id"])
    assert sorted((p["antal"], p["status"]) for p in poster) == [(4, "forlorad"), (6, "sald")]
    assert {p["pos"] for p in poster} == {"1"}, "positions-ID:t är detsamma på båda delarna"
    assert sum(p["pris_sek"] for p in poster) == 10000
    j = client.get(f"/api/crm/deals/{d['id']}/hitrate", headers=h).json()
    assert j["sald_sek"] == 6000 and j["forlorad_sek"] == 4000
    assert client.post(f"/api/crm/offers/{v['id']}/lines/{rad['id']}/dela", json={"sald_antal": 6},
                       headers=h).status_code == 422


def test_saljaren_ser_bara_sina_egna_affarer_i_rapporten():
    _, a = _user()
    _, b = _user()
    _, va = _affar(a, kund="Bara A:s kund")
    _utfall(a, va, sald=[1], forlorad=[])
    j = client.get("/api/crm/hitrate?per=kund", headers=b).json()
    assert "Bara A:s kund" not in {g["grupp"] for g in j["grupper"]}


def test_kundvy_och_distrikt():
    _, h = _user("säljchef")
    d, v = _affar(h, kund="Distriktskund")
    _utfall(h, v, sald=[1, 2], forlorad=[3])
    cid = client.get(f"/api/crm/deals/{d['id']}", headers=h).json().get("customer_id")
    if not cid:
        from app.crm_models import CrmCustomer
        with SessionLocal() as db:
            cid = db.query(CrmCustomer).filter(CrmCustomer.name == "Distriktskund").first().id
    assert client.put(f"/api/crm/customers/{cid}/distrikt", json={"distrikt": "Väst"}, headers=h).status_code == 200
    kv = client.get(f"/api/crm/customers/{cid}/hitrate", headers=h).json()
    assert kv["distrikt"] == "Väst" and kv["totalt"]["antal"]["sald"] == 2
    per = client.get("/api/crm/hitrate?per=distrikt", headers=h).json()
    assert "Väst" in {g["grupp"] for g in per["grupper"]}
