"""Luckorna i CRM-flödet: synlighet per roll, svarsdatum, ägarbyte, tilldelning med lås, stabila positions-ID,
beställning en gång per version, leveranskostnader och datumflytt, prisanpassning per kalkylgrupp, gränser som
inställning, fråga i stället för beslut, och krigskassan."""
import os
import tempfile
import uuid

_TMP = tempfile.mkdtemp(prefix="crm-uppdrag-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/crm.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-uppdrag-0123456789abcdef"

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import crm_api, crm_forfragan, crm_leverans, crm_positioner, crm_prisanpassning, crm_uppdrag  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.crm_models import CrmTask  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (crm_api.router, crm_positioner.router, crm_uppdrag.router, crm_leverans.router,
          crm_prisanpassning.router, crm_forfragan.router):
    app.include_router(r)
client = TestClient(app)


def _user(role="member"):
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@uppdrag.test", password_hash=hash_password("x" * 12),
                 role=role, name="Person " + role)
        db.add(u); db.commit(); db.refresh(u)
        return u.id, u.email, {"Authorization": f"Bearer {create_token(u)}"}


def _rader(n=4, utan_pris=()):
    return [{"rsk": f"{2000000 + i}", "beskrivning": f"Pos {i}", "antal": 10, "enhet": "st",
             "inkop_sek": 0 if i in utan_pris else 100 * i, "marginal_procent": 20, "key": f"k{i}",
             "kalkylgrupp": "Rör" if i % 2 else "Ventiler", "fabrikat": "A"}
            for i in range(1, n + 1)]


def _affar(h, rader=None, kund=None):
    d = client.post("/api/crm/deals", json={"title": "Affär " + uuid.uuid4().hex[:5],
                                            "customer": kund or "Kund " + uuid.uuid4().hex[:5],
                                            "svarsdatum": "2027-01-15"}, headers=h).json()
    v = client.post(f"/api/crm/deals/{d['id']}/offers", json={"titel": "O", "rader": rader or _rader()}, headers=h)
    assert v.status_code in (200, 201), v.text
    return d, v.json()


def _poster(h, vid):
    return client.get(f"/api/crm/offers/{vid}/lines", headers=h).json()["poster"]


def test_svarsdatum_och_agarbyte_med_historik():
    _, _, chef = _user("säljchef")
    sid, _, h = _user()
    s2, _, h2 = _user()
    d = client.post("/api/crm/deals", json={"title": "Svar", "svarsdatum": "2027-02-01"}, headers=h).json()
    assert d["svarsdatum"] == "2027-02-01" and d["owner_id"] == sid
    client.post(f"/api/crm/deals/{d['id']}/tasks", json={"title": "Ring"}, headers=h)
    # säljaren själv får inte flytta affären
    assert client.patch(f"/api/crm/deals/{d['id']}", json={"owner_id": s2}, headers=h).status_code == 403
    r = client.patch(f"/api/crm/deals/{d['id']}", json={"owner_id": s2}, headers=chef)
    assert r.status_code == 200 and r.json()["owner_id"] == s2
    j = client.get(f"/api/crm/deals/{d['id']}", headers=h2).json()
    assert any("flyttad" in e["text"] for e in j["timeline"])
    with SessionLocal() as db:
        assert {t.owner_id for t in db.query(CrmTask).filter(CrmTask.deal_id == d["id"]).all()} == {s2}
    # den förra säljaren ser den inte längre
    assert client.get(f"/api/crm/deals/{d['id']}", headers=h).status_code == 404


def test_forfragningar_och_kunder_filtreras_per_roll():
    a, _, ha = _user()
    b, _, hb = _user()
    _, _, chef = _user("säljchef")
    f1 = client.post("/api/crm/forfragningar", json={"namn": "En", "telefon": "1", "projekt": "Kv. Exempel",
                                                     "svarsdatum": "2027-03-01"}, headers=chef).json()
    f2 = client.post("/api/crm/forfragningar", json={"namn": "Två", "telefon": "2"}, headers=chef).json()
    assert f1["projekt"] == "Kv. Exempel" and f1["svarsdatum"] == "2027-03-01"
    client.post(f"/api/crm/forfragningar/{f1['id']}/tilldela", json={"user_id": a}, headers=chef)
    client.post(f"/api/crm/forfragningar/{f2['id']}/tilldela", json={"user_id": b}, headers=chef)
    ids_a = {p["id"] for p in client.get("/api/crm/forfragningar", headers=ha).json()["poster"]}
    assert f1["id"] in ids_a and f2["id"] not in ids_a
    ids_chef = {p["id"] for p in client.get("/api/crm/forfragningar", headers=chef).json()["poster"]}
    assert {f1["id"], f2["id"]} <= ids_chef

    kund_b = "Kund B " + uuid.uuid4().hex[:4]
    client.post("/api/crm/deals", json={"title": "B", "customer": kund_b}, headers=hb)
    assert kund_b not in {c["name"] for c in client.get("/api/crm/customers", headers=ha).json()}
    assert kund_b in {c["name"] for c in client.get("/api/crm/customers", headers=hb).json()}
    assert kund_b in {c["name"] for c in client.get("/api/crm/customers", headers=chef).json()}


def test_tilldelning_kraver_pris_och_laser_tills_aterlamning():
    _, kal_epost, kal = _user("kalkylator")
    sid, _, h = _user()
    d, v = _affar(kal, rader=_rader(utan_pris=(3,)))
    r = client.post(f"/api/crm/deals/{d['id']}/tilldela", json={"saljare_id": sid}, headers=kal)
    assert r.status_code == 409 and "3" in r.json()["detail"]
    # säljaren kan inte tilldela
    assert client.post(f"/api/crm/deals/{d['id']}/tilldela", json={"saljare_id": sid}, headers=h).status_code in (403, 404)
    lid = {p["pos"]: p["id"] for p in _poster(kal, v["id"])}["3"]
    assert client.patch(f"/api/crm/offers/{v['id']}/lines/{lid}/ej-offererad", json={"ej_offererad": True},
                        headers=kal).status_code == 200
    r = client.post(f"/api/crm/deals/{d['id']}/tilldela",
                    json={"saljare_id": sid, "svarsdatum": "2027-01-20", "fragor": "Gäller ritning rev B?"},
                    headers=kal)
    assert r.status_code == 200, r.text
    j = client.get(f"/api/crm/deals/{d['id']}", headers=h).json()
    assert j["last_mangd"] and j["svarsdatum"] == "2027-01-20" and j["owner_id"] == sid
    with SessionLocal() as db:
        t = db.query(CrmTask).filter(CrmTask.deal_id == d["id"], CrmTask.owner_id == sid).one()
        assert "2027-01-20" in t.title and t.due_at is not None
    # låst: säljaren gör ingen ny version och lägger inga alternativ
    assert client.post(f"/api/crm/deals/{d['id']}/offers", json={"titel": "O2", "rader": _rader()},
                       headers=h).status_code == 409
    bas = _poster(h, v["id"])[0]["id"]
    assert client.post(f"/api/crm/offers/{v['id']}/alternativ",
                       json={"alternativ_till": bas, "beskrivning": "Alt", "pris_sek": 10},
                       headers=h).status_code == 409
    r = client.post(f"/api/crm/deals/{d['id']}/lamna-tillbaka", json={"kommentar": "Fel dimension pos 2"}, headers=h)
    assert r.status_code == 200 and not r.json()["last_mangd"]
    with SessionLocal() as db:
        kal_id = db.query(User).filter(User.email == kal_epost).one().id
        assert db.query(CrmTask).filter(CrmTask.deal_id == d["id"], CrmTask.owner_id == kal_id).count() == 1
    assert client.post(f"/api/crm/deals/{d['id']}/offers", json={"titel": "O2", "rader": _rader()},
                       headers=h).status_code in (200, 201)


def test_positions_id_ar_stabilt_over_versioner():
    _, _, h = _user()
    d, v1 = _affar(h)
    rader2 = list(reversed(_rader())) + [{"rsk": "2999999", "beskrivning": "Ny", "antal": 1, "enhet": "st",
                                          "inkop_sek": 5, "marginal_procent": 0, "key": "ny"}]
    v2 = client.post(f"/api/crm/deals/{d['id']}/offers", json={"titel": "O", "rader": rader2}, headers=h).json()
    p1 = {p["beskrivning"]: p["pos_id"] for p in _poster(h, v1["id"])}
    p2 = {p["beskrivning"]: p["pos_id"] for p in _poster(h, v2["id"])}
    assert all(p1[k] == p2[k] for k in p1)
    assert p2["Ny"] and p2["Ny"] not in p1.values()
    assert len(set(p2.values())) == len(p2)


def test_bestallning_en_gang_per_version_med_andrat_antal():
    _, _, h = _user()
    d, v = _affar(h)
    poster = _poster(h, v["id"])
    for p in poster[:2]:
        client.patch(f"/api/crm/offers/{v['id']}/lines/{p['id']}/val", json={"vald": True}, headers=h)
    r = client.patch(f"/api/crm/offers/{v['id']}/lines/{poster[0]['id']}/antal", json={"antal": 4}, headers=h)
    assert r.status_code == 200
    u = client.get(f"/api/crm/offers/{v['id']}/bestallningsunderlag", headers=h).json()
    forsta = next(p for p in u["poster"] if p["pos_id"] == poster[0]["pos_id"])
    assert forsta["antal"] == 4 and forsta["avviker"] and forsta["pris_sek"] == round(poster[0]["pris_sek"] * 4 / 10)
    r1 = client.post(f"/api/crm/offers/{v['id']}/bestallning", headers=h)
    r2 = client.post(f"/api/crm/offers/{v['id']}/bestallning", headers=h)
    assert r1.status_code == 201 and r2.status_code == 200
    assert r1.json()["id"] == r2.json()["id"] and r2.json()["redan_registrerad"]
    assert len(client.get(f"/api/crm/deals/{d['id']}/bestallningar", headers=h).json()["poster"]) == 1
    # efter registreringen ändras inte antalet
    assert client.patch(f"/api/crm/offers/{v['id']}/lines/{poster[1]['id']}/antal", json={"antal": 1},
                        headers=h).status_code == 409
    # 09.02: det beställda är sålt, resten är öppet
    efter = {p["id"]: p for p in _poster(h, v["id"])}
    assert [efter[p["id"]]["status"] for p in poster[:2]] == ["sald", "sald"]
    assert all(efter[p["id"]]["status"] == "oppen" for p in poster[2:])
    # 08.18: orderfilen bär projektmärkningen på varje rad
    fil = client.get(f"/api/crm/orders/{r1.json()['id']}/orderfil", headers=h).text.splitlines()
    assert fil[0].endswith("Kundnummer;Projektmärkning;Leveransadress;Leveransdatum")
    assert len(fil) == 3 and all(rad.split(";")[8] == d["title"] for rad in fil[1:])


def test_leveranskostnad_datumflytt_och_kundanpassad_logistik():
    _, _, h = _user()
    d, v = _affar(h)
    p = _poster(h, v["id"])[0]
    client.patch(f"/api/crm/offers/{v['id']}/lines/{p['id']}/val", json={"vald": True}, headers=h)
    e = client.post(f"/api/crm/offers/{v['id']}/leveranser", json={"datum": "2027-04-01",
                    "rader": [{"line_id": p["id"], "antal": 5}]}, headers=h)
    assert e.status_code == 201, e.text
    did = e.json()["id"]
    assert client.post(f"/api/crm/leveranser/{did}/kostnader", json={"typ": "inbarning", "belopp_sek": 1500},
                       headers=h).status_code == 201
    assert client.post(f"/api/crm/leveranser/{did}/kostnader", json={"typ": "fel", "belopp_sek": 1},
                       headers=h).status_code == 422
    assert client.get(f"/api/crm/leveranser/{did}/kostnader", headers=h).json()["summa_sek"] == 1500
    r = client.patch(f"/api/crm/leveranser/{did}/datum", json={"datum": "2027-05-02", "orsak": "Byggtiden ändrad"},
                     headers=h)
    assert r.status_code == 200 and r.json()["datum"] == "2027-05-02"
    r = client.patch(f"/api/crm/deals/{d['id']}", json={"kundanpassad_logistik": "ja"}, headers=h)
    assert r.json()["kundanpassad_logistik"] == "ja"
    assert client.patch(f"/api/crm/deals/{d['id']}", json={"kundanpassad_logistik": "kanske"},
                        headers=h).status_code == 422


def test_prisanpassning_per_kalkylgrupp_och_granser_som_installning():
    _, _, admin = _user("admin")
    _, _, h = _user()
    d, v = _affar(h)
    sim = client.post(f"/api/crm/offers/{v['id']}/simulera", json={"procent": 10, "kalkylgrupp": "Rör"},
                      headers=h).json()
    rorsumma = sum(p["pris_sek"] for p in _poster(h, v["id"]) if p["varugrupp"] == "Rör")
    assert abs(sim["rabatt_sek"] - rorsumma * 0.10) <= 2
    assert {g["kalkylgrupp"] for g in sim["kalkylgrupper"]} == {"Rör", "Ventiler"}
    assert client.post(f"/api/crm/offers/{v['id']}/simulera", json={"procent": 1, "kalkylgrupp": "Saknas"},
                       headers=h).status_code == 422
    # admin sänker säljarens gräns till 0 %: samma begäran måste nu godkännas
    assert client.put("/api/crm/prisanpassning/granser", json={"granser": {"säljare": {"procent": 0, "belopp_sek": 0}}},
                      headers=h).status_code == 403
    r = client.put("/api/crm/prisanpassning/granser", json={"granser": {"säljare": {"procent": 0, "belopp_sek": 0}}},
                   headers=admin)
    assert r.status_code == 200 and r.json()["alla"]["säljare"]["procent"] == 0
    p = client.post(f"/api/crm/offers/{v['id']}/prisanpassning", json={"procent": 1, "kalkylgrupp": "Rör",
                    "motiv": "Konkurrens"}, headers=h).json()
    assert p["status"] == "vantar" and p["kalkylgrupp"] == "Rör"
    client.put("/api/crm/prisanpassning/granser", json={"granser": {"säljare": {"procent": 5, "belopp_sek": 25000}}},
               headers=admin)


def test_fraga_och_krigskassa():
    _, chef_epost, chef = _user("säljchef")
    sid, epost, h = _user()
    d, v = _affar(h)
    r = client.post(f"/api/crm/offers/{v['id']}/prisanpassning", json={"procent": 2, "ur_krigskassa": True,
                    "motiv": "Strategisk kund"}, headers=h)
    assert r.status_code == 409          # ingen kassa tilldelad
    assert client.put("/api/crm/krigskassa", json={"tilldelat_sek": 100000}, headers=h).status_code == 403
    assert client.put("/api/crm/krigskassa", json={"tilldelat_sek": 100000, "period": "2027"},
                      headers=chef).json()["tillgangligt_sek"] == 100000
    p = client.post(f"/api/crm/offers/{v['id']}/prisanpassning", json={"procent": 2, "ur_krigskassa": True,
                    "motiv": "Strategisk kund"}, headers=h).json()
    assert p["status"] == "vantar" and p["ur_krigskassa"]
    k = client.get("/api/crm/krigskassa", headers=h).json()
    assert k["reserverat_sek"] == int(p["rabatt_sek"]) and k["anvant_sek"] == 0
    # säljchefen frågar först
    r = client.post(f"/api/crm/prisanpassningar/{p['id']}/fraga", json={"text": "Vilken konkurrent?"}, headers=chef)
    assert r.status_code == 200 and r.json()["status"] == "vantar"
    with SessionLocal() as db:
        assert db.query(CrmTask).filter(CrmTask.owner_id == sid, CrmTask.rule == "prisanpassning_fraga").count() == 1
    assert client.post(f"/api/crm/prisanpassningar/{p['id']}/svar", json={"text": "Konkurrent X"},
                       headers=h).json()["svar"] == "Konkurrent X"
    assert client.post(f"/api/crm/prisanpassningar/{p['id']}/godkann", json={}, headers=chef).status_code == 200
    k = client.get("/api/crm/krigskassa", headers=h).json()
    assert k["reserverat_sek"] == 0 and k["anvant_sek"] == int(p["rabatt_sek"])
    assert k["tillgangligt_sek"] == 100000 - int(p["rabatt_sek"])
