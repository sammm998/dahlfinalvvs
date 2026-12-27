"""Offertens positioner: alternativ, kryssande, beställningsunderlag och hitrate.

Dahls flöde steg 9, 10, 16, 17, 18, 22 och 23. Det som provas hårdast är att det föreskrivna
och dess alternativ utesluter varandra - väljs båda blir beställningsunderlaget dubbelt - och
att inget internt följer med ut till kunden.
"""
import hashlib
import json
import os
import tempfile
import uuid

_TMP = tempfile.mkdtemp(prefix="crm-pos-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/crm.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-positioner-0123456789abcdef"

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import crm_api, crm_fas1_api, crm_positioner  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (crm_api.router, crm_api.public, crm_fas1_api.router, crm_fas1_api.public,
          crm_positioner.router):
    app.include_router(r)
client = TestClient(app)


def _user(role="member"):
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@pos.test", password_hash=hash_password("x" * 12),
                 role=role, name="Säljare")
        db.add(u); db.commit(); db.refresh(u)
        return u.id, {"Authorization": f"Bearer {create_token(u)}"}


def _offert(h, rader=None):
    """Affär + offertversion med tre positioner.

    Priset räknas av servern ur inköp och marginal, så raderna skickas i den formen:
    30000 = 750 x 40 x 1,0 och så vidare.
    """
    d = client.post("/api/crm/deals", json={"title": "Linden " + uuid.uuid4().hex[:5],
                                            "customer": "Linden Bygg", "value_sek": 500000},
                    headers=h).json()
    kropp = {
        "titel": "Materialoffert", "kund": "Linden Bygg", "projekt": "Linden etapp 2",
        "rader": rader or [
            {"rsk": "1006422", "beskrivning": "VRS-SYSTEM ZINKPLUS DN100", "antal": 40,
             "enhet": "m", "inkop_sek": 500, "marginal_procent": 50, "key": "spill-dn100"},
            {"rsk": "2001111", "beskrivning": "Radiator typ 21 600x1000", "antal": 12,
             "enhet": "st", "inkop_sek": 1000, "marginal_procent": 66.6667, "key": "rad-21"},
            {"rsk": "3002222", "beskrivning": "Kopparrör 22 mm", "antal": 120,
             "enhet": "m", "inkop_sek": 50, "marginal_procent": 66.6667, "key": "cu-22"},
        ],
    }
    r = client.post(f"/api/crm/deals/{d['id']}/offers", json=kropp, headers=h)
    assert r.status_code in (200, 201), r.text
    return d, r.json()


def _poster(h, vid):
    return client.get(f"/api/crm/offers/{vid}/lines", headers=h).json()


# ---------------------------------------------------------------- speglingen
def test_positionerna_speglas_fran_snapshotet():
    _, h = _user()
    _, v = _offert(h)
    j = _poster(h, v["id"])
    assert j["antal_valda"] == 0
    assert [p["pos"] for p in j["poster"]] == ["1", "2", "3"]
    assert j["poster"][0]["rsk"] == "1006422"
    assert j["poster"][0]["antal"] == 40
    assert all(p["status"] == "oppen" for p in j["poster"])


def test_positionerna_sorteras_numeriskt():
    _, h = _user()
    rader = [{"beskrivning": f"Rad {n}", "antal": 1, "enhet": "st",
              "inkop_sek": 100, "marginal_procent": 0, "key": f"n{n}"} for n in range(1, 12)]
    _, v = _offert(h, rader)
    assert [p["pos"] for p in _poster(h, v["id"])["poster"]] == [str(n) for n in range(1, 12)]


# ---------------------------------------------------------------- alternativ (steg 9)
def test_alternativ_laggs_under_sin_foreskrivna_position():
    _, h = _user()
    _, v = _offert(h)
    r = client.post(f"/api/crm/offers/{v['id']}/alternativ",
                    json={"alternativ_till": "2", "rsk": "2009999", "beskrivning": "Purmo C21 600x1000",
                          "fabrikat": "Purmo", "grupp": "global", "pris_sek": 17000}, headers=h)
    assert r.status_code == 201, r.text
    alt = r.json()
    assert alt["pos"] == "2.1" and alt["alternativ_till"] == "2"
    assert alt["antal"] == 12 and alt["enhet"] == "st"      # ärver mängden: samma behov

    pos2 = next(p for p in _poster(h, v["id"])["poster"] if p["pos"] == "2")
    assert len(pos2["alternativ"]) == 1
    assert pos2["alternativ"][0]["fabrikat"] == "Purmo"


def test_alternativ_pa_okand_position_avvisas():
    _, h = _user()
    _, v = _offert(h)
    r = client.post(f"/api/crm/offers/{v['id']}/alternativ",
                    json={"alternativ_till": "99", "beskrivning": "X", "pris_sek": 1}, headers=h)
    assert r.status_code == 404


def test_okand_alternativgrupp_avvisas():
    _, h = _user()
    _, v = _offert(h)
    r = client.post(f"/api/crm/offers/{v['id']}/alternativ",
                    json={"alternativ_till": "1", "beskrivning": "X", "pris_sek": 1,
                          "grupp": "favorit"}, headers=h)
    assert r.status_code == 422


# ---------------------------------------------------------------- jämför (steg 10)
def test_jamfor_visar_vad_alternativen_gor_med_summan():
    _, h = _user()
    _, v = _offert(h)
    client.post(f"/api/crm/offers/{v['id']}/alternativ",
                json={"alternativ_till": "2", "beskrivning": "Purmo C21", "fabrikat": "Purmo",
                      "grupp": "global", "pris_sek": 17000}, headers=h)
    client.post(f"/api/crm/offers/{v['id']}/alternativ",
                json={"alternativ_till": "3", "beskrivning": "Rör-i-rör 22", "fabrikat": "LK",
                      "grupp": "prioriterad", "pris_sek": 12000}, headers=h)
    j = client.get(f"/api/crm/offers/{v['id']}/jamfor", headers=h).json()
    assert j["foreskrivet_sek"] == 60000
    # billigaste vägen: 30000 + 17000 (billigare) + 10000 (föreskrivet billigare än 12000)
    assert j["billigaste_vagen_sek"] == 57000
    assert j["skillnad_sek"] == -3000
    assert j["poster_med_alternativ"] == 2 and j["poster_totalt"] == 3
    # dyrare alternativ syns som plus
    dyrare = next(r for r in j["rader"] if r["pos"] == "3")
    assert dyrare["skillnad_sek"] == 2000


# ---------------------------------------------------------------- kryssande (steg 16)
def test_saljaren_kryssar_at_kunden():
    _, h = _user()
    _, v = _offert(h)
    rad = _poster(h, v["id"])["poster"][0]
    client.patch(f"/api/crm/offers/{v['id']}/lines/{rad['id']}/val", json={"vald": True}, headers=h)
    j = _poster(h, v["id"])
    assert j["antal_valda"] == 1 and j["valt_belopp_sek"] == 30000
    assert next(p for p in j["poster"] if p["pos"] == "1")["vald_av"] == "saljare"


def test_foreskrivet_och_alternativ_utesluter_varandra():
    """Väljs båda blir beställningsunderlaget dubbelt. Det får inte kunna hända."""
    _, h = _user()
    _, v = _offert(h)
    alt = client.post(f"/api/crm/offers/{v['id']}/alternativ",
                      json={"alternativ_till": "2", "beskrivning": "Purmo C21",
                            "grupp": "global", "pris_sek": 17000}, headers=h).json()
    bas = next(p for p in _poster(h, v["id"])["poster"] if p["pos"] == "2")

    client.patch(f"/api/crm/offers/{v['id']}/lines/{bas['id']}/val", json={"vald": True}, headers=h)
    client.patch(f"/api/crm/offers/{v['id']}/lines/{alt['id']}/val", json={"vald": True}, headers=h)

    j = _poster(h, v["id"])
    p2 = next(p for p in j["poster"] if p["pos"] == "2")
    assert p2["vald"] is False                      # det föreskrivna kryssades ur
    assert p2["alternativ"][0]["vald"] is True
    assert j["antal_valda"] == 1 and j["valt_belopp_sek"] == 17000


def test_kunden_kryssar_sjalv_pa_delningslanken():
    _, h = _user()
    d, v = _offert(h)
    skickat = client.post(f"/api/crm/offers/{v['id']}/send", json={}, headers=h).json()
    token = skickat["url_path"].rsplit("/", 1)[-1]

    j = client.get(f"/api/public/o/{token}/positioner").json()
    assert len(j["poster"]) == 3
    rad = j["poster"][0]
    r = client.post(f"/api/public/o/{token}/positioner/{rad['id']}", json={"vald": True})
    assert r.status_code == 200
    assert r.json()["antal_valda"] == 1

    # säljaren ser att det var kunden som kryssade
    assert next(p for p in _poster(h, v["id"])["poster"] if p["pos"] == rad["pos"])["vald_av"] == "kund"


def test_kunden_ser_inget_internt():
    _, h = _user()
    _, v = _offert(h)
    skickat = client.post(f"/api/crm/offers/{v['id']}/send", json={}, headers=h).json()
    token = skickat["url_path"].rsplit("/", 1)[-1]
    text = json.dumps(client.get(f"/api/public/o/{token}/positioner").json(), ensure_ascii=False)
    for forbjudet in ("inkop", "marginal", "status", "forlust"):
        assert forbjudet not in text, f"{forbjudet} läckte till kundsidan"


# ---------------------------------------------------------------- beställningsunderlag (steg 17)
def test_bestallningsunderlag_ur_det_kryssade():
    _, h = _user()
    _, v = _offert(h)
    poster = _poster(h, v["id"])["poster"]
    for p in poster[:2]:
        client.patch(f"/api/crm/offers/{v['id']}/lines/{p['id']}/val", json={"vald": True}, headers=h)
    j = client.get(f"/api/crm/offers/{v['id']}/bestallningsunderlag", headers=h).json()
    assert j["antal_poster"] == 2 and j["summa_sek"] == 50000
    assert j["granskas_av_saljare"] is True          # går alltid tillbaka till säljaren


def test_bestallningsunderlag_utan_kryss_avvisas():
    _, h = _user()
    _, v = _offert(h)
    r = client.get(f"/api/crm/offers/{v['id']}/bestallningsunderlag", headers=h)
    assert r.status_code == 409
    assert "Kryssa" in r.json()["detail"]


def test_bestallningsunderlag_sager_att_alternativet_ersatter():
    _, h = _user()
    _, v = _offert(h)
    alt = client.post(f"/api/crm/offers/{v['id']}/alternativ",
                      json={"alternativ_till": "2", "beskrivning": "Purmo C21",
                            "grupp": "global", "pris_sek": 17000}, headers=h).json()
    client.patch(f"/api/crm/offers/{v['id']}/lines/{alt['id']}/val", json={"vald": True}, headers=h)
    j = client.get(f"/api/crm/offers/{v['id']}/bestallningsunderlag", headers=h).json()
    assert j["poster"][0]["ersatter_foreskrivet"] == "2"


# ---------------------------------------------------------------- hitrate (steg 22 och 23)
def test_hitrate_per_position_med_orsak():
    _, h = _user()
    d, v = _offert(h)
    poster = _poster(h, v["id"])["poster"]
    client.patch(f"/api/crm/offers/{v['id']}/lines/{poster[0]['id']}/status",
                 json={"status": "sald"}, headers=h)
    client.patch(f"/api/crm/offers/{v['id']}/lines/{poster[1]['id']}/status",
                 json={"status": "forlorad", "forlust_orsak": "konkurrent"}, headers=h)

    j = client.get(f"/api/crm/deals/{d['id']}/hitrate", headers=h).json()
    assert j["sald_sek"] == 30000 and j["forlorad_sek"] == 20000 and j["oppen_sek"] == 10000
    assert j["hitrate_procent"] == 60.0            # 30000 av 50000 avgjort
    assert j["orsaker"]["konkurrent"] == {"antal": 1, "belopp_sek": 20000}


def test_forlorad_kraver_en_av_dahls_orsaker():
    _, h = _user()
    _, v = _offert(h)
    rad = _poster(h, v["id"])["poster"][0]
    r = client.patch(f"/api/crm/offers/{v['id']}/lines/{rad['id']}/status",
                     json={"status": "forlorad", "forlust_orsak": "kändes trist"}, headers=h)
    assert r.status_code == 422
    for orsak in ("pris", "konkurrent", "leveranstid", "kunden fick inte projektet"):
        ok = client.patch(f"/api/crm/offers/{v['id']}/lines/{rad['id']}/status",
                          json={"status": "forlorad", "forlust_orsak": orsak}, headers=h)
        assert ok.status_code == 200, orsak


def test_orsak_rensas_nar_positionen_blir_sald():
    _, h = _user()
    _, v = _offert(h)
    rad = _poster(h, v["id"])["poster"][0]
    client.patch(f"/api/crm/offers/{v['id']}/lines/{rad['id']}/status",
                 json={"status": "forlorad", "forlust_orsak": "pris"}, headers=h)
    j = client.patch(f"/api/crm/offers/{v['id']}/lines/{rad['id']}/status",
                     json={"status": "sald"}, headers=h).json()
    assert j["forlust_orsak"] == ""


def test_hitrate_utan_offert_kraschar_inte():
    _, h = _user()
    d = client.post("/api/crm/deals", json={"title": "Tom affär", "customer": "X"}, headers=h).json()
    j = client.get(f"/api/crm/deals/{d['id']}/hitrate", headers=h).json()
    assert j["version"] is None and j["hitrate_procent"] is None


# ---------------------------------------------------------------- behörighet
def test_annans_affar_ar_osynlig():
    _, h1 = _user()
    _, h2 = _user()
    _, v = _offert(h1)
    assert client.get(f"/api/crm/offers/{v['id']}/lines", headers=h2).status_code == 404


def test_kalkylator_far_inte_kryssa():
    _, h = _user()
    _, hk = _user(role="kalkylator")
    _, v = _offert(h)
    rad = _poster(h, v["id"])["poster"][0]
    assert client.patch(f"/api/crm/offers/{v['id']}/lines/{rad['id']}/val",
                        json={"vald": True}, headers=hk).status_code in (403, 404)


# ---------------------------------------------------------------- kundsidan
def test_kundsidan_har_positionsvalet():
    """Sidan är en HTML-sträng; testet vaktar att blocket och dess anrop finns kvar."""
    from app import crm_page
    html = crm_page.PAGE if hasattr(crm_page, "PAGE") else open(crm_page.__file__, encoding="utf-8").read()
    assert 'id="posCard"' in html
    assert "laddaPositioner()" in html
    assert 'API + "/positioner"' in html


def test_kunden_kan_inte_kryssa_pa_avgjord_offert():
    _, h = _user()
    d, v = _offert(h)
    skickat = client.post(f"/api/crm/offers/{v['id']}/send", json={}, headers=h).json()
    token = skickat["url_path"].rsplit("/", 1)[-1]
    rad = client.get(f"/api/public/o/{token}/positioner").json()["poster"][0]

    # kunden godkänner offerten; hashen vaktar att det är samma offert som visades
    sida = client.get(f"/api/public/o/{token}").json()
    svar = client.post(f"/api/public/o/{token}/accept",
                       json={"namn": "Erik Ek", "email": "erik@kund.se", "terms": True,
                             "options": [], "snapshot_sha256": sida["snapshot_sha256"]})
    assert svar.status_code == 200, svar.text
    r = client.post(f"/api/public/o/{token}/positioner/{rad['id']}", json={"vald": True})
    assert r.status_code == 409
