"""Normtid VVS: att räknesättet stämmer, och att inget hittas på.

Det viktigaste provet här är inte att summan blir rätt utan att den uteblir när listan inte säger
något: en dimension över sista raden, en tabell som inte finns, en enhet som ingen tabell har. En
gissad normtid ser ut som ett besked, och är därför värre än inget svar alls.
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

from app import crm_api, normtid, normtid_api  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (crm_api.router, normtid_api.router):
    app.include_router(r)
client = TestClient(app)


def _user(role: str = "member", epost: str = "nt@remanis.se"):
    with SessionLocal() as db:
        u = db.query(User).filter(User.email == epost).first()
        if not u:
            u = User(email=epost, password_hash=hash_password("x" * 12), role=role, name="Normtid")
            db.add(u)
            db.commit()
            db.refresh(u)
        return u, {"Authorization": "Bearer " + create_token(u)}


# ------------------------------------------------------------------ räknesättet
def test_formeln_foljer_listans_eget_rakneatt():
    """timmar = grundtid × mängd × (1 + Σ tillägg) × (1 + avvikelse)."""
    r = normtid.hours(0.24, 120, ["pressfog"], 4.0)
    assert r["grundtid"] == 28.8                      # 0,24 × 120
    assert r["tillagg_pct"] == 15.0                   # pressfog
    assert r["efter_tillagg"] == 33.12                # 28,8 × 1,15
    assert r["timmar"] == 34.445                      # 33,12 × 1,04


def test_flera_tillagg_adderas_inte_multipliceras():
    r = normtid.hours(1.0, 1.0, ["pressfog", "pushfog"], 0.0)
    assert r["tillagg_pct"] == 25.0                   # 15 + 10, inte 1,15 × 1,10
    assert r["timmar"] == 1.25


def test_okant_tillagg_raknas_inte_med():
    assert normtid.hours(1.0, 1.0, ["hittepa"], 0.0)["tillagg_pct"] == 0.0


def test_grundtiden_tas_ur_forsta_raden_som_racker():
    assert normtid.base_time("stammar", 35) == 0.24
    assert normtid.base_time("stammar", 20) == normtid.base_time("stammar", 20)


def test_dimension_over_sista_raden_ger_ingen_tid():
    """Att förlänga sista raden uppåt vore att hitta på en tid."""
    assert normtid.base_time("stammar", 100000) is None


def test_okand_tabell_ger_ingen_tid():
    assert normtid.base_time("finns-inte", 35) is None


# ------------------------------------------------------------------ förslaget
def test_forslaget_skiljer_stam_fran_kopplingsledning():
    assert normtid_api.forslag("Stam KV 35", "m")["tabell"] == "stammar"
    assert normtid_api.forslag("Tappvatten 22", "m")["tabell"] == "kopplingsledning"


def test_forslaget_sager_alltid_skalet():
    for b, e in [("Stam KV", "m"), ("Radiator", "st"), ("Golvvärme", "kvm"), ("Hmm", "lpm")]:
        assert normtid_api.forslag(b, e)["skal"]


def test_forslaget_gissar_inte_pa_okand_enhet():
    f = normtid_api.forslag("Något", "lpm")
    assert f["tabell"] == ""
    assert "för hand" in f["skal"]


def test_kopplingsledning_foreslas_med_forbehall():
    """Mängdningen vet inte om röret är stamledning, så förslaget ber om kontroll."""
    assert "kontrollera" in normtid_api.forslag("Tappvatten 22", "m")["skal"].lower()


# ------------------------------------------------------------------ API
def test_katalogen_har_tabeller_tillagg_och_faktorer():
    _, h = _user()
    k = client.get("/api/normtid/katalog", headers=h).json()
    assert len(k["tables"]) == 13
    assert k["supplements"] and k["factors"]
    assert "Kontrollera mot utgåvan" in k["warning"]


def test_katalogen_kraver_inloggning():
    assert client.get("/api/normtid/katalog").status_code == 401


def test_berakna_delar_upp_i_klara_och_oavgjorda():
    _, h = _user()
    r = client.post("/api/normtid/berakna", headers=h, json={"avvikelse_pct": 0, "poster": [
        {"ref": "a", "beskrivning": "Stam KV 35", "nyckel": 35, "antal": 10, "enhet": "m"},
        {"ref": "b", "beskrivning": "Rör 99999", "nyckel": 99999, "antal": 5, "enhet": "m"},
        {"ref": "c", "beskrivning": "Något", "antal": 1, "enhet": "lpm"},
    ]}).json()
    assert [p["ref"] for p in r["poster"]] == ["a"]
    assert {o["ref"] for o in r["oavgjorda"]} == {"b", "c"}
    assert r["timmar"] == 2.4                          # 0,24 × 10


def test_varje_klar_post_redovisar_sin_kalla():
    _, h = _user()
    p = client.post("/api/normtid/berakna", headers=h, json={"poster": [
        {"ref": "a", "beskrivning": "Stam KV 35", "nyckel": 35, "antal": 1, "enhet": "m"}]}).json()["poster"][0]
    assert p["kalla"]
    assert p["tabell_titel"] == "Stammar"


def test_oavgjord_post_sager_varfor():
    _, h = _user()
    o = client.post("/api/normtid/berakna", headers=h, json={"poster": [
        {"ref": "b", "beskrivning": "Rör", "nyckel": 99999, "antal": 1, "enhet": "m"}]}).json()["oavgjorda"][0]
    assert "ingen rad" in o["varfor"]


def test_tom_berakning_ger_ingen_varning_om_boken():
    _, h = _user()
    assert client.post("/api/normtid/berakna", headers=h, json={"poster": []}).json()["varning"] == ""


# ------------------------------------------------------------------ på en offert
def _offert(h):
    d = client.post("/api/crm/deals", json={"title": "Normtid", "customer": "Kund AB"}, headers=h).json()
    v = client.post(f"/api/crm/deals/{d['id']}/offers", headers=h, json={"titel": "O", "rader": [
        {"beskrivning": "Stam KV 35", "antal": 120, "enhet": "m", "inkop_sek": 100,
         "marginal_procent": 10, "key": "stam"},
        {"beskrivning": "Radiator Purmo C21", "antal": 8, "enhet": "st", "inkop_sek": 2000,
         "marginal_procent": 10, "key": "rad"},
    ]}).json()
    return d, v


def test_offertens_rader_far_forslag_per_rad():
    _, h = _user()
    _, v = _offert(h)
    p = client.get(f"/api/normtid/offers/{v['id']}/forslag", headers=h).json()["poster"]
    tabeller = {r["beskrivning"]: r["tabell"] for r in p}
    assert tabeller["Stam KV 35"] == "stammar"
    assert tabeller["Radiator Purmo C21"] == "radiatorer"


def test_forslag_for_okand_offert_ger_404():
    _, h = _user()
    assert client.get("/api/normtid/offers/finns-inte/forslag", headers=h).status_code == 404


def test_tiden_skrivs_pa_raderna_bara_nar_spara_ar_satt():
    _, h = _user()
    _, v = _offert(h)
    rader = client.get(f"/api/normtid/offers/{v['id']}/forslag", headers=h).json()["poster"]
    stam = next(r for r in rader if r["tabell"] == "stammar")
    kropp = {"avvikelse_pct": 0, "poster": [
        {"ref": stam["ref"], "beskrivning": stam["beskrivning"], "tabell": "stammar",
         "nyckel": 35, "antal": 120, "enhet": "m", "tillagg": ["pressfog"]}]}

    torr = client.post(f"/api/normtid/offers/{v['id']}/tid", headers=h, json=kropp).json()
    assert torr["timmar"] == 33.12
    assert "sparade_rader" not in torr

    vat = client.post(f"/api/normtid/offers/{v['id']}/tid", headers=h,
                      json={**kropp, "spara": True}).json()
    assert vat["sparade_rader"] == 1

    from app.crm_models import CrmOfferLine
    with SessionLocal() as db:
        assert db.get(CrmOfferLine, stam["ref"]).timmar == 33.12


def test_tid_pa_okand_offert_ger_404():
    _, h = _user()
    assert client.post("/api/normtid/offers/finns-inte/tid", headers=h,
                       json={"poster": []}).status_code == 404


def test_kalkylatorn_far_rakna_men_inte_spara():
    _, h = _user("kalkylator", "kalk@remanis.se")
    _, hm = _user()
    _, v = _offert(hm)
    kropp = {"poster": [{"ref": "a", "beskrivning": "Stam KV 35", "nyckel": 35,
                         "antal": 1, "enhet": "m"}]}
    assert client.post(f"/api/normtid/offers/{v['id']}/tid", headers=h, json=kropp).status_code == 200
    assert client.post(f"/api/normtid/offers/{v['id']}/tid", headers=h,
                       json={**kropp, "spara": True}).status_code == 403


def test_snapshotet_rors_inte_av_tidsberakningen():
    """Snapshotet är frusen kundtext; timmarna hör till vad säljaren räknar med."""
    _, h = _user()
    _, v = _offert(h)
    from app.crm_models import CrmOfferVersion
    with SessionLocal() as db:
        fore = db.get(CrmOfferVersion, v["id"]).snapshot_sha256
    rader = client.get(f"/api/normtid/offers/{v['id']}/forslag", headers=h).json()["poster"]
    client.post(f"/api/normtid/offers/{v['id']}/tid", headers=h, json={"spara": True, "poster": [
        {"ref": rader[0]["ref"], "beskrivning": rader[0]["beskrivning"], "tabell": "stammar",
         "nyckel": 35, "antal": 120, "enhet": "m"}]})
    with SessionLocal() as db:
        assert db.get(CrmOfferVersion, v["id"]).snapshot_sha256 == fore
