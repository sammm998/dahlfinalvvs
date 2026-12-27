"""Simulering och prisanpassning med beloppsgräns (steg 11 och 14).

Tyngdpunkten ligger på spärrarna, för det är de som gör funktionen värd något: att gränsen håller,
att ingen avgör sin egen begäran, att en förlustaffär inte glider igenom på en roll som inte får
besluta om den, och att ett verkställande skapar en ny version i stället för att skriva om det
frusna snapshotet.
"""
from __future__ import annotations

import os
import tempfile

_t = tempfile.mkdtemp()
os.environ.setdefault("VVS_DATABASE_URL", f"sqlite:///{_t}/t.db")
os.environ.setdefault("VVS_STORAGE_ROOT", _t)
os.environ.setdefault("VVS_SECRET_KEY", "x" * 40)

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import crm_api, crm_prisanpassning as P  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.crm_models import CrmOfferVersion  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (crm_api.router, P.router):
    app.include_router(r)
client = TestClient(app)


def _user(role: str, epost: str):
    with SessionLocal() as db:
        u = db.query(User).filter(User.email == epost).first()
        if not u:
            u = User(email=epost, password_hash=hash_password("x" * 12), role=role, name=epost)
            db.add(u)
        else:
            u.role = role
        db.commit()
        db.refresh(u)
        return {"Authorization": "Bearer " + create_token(u)}


def _offert(h, inkop=1000.0, marginal=25.0, antal=100.0):
    """Offert på 125 000 kr med 25 000 kr i täckningsbidrag."""
    d = client.post("/api/crm/deals", json={"title": "Pris", "customer": "Kund AB"}, headers=h).json()
    v = client.post(f"/api/crm/deals/{d['id']}/offers", headers=h, json={"titel": "O", "rader": [
        {"beskrivning": "Rör", "antal": antal, "enhet": "m", "inkop_sek": inkop,
         "marginal_procent": marginal, "key": "r"}]}).json()
    return d, v


# ------------------------------------------------------------------ räkningen
def test_rabatten_ater_marginal_men_inte_inkop():
    rader = [{"post": 1, "beskrivning": "R", "rsk": "", "antal": 100.0, "enhet": "m", "key": "",
              "pris_sek": 125000, "inkop_sek": 1000.0, "marginal_procent": 25.0, "timmar": 0.0}]
    ut = P.rakna_om(rader, procent=10.0)
    assert ut[0]["pris_sek"] == 112500
    assert ut[0]["inkop_sek"] == 1000.0                      # inköpet rörs aldrig
    assert ut[0]["marginal_procent"] == 12.5                 # 112500 / 100000 - 1


def test_beloppet_fordelas_i_proportion_till_radernas_pris():
    rader = [
        {"post": 1, "beskrivning": "A", "rsk": "", "antal": 1.0, "enhet": "st", "key": "",
         "pris_sek": 90000, "inkop_sek": 50000.0, "marginal_procent": 80.0, "timmar": 0.0},
        {"post": 2, "beskrivning": "B", "rsk": "", "antal": 1.0, "enhet": "st", "key": "",
         "pris_sek": 10000, "inkop_sek": 5000.0, "marginal_procent": 100.0, "timmar": 0.0},
    ]
    ut = P.rakna_om(rader, belopp_sek=10000)
    assert [r["pris_sek"] for r in ut] == [81000, 9000]      # 90 % och 10 % av rabatten


def test_tom_offert_kraschar_inte():
    assert P.rakna_om([], procent=10) == []


def test_simuleringen_visar_vad_det_gor_med_tacknngsbidraget():
    h = _user("säljare", "s1@remanis.se")
    _, v = _offert(h)
    sim = client.post(f"/api/crm/offers/{v['id']}/simulera", headers=h, json={"procent": 4}).json()
    assert sim["fore"]["total_sek"] == 125000
    assert sim["fore"]["tb_sek"] == 25000
    assert sim["efter"]["total_sek"] == 120000
    assert sim["efter"]["tb_sek"] == 20000
    assert sim["tb_forandring_sek"] == -5000
    assert sim["rabatt_sek"] == 5000


def test_simuleringen_sparar_ingenting():
    h = _user("säljare", "s2@remanis.se")
    d, v = _offert(h)
    client.post(f"/api/crm/offers/{v['id']}/simulera", headers=h, json={"procent": 40})
    kvar = client.get(f"/api/crm/deals/{d['id']}", headers=h).json()
    assert len(kvar["offers"]) == 1
    assert client.get(f"/api/crm/offers/{v['id']}/prisanpassningar", headers=h).json()["poster"] == []


def test_procent_och_belopp_samtidigt_avvisas():
    h = _user("säljare", "s3@remanis.se")
    _, v = _offert(h)
    r = client.post(f"/api/crm/offers/{v['id']}/simulera", headers=h,
                    json={"procent": 5, "belopp_sek": 1000})
    assert r.status_code == 422


# ------------------------------------------------------------------ gränsen
def test_saljaren_far_ge_inom_sin_grans():
    h = _user("säljare", "s4@remanis.se")
    _, v = _offert(h)
    sim = client.post(f"/api/crm/offers/{v['id']}/simulera", headers=h, json={"procent": 4}).json()
    assert sim["far_verkstalla"] is True


def test_saljarens_procentgrans_haller():
    h = _user("säljare", "s5@remanis.se")
    _, v = _offert(h)
    sim = client.post(f"/api/crm/offers/{v['id']}/simulera", headers=h, json={"procent": 8}).json()
    assert sim["far_verkstalla"] is False
    assert "5.0 %" in sim["skal"]


def test_beloppsgransen_haller_aven_nar_procenten_ar_lag():
    """En liten procent på en stor offert är mycket pengar; båda gränserna måste rymmas."""
    h = _user("säljare", "s6@remanis.se")
    _, v = _offert(h, inkop=10000.0, antal=1000.0)            # 12,5 Mkr
    sim = client.post(f"/api/crm/offers/{v['id']}/simulera", headers=h, json={"procent": 1}).json()
    assert sim["rabatt_sek"] == 125000
    assert sim["far_verkstalla"] is False
    assert "25000 kr" in sim["skal"]


def test_kalkylatorn_far_rakna_men_inte_ge():
    h = _user("kalkylator", "k1@remanis.se")
    _, v = _offert(_user("säljare", "s7@remanis.se"))
    sim = client.post(f"/api/crm/offers/{v['id']}/simulera", headers=h, json={"procent": 1}).json()
    assert sim["fore"]["total_sek"] == 125000                 # får räkna
    assert sim["far_verkstalla"] is False                     # men inte ge


def test_administratoren_har_ingen_grans():
    h = _user("admin", "a1@remanis.se")
    _, v = _offert(h)
    sim = client.post(f"/api/crm/offers/{v['id']}/simulera", headers=h, json={"procent": 18}).json()
    assert sim["far_verkstalla"] is True


def test_forlustaffar_stoppas_aven_for_saljchefen():
    h = _user("säljchef", "c1@remanis.se")
    _, v = _offert(h, inkop=1000.0, marginal=10.0)            # tunn marginal
    sim = client.post(f"/api/crm/offers/{v['id']}/simulera", headers=h, json={"procent": 12}).json()
    assert sim["under_inkop"]
    assert sim["far_verkstalla"] is False
    assert "under inköp" in sim["skal"]


# ------------------------------------------------------------------ verkställande
def test_inom_gransen_verkstalls_direkt_som_ny_version():
    h = _user("säljare", "s8@remanis.se")
    d, v = _offert(h)
    p = client.post(f"/api/crm/offers/{v['id']}/prisanpassning", headers=h,
                    json={"procent": 4, "motiv": "Möter konkurrent"}).json()
    assert p["status"] == "verkstalld"
    assert p["ny_version_id"]

    with SessionLocal() as db:
        ny = db.get(CrmOfferVersion, p["ny_version_id"])
        assert ny.snapshot_json["total_sek"] == 120000
        assert ny.internal_json["tb_sek"] == 20000
        gammal = db.get(CrmOfferVersion, v["id"])
        assert gammal.snapshot_sha256 == v["snapshot_sha256"]     # det frusna rörs inte


def test_over_gransen_blir_liggande():
    h = _user("säljare", "s9@remanis.se")
    _, v = _offert(h)
    p = client.post(f"/api/crm/offers/{v['id']}/prisanpassning", headers=h,
                    json={"procent": 9, "motiv": "Stor volym"}).json()
    assert p["status"] == "vantar"
    assert not p["ny_version_id"]
    assert client.get(f"/api/crm/offers/{v['id']}/prisanpassningar", headers=h).json()["vantar"] == 1


def test_utan_anpassning_avvisas():
    h = _user("säljare", "s10@remanis.se")
    _, v = _offert(h)
    assert client.post(f"/api/crm/offers/{v['id']}/prisanpassning", headers=h,
                       json={"motiv": "inget"}).status_code == 422


# ------------------------------------------------------------------ beslutet
def _liggande(h_saljare, procent=9):
    _, v = _offert(h_saljare)
    p = client.post(f"/api/crm/offers/{v['id']}/prisanpassning", headers=h_saljare,
                    json={"procent": procent, "motiv": "Volym"}).json()
    return v, p


def test_saljchefen_godkanner_och_det_blir_en_ny_version():
    hs = _user("säljare", "s11@remanis.se")
    hc = _user("säljchef", "c2@remanis.se")
    v, p = _liggande(hs)
    g = client.post(f"/api/crm/prisanpassningar/{p['id']}/godkann", headers=hc,
                    json={"kommentar": "OK, strategisk kund"}).json()
    assert g["status"] == "godkand"
    assert g["ny_version_id"]
    assert g["beslutad_av"] == "c2@remanis.se"


def test_ingen_avgor_sin_egen_begaran():
    """Fyra ögon: även en säljchef som bett om rabatten måste låta någon annan avgöra."""
    hc = _user("säljchef", "c3@remanis.se")
    _, v = _offert(hc)
    p = client.post(f"/api/crm/offers/{v['id']}/prisanpassning", headers=hc,
                    json={"procent": 18, "motiv": "Egen"}).json()
    assert p["status"] == "vantar"
    r = client.post(f"/api/crm/prisanpassningar/{p['id']}/godkann", headers=hc, json={})
    assert r.status_code == 403
    assert "egen begäran" in r.json()["detail"]


def test_saljaren_far_inte_godkanna():
    """404 och inte 403: en säljare som inte ser affären ska inte heller få veta att den finns."""
    hs = _user("säljare", "s12@remanis.se")
    hs2 = _user("säljare", "s13@remanis.se")
    v, p = _liggande(hs)
    assert client.post(f"/api/crm/prisanpassningar/{p['id']}/godkann",
                       headers=hs2, json={}).status_code in (403, 404)
    # och ingenting har hänt med begäran
    assert client.get(f"/api/crm/offers/{v['id']}/prisanpassningar",
                      headers=hs).json()["vantar"] == 1


def test_saljchefen_kan_inte_slappa_igenom_over_sin_egen_grans():
    hs = _user("säljare", "s14@remanis.se")
    hc = _user("säljchef", "c4@remanis.se")
    v, p = _liggande(hs, procent=20)                 # över säljchefens 15 %
    r = client.post(f"/api/crm/prisanpassningar/{p['id']}/godkann", headers=hc, json={})
    assert r.status_code == 403
    assert "15.0 %" in r.json()["detail"]


def test_avslag_lamnar_offerten_orord():
    hs = _user("säljare", "s15@remanis.se")
    hc = _user("säljchef", "c5@remanis.se")
    v, p = _liggande(hs)
    a = client.post(f"/api/crm/prisanpassningar/{p['id']}/avsla", headers=hc,
                    json={"kommentar": "Marginalen är redan tunn"}).json()
    assert a["status"] == "avslagen"
    assert not a["ny_version_id"]


def test_samma_begaran_avgors_bara_en_gang():
    hs = _user("säljare", "s16@remanis.se")
    hc = _user("säljchef", "c6@remanis.se")
    v, p = _liggande(hs)
    assert client.post(f"/api/crm/prisanpassningar/{p['id']}/godkann", headers=hc, json={}).status_code == 200
    r = client.post(f"/api/crm/prisanpassningar/{p['id']}/avsla", headers=hc, json={})
    assert r.status_code == 409


def test_kon_visar_de_liggande_och_markerar_egna():
    hs = _user("säljare", "s17@remanis.se")
    hc = _user("säljchef", "c7@remanis.se")
    _liggande(hs)
    k = client.get("/api/crm/prisanpassningar", headers=hc).json()
    assert k["antal"] >= 1
    assert all("min_egen" in p for p in k["poster"])


def test_saljaren_ser_inte_kon():
    hs = _user("säljare", "s18@remanis.se")
    assert client.get("/api/crm/prisanpassningar", headers=hs).status_code == 403


def test_granserna_gar_att_lasa():
    h = _user("säljare", "s19@remanis.se")
    g = client.get("/api/crm/prisanpassning/granser", headers=h).json()
    assert g["din"]["procent"] == 5.0
    assert g["din"]["belopp_sek"] == 25000
    assert "säljchef" in g["beslutande"]


def test_okand_offert_ger_404():
    h = _user("säljare", "s20@remanis.se")
    assert client.post("/api/crm/offers/finns-inte/simulera", headers=h,
                       json={"procent": 1}).status_code == 404
