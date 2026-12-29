"""Orderläggningen: sök med kundens pris, tillbehör och alternativ med skäl, köps ofta tillsammans och kunden brukar
köpa, kreditkollen mot M3 (stopp, kreditprövning, godkänd), orderfilen och kundens historik. Katalogen, kunden och
M3-raderna här är påhittade."""
import os
import tempfile
import uuid

_TMP = tempfile.mkdtemp(prefix="orderverktyg-")
os.environ.setdefault("VVS_DATABASE_URL", f"sqlite:///{_TMP}/o.db")
os.environ.setdefault("VVS_STORAGE_ROOT", os.path.join(_TMP, "storage"))
os.environ.setdefault("VVS_SECRET_KEY", "test-secret-for-orderverktyg-0123456789abcdef")

import pytest  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import m3_feed, order_tool  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.crm_models import CrmActivity, CrmCustomer  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
app.include_router(order_tool.router)
app.include_router(m3_feed.router)
client = TestClient(app)

K = "Kopparrör och Koppardelar – "
WC = "WCstolar Bidéer Urinaler – "
GB = "Betäckningar och Brunnar – "
KATALOG = [
    {"a": "9100001", "n": "Kopparrör halvhårda 22x1,0", "gr": K + "Kopparrör halvhårda Exempel", "p": 100.0, "k": "K", "e": "m"},
    {"a": "9100002", "n": "Presskoppling muff 22", "gr": K + "Presskopplingar koppar M Altech", "p": 20.0, "k": "K", "e": "st"},
    {"a": "9100003", "n": "Presskoppling muff 15", "gr": K + "Presskopplingar koppar M Altech", "p": 15.0, "k": "K", "e": "st"},
    {"a": "9100004", "n": "Rörklammer 22 mm", "gr": "Fästdetaljer Isolering – Rörklammer och tillbehör", "p": 5.0, "k": "F", "e": "st"},
    {"a": "9200001", "n": "WC-stol Exempel vit", "gr": WC + "WC-stolar Exempelfabrikat", "p": 2000.0, "k": "W", "e": "st"},
    {"a": "9200002", "n": "WC-sits Exempel mjuk", "gr": WC + "WCsitsar Alterna", "p": 300.0, "k": "W", "e": "st"},
    {"a": "9200003", "n": "WC-stol Alterna Exempel", "gr": WC + "WC-stolar Alterna", "p": 1500.0, "k": "W", "e": "st"},
    {"a": "9200004", "n": "WC-stol Enkel", "gr": WC + "WC-stolar Exempelfabrikat", "p": 1000.0, "k": "W", "e": "st"},
    {"a": "9300001", "n": "Golvbrunn Exempel 150", "gr": GB + "Golvbrunnar Exempel", "p": 500.0, "k": "G", "e": "st"},
    {"a": "9300002", "n": "Klämring 150 ställbar", "gr": GB + "Golvbrunnar tbh. Exempel", "p": 80.0, "k": "G", "e": "st"},
    {"a": "9300003", "n": "Vattenlås för golvbrunn 150", "gr": GB + "Golvbrunnar tbh. Exempel", "p": 120.0, "k": "G", "e": "st"},
]
order_tool.katalog_rader = lambda: KATALOG
order_tool.artikelbok = lambda: {r["a"]: r for r in KATALOG}
order_tool.villkor = lambda kundnr: {"rabatter": {"K": 10.0, "W": 20.0}, "netto": {"9300001": 450.0}} if kundnr else None
order_tool.korsreferens = lambda: []


def _user(role="member"):
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@order.test", password_hash=hash_password("x" * 12), role=role, name="Person " + role)
        db.add(u); db.commit(); db.refresh(u)
        return {"Authorization": f"Bearer {create_token(u)}"}


ADMIN, SALJ, SALJ2, CHEF, KALK = _user("admin"), _user(), _user(), _user("säljchef"), _user("kalkylator")


def _m3(rader: str) -> None:
    head = "OKCUNO;OKCUNM;OKBLCD;OKCRLM;OKTBLG;OKTOIN;OKTDIN;OKCRL3\r\n"
    r = client.post("/api/crm/m3/flode", headers=ADMIN, files={"fil": ("m3.csv", (head + rader).encode(), "text/csv")})
    assert r.status_code == 200, r.text


@pytest.fixture(autouse=True)
def _m3_kunder():
    """Grundkatalogen och tre M3-kunder före varje test, även om ett annat test laddat upp en egen bok."""
    client.delete("/api/crm/m3/katalog", headers=ADMIN)
    _m3("50001;Exempel Rör & Värme AB;0;10000;2000;1000;0;0\r\n"
        "50002;Exempel Spärrad AB;2;10000;0;0;0;0\r\n"
        "50003;Exempel Förfallen AB;0;0;0;0;5000;1000\r\n")


def _order(kundnr, rader, h=SALJ, **lev):
    r = client.post("/api/order/ordrar", headers=h, json={"kundnr": kundnr, "rader": [{"artikel": a, "antal": n} for a, n in rader],
                                                           "leverans": {"adress": "Exempelgatan 1, 411 01 Göteborg", **lev}})
    assert r.status_code == 200, r.text
    return r.json()


def test_sok_ger_kundens_pris_och_ranker_gruppen():
    r = client.get("/api/order/artiklar?q=kopparrör 22&kundnr=50001", headers=SALJ).json()["artiklar"]
    assert r[0]["artikel"] == "9100001" and r[0]["brutto"] == 100.0 and r[0]["netto"] == 90.0 and r[0]["rabatt_pct"] == 10.0
    g = client.get("/api/order/artiklar?q=golvbrunn&kundnr=50001", headers=SALJ).json()["artiklar"]
    assert g[0]["artikel"] == "9300001" and g[0]["netto"] == 450.0 and g[0]["pris_enligt"] == "kundens nettopris"
    assert client.get("/api/order/artiklar?q=9200002", headers=SALJ).json()["artiklar"][0]["eget_marke"] is True


def test_forslagen_har_tillbehor_i_ratt_dimension_och_alternativ_med_skal():
    f = client.post("/api/order/forslag", headers=SALJ, json={"kundnr": "50001", "rader": [
        {"artikel": "9100001", "antal": 10}, {"artikel": "9200001", "antal": 1}, {"artikel": "9300001", "antal": 1}]}).json()["forslag"]
    per = {}
    for x in f:
        per.setdefault((x["typ"], x["for"]), []).append(x)
    kopp = [x["artikel"]["artikel"] for x in per[("tillbehor", "9100001")]]
    assert "9100002" in kopp and "9100003" not in kopp and "9100004" in kopp      # muff 22, inte 15; klammer 22
    assert any("dimension 22" in x["varfor"] for x in per[("tillbehor", "9100001")])
    assert [x["artikel"]["artikel"] for x in per[("tillbehor", "9200001")]] == ["9200002"]
    alt = {x["rubrik"]: x["artikel"]["artikel"] for x in per[("alternativ", "9200001")]}
    assert alt == {"Eget märke": "9200003", "Billigare i samma grupp": "9200004"}
    assert "50 % lägre" in [x for x in per[("alternativ", "9200001")] if x["rubrik"].startswith("Billigare")][0]["varfor"]
    gb = {x["artikel"]["artikel"] for x in per[("tillbehor", "9300001")]}
    assert gb == {"9300002", "9300003"}
    assert all(x["artikel"]["artikel"] not in ("9100001", "9200001", "9300001") for x in f)    # inget som redan är på ordern


def test_order_som_ryms_laggs_loggas_och_blir_en_orderfil():
    o = _order("50001", [("9100001", 10), ("9100002", 4)], projektmarkning="Exempelhuset")
    assert o["nummer"].startswith("O-") and o["status"] == "utkast" and o["summa"] == 10 * 90.0 + 4 * 18.0
    assert o["kundnamn"] == "Exempel Rör & Värme AB" and o["customer_id"]
    lagd = client.post(f"/api/order/ordrar/{o['id']}/lagg", headers=SALJ).json()
    assert lagd["status"] == "lagd" and lagd["kredit"]["niva"] == "ok"            # 3000 utnyttjat + 972 < 10000
    with SessionLocal() as db:
        assert db.query(CrmActivity).filter(CrmActivity.customer_id == o["customer_id"], CrmActivity.utfall == f"Order {o['nummer']}").count() == 1
    fil = client.get(f"/api/order/ordrar/{o['id']}/orderfil", headers=SALJ).text.splitlines()
    assert fil[0] == "Rad;Pos;Artikel (RSK);Benämning;Antal;Enhet;Pris (kr);Kundnummer;Projektmärkning;Leveransadress;Leveransdatum"
    assert fil[1].split(";")[2:9] == ["9100001", "Kopparrör halvhårda 22x1,0", "10", "m", "90.0", "50001", "Exempelhuset"]
    assert client.put(f"/api/order/ordrar/{o['id']}", headers=SALJ, json={"kundnr": "50001", "rader": []}).status_code == 409
    assert client.post(f"/api/order/ordrar/{o['id']}/skickad", headers=SALJ).json()["status"] == "skickad"


def test_over_limiten_gar_till_kreditprovning_som_saljchefen_godkanner():
    o = _order("50001", [("9200001", 5)])                                          # 5 x 1600 = 8000, 3000 + 8000 > 10000
    p = client.post(f"/api/order/ordrar/{o['id']}/lagg", headers=SALJ).json()
    assert p["status"] == "kreditprovning" and p["kredit"]["niva"] == "varning"
    assert any("kreditlimiten" in s for s in p["kredit"]["skal"])
    assert client.post(f"/api/order/ordrar/{o['id']}/godkann", headers=SALJ).status_code == 403
    g = client.post(f"/api/order/ordrar/{o['id']}/godkann", headers=CHEF).json()
    assert g["status"] == "lagd" and g["godkand_av"] == "Person säljchef"


def test_helt_sparrad_stoppas_och_forfallet_over_limit_3_provas():
    s = _order("50002", [("9100002", 1)])
    r = client.post(f"/api/order/ordrar/{s['id']}/lagg", headers=SALJ)
    assert r.status_code == 409 and "spärrad" in r.json()["detail"]
    f = _order("50003", [("9100002", 1)])
    p = client.post(f"/api/order/ordrar/{f['id']}/lagg", headers=SALJ).json()
    assert p["status"] == "kreditprovning" and any("limit 3" in x for x in p["kredit"]["skal"])
    okand = _order("59999", [("9100002", 1)])
    assert client.post(f"/api/order/ordrar/{okand['id']}/lagg", headers=SALJ).json()["kredit"]["niva"] == "okand"


def test_kops_ofta_tillsammans_och_kunden_brukar_kopa_ur_tidigare_order():
    for _ in range(3):
        o = _order("50001", [("9300001", 1), ("9300002", 1), ("9200002", 1)], h=SALJ2)
        client.post(f"/api/order/ordrar/{o['id']}/lagg", headers=SALJ2)
    f = client.post("/api/order/forslag", headers=SALJ, json={"kundnr": "50001", "rader": [{"artikel": "9300001", "antal": 1}]}).json()["forslag"]
    tills = [x for x in f if x["typ"] == "tillsammans"]
    assert {x["artikel"]["artikel"] for x in tills} >= {"9300002", "9200002"}
    assert tills[0]["varfor"].startswith("Stod på 3 av 3 order")
    brukar = {x["artikel"]["artikel"]: x for x in f if x["typ"] == "brukar"}
    assert "9200002" in brukar and "gånger" in brukar["9200002"]["varfor"]
    kund = client.get("/api/order/kund?kundnr=50001", headers=SALJ).json()
    assert kund["m3"] and kund["kredit"]["limit"] == 10000.0 and kund["brukar"] and kund["ordrar"]


def test_roller_kalkylatorn_laser_saljaren_ser_sina_egna():
    assert client.post("/api/order/ordrar", headers=KALK, json={"kundnr": "50001", "rader": []}).status_code == 403
    egen = _order("50001", [("9100002", 1)], h=SALJ2)
    assert client.get(f"/api/order/ordrar/{egen['id']}", headers=SALJ).status_code == 404
    assert client.get(f"/api/order/ordrar/{egen['id']}", headers=CHEF).status_code == 200
    mina = client.get("/api/order/ordrar", headers=SALJ2).json()
    assert all(x["skapad_av"] == "Person member" for x in mina["ordrar"]) and mina["kan_godkanna"] is False
    assert client.get("/api/order/ordrar", headers=CHEF).json()["kan_godkanna"] is True
    k = client.get("/api/order/kunder?q=Exempel", headers=SALJ).json()["kunder"]
    sp = [x for x in k if x["kundnr"] == "50002"][0]
    assert sp["m3"] and sp["sparr"] == 2
