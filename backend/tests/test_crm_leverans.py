"""Kundanpassad logistik och leveransuppdelning (steg 19 och 20).

Det viktigaste provet är att summan går ihop: en etapp får aldrig planera mer av en position än
som finns kvar, och det som inte är planerat ska redovisas. En leveransplan som ser komplett ut
men saknar en tredjedel av materialet är farligare än ingen plan alls.
"""
from __future__ import annotations

import datetime as dt
import os
import tempfile

_t = tempfile.mkdtemp()
os.environ.setdefault("VVS_DATABASE_URL", f"sqlite:///{_t}/t.db")
os.environ.setdefault("VVS_STORAGE_ROOT", _t)
os.environ.setdefault("VVS_SECRET_KEY", "x" * 40)

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import crm_api, crm_crud, crm_leverans as L, crm_positioner  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (crm_api.router, crm_crud.router, crm_positioner.router, L.router):
    app.include_router(r)
client = TestClient(app)

IMORGON = dt.date.today() + dt.timedelta(days=1)
OM_30 = dt.date.today() + dt.timedelta(days=30)


def _user(role: str = "säljare", epost: str = "lev@remanis.se"):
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


def _affar(h, med_kund=True):
    # Affären kopplas till kunden via namnet, inte via ett id, så kund-id:t läses ur affären efteråt.
    namn = f"Kund {dt.datetime.now().timestamp()}" if med_kund else ""
    d = client.post("/api/crm/deals", json={"title": "Projekt", "customer": namn}, headers=h).json()
    kid = d.get("customer_id")
    v = client.post(f"/api/crm/deals/{d['id']}/offers", headers=h, json={"titel": "O", "rader": [
        {"beskrivning": "Rör 110", "antal": 100, "enhet": "m", "inkop_sek": 100,
         "marginal_procent": 20, "key": "a"},
        {"beskrivning": "Radiator", "antal": 8, "enhet": "st", "inkop_sek": 2000,
         "marginal_procent": 20, "key": "b"},
    ]}).json()
    rader = client.get(f"/api/crm/offers/{v['id']}/lines", headers=h).json()["poster"]
    return kid, d, v, rader


def _valj(h, v, rad):
    client.patch(f"/api/crm/offers/{v['id']}/lines/{rad['id']}/val", json={"vald": True}, headers=h)


# ------------------------------------------------------------------ logistiken
def test_logistiken_sparas_och_lases():
    h = _user()
    kid, *_ = _affar(h)
    client.put(f"/api/crm/customers/{kid}/logistik", headers=h, json={
        "adress": "Byggvägen 3, Exempelkunden", "mottagare": "Platschef Erik", "telefon": "070-1234567",
        "veckodagar": [1, 3], "tid_fran": "07:00", "tid_till": "11:00", "varseltid_dagar": 5,
        "lossning": ["bakgavellyft"], "markning": "per våning", "anvisning": "Ring vid grinden"})
    g = client.get(f"/api/crm/customers/{kid}/logistik", headers=h).json()
    assert g["satt"] is True
    assert g["logistik"]["adress"] == "Byggvägen 3, Exempelkunden"
    assert g["logistik"]["veckodagar"] == [1, 3]
    assert g["logistik"]["lossning"] == ["bakgavellyft"]


def test_okand_lossning_avvisas():
    h = _user()
    kid, *_ = _affar(h)
    r = client.put(f"/api/crm/customers/{kid}/logistik", headers=h,
                   json={"lossning": ["helikopter"]})
    assert r.status_code == 422


def test_okand_veckodag_avvisas():
    h = _user()
    kid, *_ = _affar(h)
    assert client.put(f"/api/crm/customers/{kid}/logistik", headers=h,
                      json={"veckodagar": [9]}).status_code == 422


def test_logistik_pa_okand_kund_ger_404():
    h = _user()
    assert client.get("/api/crm/customers/finns-inte/logistik", headers=h).status_code == 404


def test_kalkylatorn_far_lasa_men_inte_spara_logistik():
    h = _user()
    kid, *_ = _affar(h)
    hk = _user("kalkylator", "kalk-lev@remanis.se")
    assert client.get(f"/api/crm/customers/{kid}/logistik", headers=hk).status_code == 200
    assert client.put(f"/api/crm/customers/{kid}/logistik", headers=hk,
                      json={"adress": "X"}).status_code == 403


# ------------------------------------------------------------------ uppdelningen
def test_bara_valda_positioner_gar_att_leverera():
    h = _user()
    _, d, v, rader = _affar(h)
    r = client.post(f"/api/crm/offers/{v['id']}/leveranser", headers=h,
                    json={"namn": "Etapp 1", "rader": [{"line_id": rader[0]["id"], "antal": 10}]})
    assert r.status_code == 409
    assert "kryssa i dem" in r.json()["detail"]


def test_en_etapp_skapas_av_valda_positioner():
    h = _user()
    _, d, v, rader = _affar(h)
    _valj(h, v, rader[0])
    e = client.post(f"/api/crm/offers/{v['id']}/leveranser", headers=h, json={
        "namn": "Schakt", "datum": OM_30.isoformat(),
        "rader": [{"line_id": rader[0]["id"], "antal": 40}]}).json()
    assert e["nummer"] == 1
    assert e["antal_poster"] == 1
    assert e["poster"][0]["delleverans"] is True          # 40 av 100
    assert e["status"] == "planerad"


def test_mer_an_som_finns_kvar_avvisas():
    h = _user()
    _, d, v, rader = _affar(h)
    _valj(h, v, rader[0])
    r = client.post(f"/api/crm/offers/{v['id']}/leveranser", headers=h,
                    json={"rader": [{"line_id": rader[0]["id"], "antal": 140}]})
    assert r.status_code == 422
    assert "bara 100.0 m är kvar" in r.json()["detail"]


def test_tva_etapper_far_inte_tillsammans_overstiga_positionen():
    h = _user()
    _, d, v, rader = _affar(h)
    _valj(h, v, rader[0])
    client.post(f"/api/crm/offers/{v['id']}/leveranser", headers=h,
                json={"rader": [{"line_id": rader[0]["id"], "antal": 70}]})
    r = client.post(f"/api/crm/offers/{v['id']}/leveranser", headers=h,
                    json={"rader": [{"line_id": rader[0]["id"], "antal": 40}]})
    assert r.status_code == 422
    assert "30.0 m är kvar" in r.json()["detail"]


def test_orestat_redovisas_och_antas_aldrig_vara_noll():
    h = _user()
    _, d, v, rader = _affar(h)
    _valj(h, v, rader[0])
    _valj(h, v, rader[1])
    client.post(f"/api/crm/offers/{v['id']}/leveranser", headers=h,
                json={"rader": [{"line_id": rader[0]["id"], "antal": 60}]})
    lst = client.get(f"/api/crm/offers/{v['id']}/leveranser", headers=h).json()
    assert lst["allt_planerat"] is False
    kvar = {o["beskrivning"]: o["kvar"] for o in lst["orestat"]}
    assert kvar["Rör 110"] == 40
    assert kvar["Radiator"] == 8


def test_allt_planerat_nar_summan_gar_ihop():
    h = _user()
    _, d, v, rader = _affar(h)
    for r in rader:
        _valj(h, v, r)
    client.post(f"/api/crm/offers/{v['id']}/leveranser", headers=h, json={"rader": [
        {"line_id": rader[0]["id"], "antal": 100}, {"line_id": rader[1]["id"], "antal": 8}]})
    lst = client.get(f"/api/crm/offers/{v['id']}/leveranser", headers=h).json()
    assert lst["orestat"] == []
    assert lst["allt_planerat"] is True


def test_installd_etapp_frigor_sitt_material():
    h = _user()
    _, d, v, rader = _affar(h)
    _valj(h, v, rader[0])
    e = client.post(f"/api/crm/offers/{v['id']}/leveranser", headers=h,
                    json={"rader": [{"line_id": rader[0]["id"], "antal": 100}]}).json()
    client.patch(f"/api/crm/leveranser/{e['id']}/status", headers=h, json={"status": "installd"})
    lst = client.get(f"/api/crm/offers/{v['id']}/leveranser", headers=h).json()
    assert lst["orestat"][0]["kvar"] == 100          # materialet är ledigt igen


# ------------------------------------------------------------------ arv och avvikelser
def test_etappen_arver_kundens_onskemal():
    h = _user()
    kid, d, v, rader = _affar(h)
    client.put(f"/api/crm/customers/{kid}/logistik", headers=h, json={
        "adress": "Byggvägen 3", "mottagare": "Erik", "markning": "per våning"})
    _valj(h, v, rader[0])
    e = client.post(f"/api/crm/offers/{v['id']}/leveranser", headers=h,
                    json={"rader": [{"line_id": rader[0]["id"], "antal": 10}]}).json()
    assert e["adress"] == "Byggvägen 3"
    assert e["fran_kund"]["adress"] is True


def test_etappens_eget_varde_vinner_och_marks_som_avvikelse():
    h = _user()
    kid, d, v, rader = _affar(h)
    client.put(f"/api/crm/customers/{kid}/logistik", headers=h, json={"adress": "Byggvägen 3"})
    _valj(h, v, rader[0])
    e = client.post(f"/api/crm/offers/{v['id']}/leveranser", headers=h, json={
        "adress": "Tillfällig upplagsplats", "rader": [{"line_id": rader[0]["id"], "antal": 10}]}).json()
    assert e["adress"] == "Tillfällig upplagsplats"
    assert e["fran_kund"]["adress"] is False


def test_fel_veckodag_varnar_men_hindrar_inte():
    h = _user()
    kid, d, v, rader = _affar(h)
    onsdag = dt.date.today() + dt.timedelta(days=(2 - dt.date.today().weekday()) % 7 + 14)
    client.put(f"/api/crm/customers/{kid}/logistik", headers=h, json={"veckodagar": [0]})  # bara måndag
    _valj(h, v, rader[0])
    e = client.post(f"/api/crm/offers/{v['id']}/leveranser", headers=h, json={
        "datum": onsdag.isoformat(), "rader": [{"line_id": rader[0]["id"], "antal": 10}]}).json()
    assert e["status"] == "planerad"                       # den skapas
    assert any("mottagningsdagar" in a for a in e["avvikelser"])


def test_for_kort_varsel_varnar():
    h = _user()
    kid, d, v, rader = _affar(h)
    client.put(f"/api/crm/customers/{kid}/logistik", headers=h, json={"varseltid_dagar": 10})
    _valj(h, v, rader[0])
    e = client.post(f"/api/crm/offers/{v['id']}/leveranser", headers=h, json={
        "datum": IMORGON.isoformat(), "rader": [{"line_id": rader[0]["id"], "antal": 10}]}).json()
    assert any("varsel" in a for a in e["avvikelser"])


def test_utan_logistik_finns_inga_avvikelser():
    h = _user()
    _, d, v, rader = _affar(h, med_kund=False)
    _valj(h, v, rader[0])
    e = client.post(f"/api/crm/offers/{v['id']}/leveranser", headers=h, json={
        "datum": IMORGON.isoformat(), "rader": [{"line_id": rader[0]["id"], "antal": 10}]}).json()
    assert e["avvikelser"] == []


# ------------------------------------------------------------------ status och följesedel
def test_levererad_etapp_gar_inte_att_andra_eller_ta_bort():
    h = _user()
    _, d, v, rader = _affar(h)
    _valj(h, v, rader[0])
    e = client.post(f"/api/crm/offers/{v['id']}/leveranser", headers=h,
                    json={"rader": [{"line_id": rader[0]["id"], "antal": 10}]}).json()
    client.patch(f"/api/crm/leveranser/{e['id']}/status", headers=h, json={"status": "levererad"})
    assert client.patch(f"/api/crm/leveranser/{e['id']}/status", headers=h,
                        json={"status": "planerad"}).status_code == 409
    assert client.delete(f"/api/crm/leveranser/{e['id']}", headers=h).status_code == 409


def test_okand_status_avvisas():
    h = _user()
    _, d, v, rader = _affar(h)
    _valj(h, v, rader[0])
    e = client.post(f"/api/crm/offers/{v['id']}/leveranser", headers=h,
                    json={"rader": [{"line_id": rader[0]["id"], "antal": 10}]}).json()
    assert client.patch(f"/api/crm/leveranser/{e['id']}/status", headers=h,
                        json={"status": "på väg"}).status_code == 422


def test_borttagen_etapp_frigor_materialet():
    h = _user()
    _, d, v, rader = _affar(h)
    _valj(h, v, rader[0])
    e = client.post(f"/api/crm/offers/{v['id']}/leveranser", headers=h,
                    json={"rader": [{"line_id": rader[0]["id"], "antal": 100}]}).json()
    assert client.delete(f"/api/crm/leveranser/{e['id']}", headers=h).status_code == 204
    lst = client.get(f"/api/crm/offers/{v['id']}/leveranser", headers=h).json()
    assert lst["leveranser"] == []
    assert lst["orestat"][0]["kvar"] == 100


def test_foljesedeln_bar_med_lossning_och_kontakt():
    h = _user()
    kid, d, v, rader = _affar(h)
    client.put(f"/api/crm/customers/{kid}/logistik", headers=h, json={
        "adress": "Byggvägen 3", "telefon": "070-1234567", "tid_fran": "07:00",
        "tid_till": "11:00", "lossning": ["bakgavellyft", "truck"], "anvisning": "Ring vid grinden"})
    _valj(h, v, rader[0])
    e = client.post(f"/api/crm/offers/{v['id']}/leveranser", headers=h,
                    json={"rader": [{"line_id": rader[0]["id"], "antal": 40}]}).json()
    f = client.get(f"/api/crm/leveranser/{e['id']}/foljesedel", headers=h).json()
    assert f["lossning"] == ["bakgavellyft", "truck"]
    assert f["telefon"] == "070-1234567"
    assert f["tid"] == "07:00–11:00"
    assert f["kundanvisning"] == "Ring vid grinden"
    assert f["poster"][0]["antal"] == 40


def test_foljesedel_pa_okand_leverans_ger_404():
    h = _user()
    assert client.get("/api/crm/leveranser/finns-inte/foljesedel", headers=h).status_code == 404
