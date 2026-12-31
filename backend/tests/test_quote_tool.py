"""Offertverktyget: radtyper, paket, alternativ, valgrupper, tillval, extra rabatt, versioner, import, CRM och export.

All data här är påhittad: kunden, artiklarna, priserna och rabatterna."""
import io
import os
import tempfile
import uuid

_TMP = tempfile.mkdtemp(prefix="offertverktyg-")
os.environ.setdefault("VVS_DATABASE_URL", f"sqlite:///{_TMP}/q.db")
os.environ.setdefault("VVS_STORAGE_ROOT", os.path.join(_TMP, "storage"))
os.environ.setdefault("VVS_SECRET_KEY", "test-secret-for-offertverktyg-0123456789abcdef")

import openpyxl  # noqa: E402
import pytest  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import offers as O  # noqa: E402
from app import quote_calc as Q  # noqa: E402
from app import quote_tool  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.crm_models import CrmDeal, CrmOfferVersion  # noqa: E402
from app.db import Base, Project, SessionLocal, TechSpec, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
app.include_router(quote_tool.router)
client = TestClient(app)

BOK = {
    "9400001": {"a": "9400001", "n": "Värmeväxlare Exempel 50 kW", "p": 20000.0, "k": "BA1010", "e": "st"},
    "9400002": {"a": "9400002", "n": "Värmeväxlare Alterna 50 kW", "p": 15000.0, "k": "BA1020", "e": "st"},
    "9400010": {"a": "9400010", "n": "Säkerhetsventil Exempel", "p": 500.0, "k": "AB2010", "e": "st"},
    "9400011": {"a": "9400011", "n": "Manometer Exempel", "p": 200.0, "k": "AB2010", "e": "st"},
    "9400020": {"a": "9400020", "n": "Rumsregulator trådbunden", "p": 1000.0, "k": "BD3010", "e": "st"},
    "9400021": {"a": "9400021", "n": "Rumsregulator trådlös", "p": 1500.0, "k": "BD3010", "e": "st"},
}
MATRIS = {"BA1010": 30.0, "BA1020": 30.0, "AB2010": 20.0, "BD3010": 10.0}
O._book = lambda: BOK
O.data = lambda kind: []
O.customer_terms = lambda no: None
O.base_discounts = lambda: {}
quote_tool._motor_matris = lambda: MATRIS
quote_tool.motor_artiklar = lambda: {}


def _user(role="member"):
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@offert.test", password_hash=hash_password("x" * 12), role=role, name="Anna Exempelsson")
        db.add(u); db.commit(); db.refresh(u)
        return {"Authorization": f"Bearer {create_token(u)}"}


SALJ, SALJ2, CHEF = _user(), _user(), _user("säljchef")


def pris_utan_kund(rsk):
    from vvs_engine.offer import customer_price
    return customer_price(rsk, BOK, {"rabatter": MATRIS})


# ---------------------------------------------------------------- räkningen
def test_alternativ_paket_valgrupp_och_tillval_raknas_ratt():
    rows = [
        {"id": "h1", "typ": "rubrik", "text": "Värmeväxlare"},
        {"id": "vvx", "typ": "artikel", "rsk": "9400001", "antal": 1},
        {"id": "vvx-alt", "typ": "artikel", "rsk": "9400002", "antal": 1, "roll": "alternativ", "alt_for": "vvx"},
        {"id": "n1", "typ": "notering", "text": "Leveranstid enligt överenskommelse"},
        {"id": "paket", "typ": "paket", "text": "Ventilsats", "antal": 2},
        {"id": "k1", "typ": "komponent", "parent": "paket", "rsk": "9400010", "antal": 1},
        {"id": "k2", "typ": "komponent", "parent": "paket", "rsk": "9400011", "antal": 2},
        {"id": "bas", "typ": "artikel", "rsk": "9400020", "antal": 10, "valgrupp": "Rumsreglering", "variant": "Trådbunden"},
        {"id": "arc", "typ": "artikel", "rsk": "9400021", "antal": 10, "valgrupp": "Rumsreglering", "variant": "Trådlös"},
        {"id": "tv", "typ": "artikel", "rsk": "9400011", "antal": 5, "roll": "tillval"},
    ]
    c = Q.berakna(rows, {}, pris_utan_kund)
    r = {x["id"]: x for x in c["rows"]}
    assert r["vvx"]["pris"] == 14000.0 and r["vvx"]["raknas"]
    assert r["vvx-alt"]["raknas"] is False and r["vvx-alt"]["summa"] == 10500.0
    # paketet: komponenterna 400 + 2*160 = 720 per sats, två satser; komponenterna räknas bara genom paketet
    assert r["paket"]["pris"] == 720.0 and r["paket"]["summa"] == 1440.0
    assert not r["k1"]["raknas"] and not r["k2"]["raknas"]
    # valgruppen: första varianten är vald tills någon väljer
    assert r["bas"]["raknas"] and not r["arc"]["raknas"]
    assert not r["tv"]["raknas"] and not r["h1"]["raknas"] and not r["n1"]["raknas"]
    t = c["totals"]
    assert t["ordinarie"]["total"] == 14000 + 1440 + 9000
    assert t["inkl_alternativ"]["total"] == 10500 + 1440 + 9000
    assert t["skillnad"] == -3500
    assert t["valgrupper"]["Rumsreglering"]["vald"] == "Trådbunden"
    assert t["valgrupper"]["Rumsreglering"]["varianter"] == {"Trådbunden": 9000.0, "Trådlös": 13500.0}
    # välj den andra varianten och tillvalet
    rows[-1]["vald"] = True
    c2 = Q.berakna(rows, {"valgrupper": {"Rumsreglering": "Trådlös"}}, pris_utan_kund)
    assert c2["totals"]["ordinarie"]["total"] == 14000 + 1440 + 13500 + 5 * 160
    assert c2["totals"]["per_produktomrade"]["BD"]["summa"] == 13500


def test_extra_rabatt_mest_specifika_galler_och_negativ_ar_paslag():
    rows = [{"id": "a", "rsk": "9400001", "antal": 1, "grupp": {"system": "VS01"}},
            {"id": "b", "rsk": "9400010", "antal": 1, "grupp": {"system": "VS01"}},
            {"id": "c", "rsk": "9400020", "antal": 1, "grupp": {"system": "KV01"}, "extra_pct": -10}]
    st = {"extra": {"offert": 2, "grupper": {"VS01": 5}, "kalkylgrupper": {"AB": 10}}, "gruppering": "system"}
    r = {x["id"]: x for x in Q.berakna(rows, st, pris_utan_kund)["rows"]}
    assert r["a"]["extra_tillampad"] == 5 and r["a"]["pris"] == 13300.0
    assert r["b"]["extra_tillampad"] == 10 and r["b"]["extra_kalla"] == "kalkylgrupp AB"
    assert r["c"]["pris"] == 990.0                        # påslag 10 % på 900
    t = Q.berakna(rows, st, pris_utan_kund)["totals"]
    assert set(t["per_grupp"]) == {"VS01", "KV01"}


def test_pris_for_hand_star_kvar_och_kundversionen_saknar_interna_falt():
    rows = [{"id": "a", "rsk": "9400001", "antal": 2, "netto": 9999, "manuellt": ["netto"], "inkop": 8000, "manuellt_x": 1},
            {"id": "k", "typ": "kalkylpost", "text": "Anslutning tvättställ", "antal": 3, "netto": 450, "manuellt": ["netto"]}]
    c = Q.berakna(rows, {}, pris_utan_kund)
    r = {x["id"]: x for x in c["rows"]}
    assert r["a"]["pris"] == 9999 and r["a"]["pris_enligt"] == "pris angivet för hand"
    assert r["a"]["marginal_kr"] == 2 * 9999 - 16000
    assert r["k"]["summa"] == 1350 and r["k"]["raknas"]
    kund_rows, kund_t = Q.for_kund(c["rows"], c["totals"])
    for x in kund_rows:
        assert not set(x) & {"inkop", "inkop_summa", "marginal_kr", "marginal_pct", "flaggor", "status"}
    assert "inkop" not in kund_t["ordinarie"] and "per_produktomrade" not in kund_t


def test_jamfor_och_uppdelning():
    a = [{"id": "1", "text": "x", "antal": 1}, {"id": "2", "text": "y", "antal": 2}]
    b = [{"id": "1", "text": "x", "antal": 3}, {"id": "3", "text": "z", "antal": 1}]
    d = Q.jamfor(a, b)
    assert [x["id"] for x in d["tillagda"]] == ["3"] and [x["id"] for x in d["borttagna"]] == ["2"]
    assert d["andrade"][0]["falt"] == {"antal": [1, 3]}
    assert Q.plan_ur("V-50-1-02 PLAN 2.pdf") == "Plan 2"
    assert Q.plan_ur("vs källare.pdf") == "Källare"
    assert Q.plan_ur("V-50-1-02.pdf") == ""
    assert Q.system_ur("KV01-X7") == "KV01" and Q.system_ur("S01-P2") == "S01" and Q.system_ur("VS1-X52-xxx") == "VS1"


# ---------------------------------------------------------------- direkt offert D1-D4 genom tjänsten
def test_direkt_offert_kund_rader_simulera_versioner_godkann_crm_och_export():
    r = client.post("/api/offert", headers=SALJ, json={"titel": "Exempel Rör & Värme AB – Förskola"})
    assert r.status_code == 201, r.text
    o = r.json()
    assert o["nummer"].count("-") == 1 and o["steg"][0]["klart"] and o["nasta_steg"] == "Välj kund"
    oid = o["id"]
    with SessionLocal() as db:
        deal = db.query(CrmDeal).filter(CrmDeal.id == o["settings"]["crm_deal_id"]).one()
        assert deal.stage == "Kalkyl pågår" and o["nummer"] in deal.title

    # D2: kunden ur motorns kunder, med rabattmatris
    k = client.get("/api/offert/kunder?q=simulerad", headers=SALJ).json()["kunder"]
    assert any(x["kundnr"] == "100245" and x["rabattmatris"] for x in k)
    o = client.patch(f"/api/offert/{oid}", headers=SALJ, json={"kundnr": "100245"}).json()
    assert o["kundnamn"].startswith("Rörfirma Syd") and o["villkor"]["rabattgrupper"] == 4

    # D3: raderna för hand - artikel, paket med komponenter, alternativ, valgrupp, och en rad helt utan artikel
    rows = [
        {"id": "vvx", "rsk": "9400001", "antal": 1},
        {"id": "alt", "rsk": "9400002", "antal": 1, "roll": "alternativ", "alt_for": "vvx"},
        {"id": "p", "typ": "paket", "text": "Ventilsats", "antal": 1},
        {"id": "k1", "typ": "komponent", "parent": "p", "rsk": "9400010", "antal": 1},
        {"id": "bas", "rsk": "9400020", "antal": 4, "valgrupp": "Reglering", "variant": "BAS"},
        {"id": "arc", "rsk": "9400021", "antal": 4, "valgrupp": "Reglering", "variant": "Arc"},
        {"id": "egen", "text": "Specialdel enligt ritning", "antal": 2, "brutto": 1000, "rabatt_pct": 15},
    ]
    o = client.put(f"/api/offert/{oid}/rader", headers=SALJ, json={"rows": rows}).json()
    by = {x["id"]: x for x in o["rows"]}
    assert by["vvx"]["rabatt_pct"] == 27.0 and by["vvx"]["pris"] == 14600.0     # 30 % − 3 %-enheter
    assert by["egen"]["pris"] == 850.0 and by["egen"]["status"] == "ny"
    assert by["p"]["summa"] == 500 * 0.83
    total = o["totals"]["ordinarie"]["total"]
    assert total == 14600 + 415 + 4 * 930 + 1700

    # D4: simulera en extra rabatt utan att spara
    s = client.post(f"/api/offert/{oid}/berakna", headers=SALJ, json={"extra": {"offert": 5}}).json()
    assert s["totals"]["ordinarie"]["total"] < total
    assert client.get(f"/api/offert/{oid}", headers=SALJ).json()["totals"]["ordinarie"]["total"] == total

    # en ändrad rad: status och priset för hand står kvar vid omräkning
    rows2 = [dict(x) for x in o["rows"]]
    for x in rows2:
        if x["id"] == "vvx":
            x["netto"] = 12000
    o = client.put(f"/api/offert/{oid}/rader", headers=SALJ, json={"rows": rows2}).json()
    assert {x["id"]: x for x in o["rows"]}["vvx"]["pris"] == 12000

    # godkänn kräver kontrollerade rader
    assert client.post(f"/api/offert/{oid}/godkann", headers=SALJ).status_code == 409
    client.post(f"/api/offert/{oid}/kontrollera", headers=SALJ, json={"alla": True})
    g = client.post(f"/api/offert/{oid}/godkann", headers=SALJ)
    assert g.status_code == 200, g.text
    assert g.json()["settings"]["godkand"]["version"] == 1

    # en ny version och vad som ändrats sedan
    rows3 = [dict(x) for x in g.json()["rows"] if x["id"] != "egen"]
    client.put(f"/api/offert/{oid}/rader", headers=SALJ, json={"rows": rows3})
    vs = client.get(f"/api/offert/{oid}/versioner", headers=SALJ).json()["versioner"]
    d = client.get(f"/api/offert/{oid}/jamfor?a={vs[0]['id']}&b=nu", headers=SALJ).json()
    assert [x["id"] for x in d["borttagna"]] == ["egen"]

    # CRM: kundens version på affären, utan inköp och marginal
    client.post(f"/api/offert/{oid}/kontrollera", headers=SALJ, json={"alla": True})
    c = client.post(f"/api/offert/{oid}/crm", headers=SALJ)
    assert c.status_code == 200, c.text
    with SessionLocal() as db:
        v = db.get(CrmOfferVersion, c.json()["version_id"])
        assert v.snapshot_json["total_sek"] == round(client.get(f"/api/offert/{oid}", headers=SALJ).json()["totals"]["ordinarie"]["total"])
        assert "inkop" not in str(v.snapshot_json) and v.internal_json["offertverktyget"]["offert_id"] == oid
        assert {o_["namn"] for o_ in v.snapshot_json["optioner"]}

    # export: kundens Excel har försättsblad och inga interna kolumner, det interna har dem
    x = client.get(f"/api/offert/{oid}/export.xlsx", headers=SALJ)
    wb = openpyxl.load_workbook(io.BytesIO(x.content))
    assert wb.sheetnames[0] == "Försättsblad"
    head = [c.value for c in wb["Offert"][1]]
    assert "Inköp" not in head and "Marginal kr" not in head
    xi = openpyxl.load_workbook(io.BytesIO(client.get(f"/api/offert/{oid}/export.xlsx?intern=1", headers=SALJ).content))
    assert "Inköp" in [c.value for c in xi["Offert"][1]] and "Analys" in xi.sheetnames
    pdf = client.get(f"/api/offert/{oid}/export.pdf", headers=SALJ)
    assert pdf.status_code == 200 and pdf.content[:4] == b"%PDF"

    # åtkomst: en annan säljare ser den inte, säljchefen gör det
    assert client.get(f"/api/offert/{oid}", headers=SALJ2).status_code == 404
    assert client.get(f"/api/offert/{oid}", headers=CHEF).status_code == 200
    assert oid not in [x["id"] for x in client.get("/api/offert", headers=SALJ2).json()["offerter"]]
    assert oid in [x["id"] for x in client.get("/api/offert", headers=CHEF).json()["offerter"]]


def test_regler_andras_bara_av_chef():
    assert client.put("/api/offert/regler", headers=SALJ, json={"regler": []}).status_code == 403
    bad = client.put("/api/offert/regler", headers=CHEF, json={"regler": [{"system": "^S", "klass": "trä"}]})
    assert bad.status_code == 422
    ok = client.put("/api/offert/regler", headers=CHEF, json={"regler": [{"system": "^S\\d*", "klass": "pp", "benamning": "Spill"}]})
    assert ok.status_code == 200 and client.get("/api/offert/regler", headers=SALJ).json()["regler"][0]["klass"] == "pp"
    client.put("/api/offert/regler", headers=CHEF, json={"regler": quote_tool.STANDARDREGLER})


# ---------------------------------------------------------------- import ur projektets beskrivning
ITEMS = [
    {"id": "i1", "kind": "post", "code": "VVX601", "name": "Värmeväxlare", "quantity": 1, "unit": "st", "manufacturer": "Exempel",
     "type": "50 kW", "ama_code": "PJB.0", "section": "Värmeväxlare", "page": 8, "parent": None,
     "match": {"status": "hittad", "hits": [{"ref": "9400001", "name": "Värmeväxlare Exempel 50 kW"}]}},
    {"id": "i2", "kind": "post", "code": "", "name": "Ansl. db201", "quantity": 2, "unit": "st", "ama_code": "PPC.61",
     "section": "Anslutningar", "page": 13, "parent": None},
    {"id": "i3", "kind": "tillbehor", "code": "", "name": "Säkerhetsventil", "quantity": 1, "total_quantity": 2, "unit": "st",
     "ama_code": "PPC.61", "page": 13, "parent": "i2",
     "match": {"status": "hittad", "hits": [{"ref": "9400010", "name": "Säkerhetsventil Exempel"}]}},
    {"id": "i4", "kind": "krav", "name": "Provtryckning", "ama_code": "PPB"},
    {"id": "i5", "kind": "post", "code": "SV1", "name": "Tillval: manometer", "quantity": 3, "unit": "st", "ama_code": "PPC.62",
     "page": 16, "option": True, "match": {"status": "hittad", "hits": [{"ref": "9400011", "name": "Manometer Exempel"}]}},
]


def test_import_ur_beskrivningen_med_ama_kod_sida_rubriker_och_ny_version_vid_omimport(monkeypatch):
    import app.tech_spec as TS
    monkeypatch.setattr(TS, "matched_items", lambda s, with_ai=True: [dict(i) for i in ITEMS])
    monkeypatch.setattr(O, "_radiator_rows", lambda *a, **k: [])
    with SessionLocal() as db:
        u = db.query(User).filter(User.role == "member").first()
        hdr = {"Authorization": f"Bearer {create_token(u)}"}
        p = Project(owner_id=u.id, name="Exempelprojekt förskola")
        db.add(p); db.flush()
        db.add(TechSpec(project_id=p.id, filename="beskrivning.pdf", storage_key="x", sha256="0", size_bytes=1, items=ITEMS))
        db.commit()
        pid = p.id
    o = client.post("/api/offert", headers=hdr, json={"project_id": pid, "kundnr": "261120"}).json()
    rows = o["rows"]
    typer = [(r["typ"], r["ama"]) for r in rows]
    assert ("rubrik", "PJB.0") in typer and ("rubrik", "PPC.61") in typer
    vvx = next(r for r in rows if r["rsk"] == "9400001")
    assert vvx["sida"] == "8" and vvx["status"] == "extraherad" and vvx["pris"] == 14000.0
    ansl = next(r for r in rows if "db201" in r["text"].lower() and r["typ"] != "artikel")
    assert ansl["typ"] == "rubrik"                           # materialoffert: anslutningen är en rubrik, ingen artikel
    sv = next(r for r in rows if r["rsk"] == "9400010")
    assert sv["antal"] == 2
    assert next(r for r in rows if r["rsk"] == "9400011")["roll"] == "tillval"
    assert not any("Provtryckning" in r["text"] for r in rows)
    # ändra en rad och importera igen: ändringen står kvar och en version sparas
    rows2 = [dict(r) for r in rows]
    for r in rows2:
        if r["rsk"] == "9400001":
            r["antal"] = 2
    o = client.put(f"/api/offert/{o['id']}/rader", headers=hdr, json={"rows": rows2}).json()
    assert next(r for r in o["rows"] if r["rsk"] == "9400001")["status"] == "ändrad"
    imp = client.post(f"/api/offert/{o['id']}/import", headers=hdr, json={"delar": ["beskrivning"]}).json()
    assert next(r for r in imp["offert"]["rows"] if r["rsk"] == "9400001")["antal"] == 2
    assert [v["note"] for v in imp["offert"]["versioner"]] == ["Före import"]
    # kalkyloffert: anslutningen blir en kalkylpost
    client.patch(f"/api/offert/{o['id']}", headers=hdr, json={"kind": "kalkyloffert"})
    imp = client.post(f"/api/offert/{o['id']}/import", headers=hdr, json={"delar": ["beskrivning"]}).json()
    assert any(r["typ"] == "kalkylpost" and "db201" in r["text"].lower() for r in imp["offert"]["rows"])


@pytest.fixture(autouse=True)
def _regler_aterstall():
    yield


def test_regelmatchning_vara_dimension_fabrikat_och_delar(monkeypatch):
    from app import quote_match as QM
    QM.nollstall()
    monkeypatch.setattr(QM, "_rows", lambda: [
        ("9500001", "EXEMPEL KULVENTIL DN15 BLYFRI", "DD1"), ("9500002", "ATH KULVENTIL 99 DN15 BLYFRI", "DD1"),
        ("9500003", "ATH SKRUV T HTAG KULV DN15-32", "DD1"), ("9500004", "ATH MINIKULV RAK 12X10 FKR", "DD1"),
        ("9500005", "FINLINJETEJP 25MM", "XX1"), ("9500006", "STAD EXEMPEL DN 25 MED AVTAPPN", "DE1"),
        ("9500007", "VÄGGBRICKA DBL FKR DIM 10-16", "CD1")])
    f = QM.foresla({"code": "AV201-15", "name": "Kulventiler", "manufacturer": "Armatec"})
    assert f["rsk"] == "9500002" and "fabrikatet" in f["skal"] and "DN15" in f["skal"]
    # ett handtag till en kulventil är ingen kulventil, och INJ ska inte träffa FINLINJETEJP
    assert QM.foresla({"code": "AV201-32", "name": "Kulventiler", "manufacturer": "Armatec"}) is None
    g = QM.foresla({"code": "RV601-25", "name": "Injusteringsventiler med avstängning"})
    assert g["rsk"] == "9500006"
    assert QM.foresla({"name": "Förkromade brickor rebase"})["rsk"] == "9500007"
    assert QM.dimension({"code": "TPV4-212"}) is None and QM.dimension({"name": "Flexibla ½” slangar"}) == 15
    assert not QM.rimlig({"name": "Kulventiler"}, "Bockfjäder utvändig") and QM.rimlig({"name": "Kulventiler"}, "ATH KULVENTIL")
    QM.nollstall()


def test_forslag_ur_regelmatchningen_for_mangdningens_ai_knapp(monkeypatch):
    from app import quote_match as QM
    monkeypatch.setattr(QM, "_rows", lambda: [("9500001", "ATH KULVENTIL DN20 MÄSSING", "AB2010"),
                                              ("9500002", "ATH KULVENTIL DN25 MÄSSING", "AB2010")])
    QM.nollstall()
    r = client.post("/api/offert/forslag", json={"text": "Kulventil DN20, Armatec", "code": "AVST-20"}, headers=SALJ).json()
    assert r["forslag"] and r["forslag"][0]["rsk"] == "9500001" and r["kalla"] == "regelmatchning"
    tom = client.post("/api/offert/forslag", json={"text": "Något helt annat"}, headers=SALJ).json()
    assert tom["forslag"] == [] and tom["kommentar"]
    assert client.post("/api/offert/forslag", json={"text": "x"}).status_code == 401
    QM.nollstall()


def test_crm_stegen_bestallningsunderlag_och_delvis_vunnen():
    from app import crm_service as S
    from app.crm_kundvard import _steg_ur_sf
    namn = [n for n, _ in S.STAGES]
    assert namn.index("Förhandling") < namn.index("Beställningsunderlag inkommet") < namn.index("Vunnen")
    assert "Delvis vunnen" in S.TERMINAL and "Delvis vunnen" in S.WON
    assert _steg_ur_sf("Partially Won") == "Delvis vunnen" and _steg_ur_sf("Closed Won") == "Vunnen"
    assert _steg_ur_sf("Beställningsunderlag inkommet") == "Beställningsunderlag inkommet"


def test_prisfilen_laddas_upp_av_saljare_och_kalkylator_men_inte_av_partner():
    from fastapi import HTTPException
    from app.offers import current_prisdata
    for roll, ok in (("kalkylator", True), ("säljchef", True), ("admin", True), ("member", True), ("säljare", True),
                     ("partner", False)):
        u = User(email="x@example.com", role=roll)
        if ok:
            assert current_prisdata(u) is u
        else:
            with pytest.raises(HTTPException):
                current_prisdata(u)


def test_anslutningar_stannar_utanfor_leverantorsforfragan():
    from app.tech_spec import ar_anslutning
    assert ar_anslutning({"name": "Anslutning av diskmaskin"}) and ar_anslutning({"kind": "arbete", "name": "x"})
    assert not ar_anslutning({"name": "Kulventil", "kind": "post"})


def test_utan_prislista_far_katalogen_bruttopris_ur_artikelregistret(monkeypatch):
    """Utan inläst prislista ska kalkylen inte visa material 0 kr: katalogens artiklar får registrets bruttopris,
    märkt som brutto, och kalkylen säger hur många rader som saknar kundens rabatt."""
    from app import main, offers, quote_tool, calc as C
    monkeypatch.setattr(offers, "data", lambda kind: [])
    main._reset_material()
    rader = main._material()["rows"]
    if not rader:
        pytest.skip("katalogen finns inte i den här miljön")
    # ett påhittat register: varje katalogartikel kostar 100 kr brutto
    register = {str(r["a"]): {"a": str(r["a"]), "n": r.get("n", ""), "k": "", "e": r.get("e") or "st", "p": 100.0}
                for r in rader}
    monkeypatch.setattr(quote_tool, "motor_artiklar", lambda: register)
    main._reset_material()
    try:
        b = main._material()
        assert any(r.get("p_src") == "artikelregister" and r.get("p") is not None for r in b["rows"])
        rows = [{"designation": "VS1-X9-25", "base": "VS1-X9", "dn": 25, "confirmed_horizontal_m": 10.0}]
        legend = [{"code": "X9", "description": "Ledningar av rostfria rör"}]
        c = C.build(rows, legend, {}, {})
        r = c["rows"][0]
        if r["artikel"] is None:
            pytest.skip("ingen rostfri metervara DN25 i katalogen")
        assert r["artikel"]["pris_kalla"] == "artikelregister" and r["material_kr"] > 0
        assert c["totals"]["bruttoprisrader"] == 1 and "bruttopris" in c["caveats"][0]
    finally:
        main._reset_material()


def _registret(monkeypatch, artiklar):
    from app import main, offers, quote_tool, calc as C
    monkeypatch.setattr(offers, "data", lambda kind: [])
    monkeypatch.setattr(quote_tool, "motor_artiklar", lambda: {a["a"]: a for a in artiklar})
    main._reset_material()
    return C


PÅHITTADE_ROR = [
    {"a": "9000001", "n": "RÖR 110 MED MUFF 3M PP EXEMPEL", "k": "X1", "e": "STK", "p": 300.0},
    {"a": "9000002", "n": "110X6,3 PP TRYCKRÖR PN6 L=5M", "k": "X2", "e": "STK", "p": 100.0},
    {"a": "9000003", "n": "110 GRENRÖR 45GR PP EXEMPEL", "k": "X1", "e": "STK", "p": 50.0},
]


def test_okant_material_far_spillvattenror_ur_systemregeln(monkeypatch):
    """"S1 okänt material 110" ska ge ett spillvattenrör 110 genom regler, utan AI: inte ett tryckrör, inte en del."""
    from app import main, quote_tool
    C = _registret(monkeypatch, PÅHITTADE_ROR)
    try:
        rows = [{"designation": "S9-X1-110", "base": "S9-X1", "dn": 110, "confirmed_horizontal_m": 30.0}]
        c = C.build(rows, [], {}, {}, quote_tool.STANDARDREGLER)
        r = c["rows"][0]
        assert r["artikel"]["a"] == "9000001", r["artikel"]
        assert r["a_pris"] == 100.0                     # 300 kr per 3 m-längd
        assert "systemregeln" in r["material_ur_regel"]
        assert any("systemregeln" in x for x in c["caveats"])
    finally:
        main._reset_material()


def test_materialoffert_utan_normtider_behaller_raderna(monkeypatch):
    from app import main, quote_tool
    C = _registret(monkeypatch, PÅHITTADE_ROR)
    try:
        rows = [{"designation": "S9-X1-110", "base": "S9-X1", "dn": 110, "confirmed_horizontal_m": 30.0}]
        med = C.build(rows, [], {}, {}, quote_tool.STANDARDREGLER)
        utan = C.build(rows, [], {"normtider": False}, {}, quote_tool.STANDARDREGLER)
        assert med["totals"]["arbete_kr"] > 0 and med["totals"]["sort"] == "entreprenadkalkyl"
        assert utan["totals"]["arbete_kr"] == 0 and utan["totals"]["sort"] == "materialoffert"
        assert len(utan["rows"]) == len(med["rows"]) and utan["totals"]["material_kr"] == med["totals"]["material_kr"]
        assert utan["totals"]["utan_normtid"] == 0
    finally:
        main._reset_material()


def test_ror_i_meter_blir_hela_langder_i_offerten(monkeypatch):
    from app import main, quote_tool
    _registret(monkeypatch, PÅHITTADE_ROR)
    try:
        r = quote_tool._i_langder({"typ": "artikel", "enhet": "m", "rsk": "9000001", "antal": 31.0, "flaggor": []})
        assert r["antal"] == 11 and r["enhet"] == "st" and "längder" in r["flaggor"][-1]
        same = {"typ": "artikel", "enhet": "st", "rsk": "9000001", "antal": 4}
        assert quote_tool._i_langder(same) is same
    finally:
        main._reset_material()


def test_rormeter_fordelas_pa_narmaste_rumsetikett():
    from app import quote_calc as Q
    rooms = [{"kind": "lagenhet", "name": "LGH 1", "bbox": [0, 0, 10, 10]},
             {"kind": "rum", "name": "HALL", "number": None, "bbox": [0, 0, 10, 10]},
             {"kind": "rum", "name": "BAD", "number": None, "bbox": [200, 0, 210, 10]}]
    punkter = Q.rumsnamn(rooms)
    assert [p[2] for p in punkter] == ["LGH 1 HALL", "LGH 1 BAD"]
    # ett rör från HALL till BAD: brytpunkten mitt emellan etiketterna, och en bit långt bort ligger utanför
    andel = Q.per_rum([[[5, 5], [205, 5]], [[5, 900], [105, 900]]], punkter)
    assert abs(sum(andel.values()) - 1) < 1e-9
    assert abs(andel["LGH 1 HALL"] - andel["LGH 1 BAD"]) < 0.02
    assert abs(andel[Q.UTANFOR_RUM] - 1 / 3) < 0.02
    assert Q.per_rum([[[0, 0], [10, 0]]], []) == {}


def test_langder_per_rum_avrundas_inte_uppat(monkeypatch):
    from app import quote_tool as T
    _registret(monkeypatch, PÅHITTADE_ROR)
    rad = {"typ": "artikel", "rsk": "9000001", "antal": 1.5, "enhet": "m", "grupp": {"rum": "LGH 1 BAD"}}
    ut = T._i_langder(rad)
    assert ut["enhet"] == "st" and ut["antal"] == 0.5
    ut = T._i_langder({**rad, "grupp": {"rum": ""}})
    assert ut["antal"] == 1.0


def test_ett_registerror_valt_for_hand_ger_sitt_pris(monkeypatch):
    C = _registret(monkeypatch, PÅHITTADE_ROR)
    rows = [{"designation": "S9-X1-110", "base": "S9-X1", "dn": 110, "confirmed_horizontal_m": 30.0}]
    calc = C.build(rows, [], dict(C.DEFAULTS), {"S9-X1-110": {"artikel": "9000001"}})
    r = calc["rows"][0]
    assert r["artikel"]["a"] == "9000001" and r["vald_artikel"] and r["material_kr"] >= 3000.0


def test_beskrivningens_ror_delas_pa_rummen_med_ritningens_andelar():
    from app import quote_tool as T
    ritn = [{"typ": "artikel", "dn": 20, "antal": 30.0, "grupp": {"system": "S9", "rum": "RUM A"}},
            {"typ": "artikel", "dn": 20, "antal": 10.0, "grupp": {"system": "S9", "rum": "RUM B"}},
            {"typ": "artikel", "dn": 32, "antal": 5.0, "grupp": {"system": "S9", "rum": "RUM A"}}]
    rader = [{"id": "tb:p1-dn20", "typ": "artikel", "antal": 8.0, "enhet": "m", "grupp": {"system": "S09", "rum": ""}},
             {"id": "tb:p2", "typ": "artikel", "antal": 3.0, "enhet": "st", "grupp": {"system": "S9", "rum": ""}}]
    ut = T._beskrivningen_per_rum(rader, ritn)
    dn20 = {r["grupp"]["rum"]: r["antal"] for r in ut if r["id"].startswith("tb:p1-dn20")}
    assert dn20 == {"RUM A": 6.0, "RUM B": 2.0}
    assert [r for r in ut if r["id"] == "tb:p2"][0]["antal"] == 3.0
