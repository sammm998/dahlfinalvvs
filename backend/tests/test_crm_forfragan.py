"""Förfrågan in, tilldelning och mottagning (steg 1, 12 och 13).

Kvittensen är det som provas hårdast. Utan den vet ingen om en förfrågan ligger och väntar på en
person som aldrig sett den, och det är precis det läckaget steg 13 finns för att täppa till.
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

from app import crm_api, crm_forfragan as F, crm_leads  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.crm_models import CrmInquiry  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (crm_api.router, crm_leads.router, F.router, F.public):
    app.include_router(r)
client = TestClient(app)


def _user(role: str = "säljare", epost: str = "f1@remanis.se"):
    with SessionLocal() as db:
        u = db.query(User).filter(User.email == epost).first()
        if not u:
            u = User(email=epost, password_hash=hash_password("x" * 12), role=role, name=epost)
            db.add(u)
        else:
            u.role = role
        db.commit()
        db.refresh(u)
        return u.id, {"Authorization": "Bearer " + create_token(u)}


GILTIG = {"namn": "Erik Ek", "foretag": "Ek Bygg AB", "epost": "erik@ekbygg.se",
          "ort": "Exempelkunden", "omfattning": "VVS i 24 lägenheter", "varde_hint_sek": 480000}


def _in(h=None):
    if h:
        return client.post("/api/crm/forfragningar", json=GILTIG, headers=h).json()
    return client.post("/api/public/forfragan", json=GILTIG).json()


# ------------------------------------------------------------------ vägen in
def test_publika_formulariet_tar_emot_utan_inloggning():
    r = client.post("/api/public/forfragan", json=GILTIG)
    assert r.status_code == 201
    assert r.json()["mottagen"] is True


def test_publika_svaret_lacker_ingenting_ur_databasen():
    """Oautentiserad väg in: svaret ska inte bära id, status eller något annat att utgå ifrån."""
    j = client.post("/api/public/forfragan", json=GILTIG).json()
    assert set(j) == {"mottagen", "besked"}


def test_utan_epost_och_telefon_avvisas():
    utan = {k: v for k, v in GILTIG.items() if k != "epost"}
    r = client.post("/api/public/forfragan", json=utan)
    assert r.status_code == 422
    assert "går du inte att nå" in r.json()["detail"]


def test_telefon_racker_som_kontaktvag():
    utan = {**{k: v for k, v in GILTIG.items() if k != "epost"}, "telefon": "070-1234567"}
    assert client.post("/api/public/forfragan", json=utan).status_code == 201


def test_taggar_i_namnet_avvisas():
    assert client.post("/api/public/forfragan",
                       json={**GILTIG, "namn": "<script>x</script>"}).status_code == 422


def test_trasig_epost_avvisas():
    assert client.post("/api/public/forfragan",
                       json={**GILTIG, "epost": "inte en adress"}).status_code == 422


def test_okand_kalla_avvisas():
    assert client.post("/api/public/forfragan",
                       json={**GILTIG, "kalla": "duvpost"}).status_code == 422


def test_forfragan_hamnar_inte_i_pipelinen():
    """Obehandlad post ska inte räknas som affär - då blir prognosen oanvändbar."""
    _, h = _user()
    fore = len(client.get("/api/crm/deals", headers=h).json())
    client.post("/api/public/forfragan", json=GILTIG)
    assert len(client.get("/api/crm/deals", headers=h).json()) == fore


def test_handlagd_for_hand_efter_telefonsamtal():
    _, h = _user()
    f = client.post("/api/crm/forfragningar", json={**GILTIG, "kalla": "telefon"}, headers=h).json()
    assert f["kalla"] == "telefon"
    assert f["status"] == "ny"


# ------------------------------------------------------------------ tilldelning
def test_saljaren_far_ta_en_otilldelad_sjalv():
    uid, h = _user("säljare", "f2@remanis.se")
    f = _in(h)
    t = client.post(f"/api/crm/forfragningar/{f['id']}/tilldela", headers=h, json={}).json()
    assert t["tilldelad_id"] == uid
    assert t["status"] == "tilldelad"


def test_saljaren_far_inte_fordela_till_nagon_annan():
    _, h = _user("säljare", "f3@remanis.se")
    annan, _ = _user("säljare", "f4@remanis.se")
    f = _in(h)
    r = client.post(f"/api/crm/forfragningar/{f['id']}/tilldela", headers=h,
                    json={"user_id": annan})
    assert r.status_code == 403


def test_saljchefen_fordelar_till_vem_som_helst():
    _, hc = _user("säljchef", "fc@remanis.se")
    sid, _ = _user("säljare", "f5@remanis.se")
    f = _in(hc)
    t = client.post(f"/api/crm/forfragningar/{f['id']}/tilldela", headers=hc,
                    json={"user_id": sid}).json()
    assert t["tilldelad_id"] == sid
    assert t["tilldelad_av"] == "fc@remanis.se"


def test_saljaren_far_inte_ta_nagon_annans():
    _, hc = _user("säljchef", "fc2@remanis.se")
    sid, _ = _user("säljare", "f6@remanis.se")
    _, h2 = _user("säljare", "f7@remanis.se")
    f = _in(hc)
    client.post(f"/api/crm/forfragningar/{f['id']}/tilldela", headers=hc, json={"user_id": sid})
    assert client.post(f"/api/crm/forfragningar/{f['id']}/tilldela",
                       headers=h2, json={}).status_code == 403


def test_okand_anvandare_avvisas():
    _, hc = _user("säljchef", "fc3@remanis.se")
    f = _in(hc)
    assert client.post(f"/api/crm/forfragningar/{f['id']}/tilldela", headers=hc,
                       json={"user_id": "finns-inte"}).status_code == 404


# ------------------------------------------------------------------ kvittensen
def test_den_tilldelade_kvitterar():
    uid, h = _user("säljare", "f8@remanis.se")
    f = _in(h)
    client.post(f"/api/crm/forfragningar/{f['id']}/tilldela", headers=h, json={})
    m = client.post(f"/api/crm/forfragningar/{f['id']}/ta-emot", headers=h).json()
    assert m["status"] == "mottagen"
    assert m["mottagen_at"]
    assert m["vantat_timmar"] is None


def test_ingen_kvitterar_at_nagon_annan():
    _, hc = _user("säljchef", "fc4@remanis.se")
    sid, _ = _user("säljare", "f9@remanis.se")
    f = _in(hc)
    client.post(f"/api/crm/forfragningar/{f['id']}/tilldela", headers=hc, json={"user_id": sid})
    r = client.post(f"/api/crm/forfragningar/{f['id']}/ta-emot", headers=hc)
    assert r.status_code == 403
    assert "ligger hos" in r.json()["detail"]


def test_otilldelad_gar_inte_att_kvittera():
    _, h = _user("säljare", "f10@remanis.se")
    f = _in(h)
    assert client.post(f"/api/crm/forfragningar/{f['id']}/ta-emot", headers=h).status_code == 409


def test_dubbel_kvittens_avvisas():
    _, h = _user("säljare", "f11@remanis.se")
    f = _in(h)
    client.post(f"/api/crm/forfragningar/{f['id']}/tilldela", headers=h, json={})
    client.post(f"/api/crm/forfragningar/{f['id']}/ta-emot", headers=h)
    assert client.post(f"/api/crm/forfragningar/{f['id']}/ta-emot", headers=h).status_code == 409


def test_okvitterad_efter_grans_marks_ut():
    _, h = _user("säljare", "f12@remanis.se")
    f = _in(h)
    client.post(f"/api/crm/forfragningar/{f['id']}/tilldela", headers=h, json={})
    with SessionLocal() as db:
        rad = db.get(CrmInquiry, f["id"])
        rad.tilldelad_at = dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=9)
        db.commit()
    lst = client.get("/api/crm/forfragningar", headers=h).json()
    min_ = next(x for x in lst["poster"] if x["id"] == f["id"])
    assert min_["ej_kvitterad"] is True
    assert min_["vantat_timmar"] >= 9
    assert lst["okvitterade"] >= 1


def test_nyss_tilldelad_ar_inte_okvitterad():
    _, h = _user("säljare", "f13@remanis.se")
    f = _in(h)
    t = client.post(f"/api/crm/forfragningar/{f['id']}/tilldela", headers=h, json={}).json()
    assert t["ej_kvitterad"] is False


def test_omfordelning_kraver_ny_kvittens():
    """Den nya personen har inte sett förfrågan, så den gamla kvittensen gäller inte."""
    _, hc = _user("säljchef", "fc5@remanis.se")
    sid, hs = _user("säljare", "f14@remanis.se")
    annan, _ = _user("säljare", "f15@remanis.se")
    f = _in(hc)
    client.post(f"/api/crm/forfragningar/{f['id']}/tilldela", headers=hc, json={"user_id": sid})
    client.post(f"/api/crm/forfragningar/{f['id']}/ta-emot", headers=hs)
    t = client.post(f"/api/crm/forfragningar/{f['id']}/tilldela", headers=hc,
                    json={"user_id": annan}).json()
    assert t["mottagen_at"] is None
    assert t["status"] == "tilldelad"


# ------------------------------------------------------------------ vidare
def test_okvitterad_forfragan_blir_inte_affar():
    _, h = _user("säljare", "f16@remanis.se")
    f = _in(h)
    client.post(f"/api/crm/forfragningar/{f['id']}/tilldela", headers=h, json={})
    r = client.post(f"/api/crm/forfragningar/{f['id']}/omvandla", headers=h, json={"till": "affar"})
    assert r.status_code == 409
    assert "Ta emot förfrågan först" in r.json()["detail"]


def test_omvandling_till_affar_efter_kvittens():
    uid, h = _user("säljare", "f17@remanis.se")
    f = _in(h)
    client.post(f"/api/crm/forfragningar/{f['id']}/tilldela", headers=h, json={})
    client.post(f"/api/crm/forfragningar/{f['id']}/ta-emot", headers=h)
    o = client.post(f"/api/crm/forfragningar/{f['id']}/omvandla", headers=h,
                    json={"till": "affar", "titel": "Exempelkunden etapp 1", "varde_sek": 480000}).json()
    assert o["status"] == "omvandlad"
    affar = client.get(f"/api/crm/deals/{o['skapad_id']}", headers=h).json()
    assert affar["title"] == "Exempelkunden etapp 1"
    assert affar["value_sek"] == 480000
    assert affar["stage"] == "Förfrågan"


def test_omvandling_till_lead():
    _, h = _user("säljare", "f18@remanis.se")
    f = _in(h)
    client.post(f"/api/crm/forfragningar/{f['id']}/tilldela", headers=h, json={})
    client.post(f"/api/crm/forfragningar/{f['id']}/ta-emot", headers=h)
    o = client.post(f"/api/crm/forfragningar/{f['id']}/omvandla", headers=h,
                    json={"till": "lead"}).json()
    assert o["typ"] == "lead"
    assert o["lead_id"]


def test_dubbel_omvandling_avvisas():
    _, h = _user("säljare", "f19@remanis.se")
    f = _in(h)
    client.post(f"/api/crm/forfragningar/{f['id']}/tilldela", headers=h, json={})
    client.post(f"/api/crm/forfragningar/{f['id']}/ta-emot", headers=h)
    client.post(f"/api/crm/forfragningar/{f['id']}/omvandla", headers=h, json={"till": "lead"})
    assert client.post(f"/api/crm/forfragningar/{f['id']}/omvandla", headers=h,
                       json={"till": "lead"}).status_code == 409


def test_avfard_kraver_skal():
    _, h = _user("säljare", "f20@remanis.se")
    f = _in(h)
    assert client.post(f"/api/crm/forfragningar/{f['id']}/avfard", headers=h,
                       json={"skal": ""}).status_code == 422
    a = client.post(f"/api/crm/forfragningar/{f['id']}/avfard", headers=h,
                    json={"skal": "Dubblett av tidigare förfrågan"}).json()
    assert a["status"] == "avfard"


def test_avfardad_tilldelas_inte_om():
    _, h = _user("säljare", "f21@remanis.se")
    f = _in(h)
    client.post(f"/api/crm/forfragningar/{f['id']}/avfard", headers=h, json={"skal": "Fel bransch"})
    assert client.post(f"/api/crm/forfragningar/{f['id']}/tilldela",
                       headers=h, json={}).status_code == 409


def test_listan_kan_filtreras_och_raknar():
    _, h = _user("säljare", "f22@remanis.se")
    _in(h)
    lst = client.get("/api/crm/forfragningar?status=ny", headers=h).json()
    assert all(p["status"] == "ny" for p in lst["poster"])
    assert lst["kvittensgrans_timmar"] == F.KVITTENSGRANS_TIMMAR


def test_okand_status_i_filtret_avvisas():
    _, h = _user("säljare", "f23@remanis.se")
    assert client.get("/api/crm/forfragningar?status=hittepa", headers=h).status_code == 422


def test_okand_forfragan_ger_404():
    _, h = _user("säljare", "f24@remanis.se")
    assert client.post("/api/crm/forfragningar/finns-inte/tilldela",
                       headers=h, json={}).status_code == 404


def test_kalkylatorn_far_lasa_men_inte_andra():
    _, h = _user("säljare", "f25@remanis.se")
    _, hk = _user("kalkylator", "fk@remanis.se")
    f = _in(h)
    assert client.get("/api/crm/forfragningar", headers=hk).status_code == 200
    assert client.post(f"/api/crm/forfragningar/{f['id']}/tilldela",
                       headers=hk, json={}).status_code == 403
