"""M3-flödet: mappningsboken blir fältkatalogen, dagsfilen läses efter löpnummer eller rubrik, reglerna (sammanslagning,
översättning, datum, överordnat konto, flagga) ger Salesforce-värdena, ändringar sparas per fält och CRM-kunden hålls i
takt utan att det säljaren skrivit skrivs över. Boken här är påhittad och liten; den riktiga laddas upp i tjänsten."""
import datetime as dt
import io
import os
import tempfile
import uuid

_TMP = tempfile.mkdtemp(prefix="m3-flode-")
os.environ.setdefault("VVS_DATABASE_URL", f"sqlite:///{_TMP}/m3.db")
os.environ.setdefault("VVS_STORAGE_ROOT", os.path.join(_TMP, "storage"))
os.environ.setdefault("VVS_SECRET_KEY", "test-secret-for-m3-flode-0123456789abcdef")

import openpyxl  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import crm_crud, m3_feed  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.crm_models import CrmContact, CrmCustomer  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (m3_feed.router, m3_feed.maskin, crm_crud.router):
    app.include_router(r)
client = TestClient(app)


def _user(role="member"):
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@m3.test", password_hash=hash_password("x" * 12), role=role, name=role)
        db.add(u); db.commit(); db.refresh(u)
        return {"Authorization": f"Bearer {create_token(u)}"}


ADMIN = _user("admin")
SALJ = _user()

KALLA = [  # seq, tabell, label, beskrivning, fält, zc, typ, längd, dec, natt, migr, kommentar, transformering
    (None, "OCUSMA", "WCO01 : company", "", "OKCONO", "", "Decimal", 3, 0, "Nej", "Nej", "", ""),
    (1, "OCUSMA", "WST03 : status", "Status", "OKSTAT", "ZCSTAT", "String", 2, None, "Ja", "Ja", "", ""),
    (2, "OCUSMA", "WCU02 : customer", "Kundnummer", "OKCUNO", "ZCCUNO", "String", 10, None, "Ja", "Ja", "", ""),
    (3, "OCUSMA", "WCU09 : customer group", "Kundgrupp", "OKCUCL", "ZCCUCL", "String", 3, None, "Ja", "Ja", "", ""),
    (4, "OCUSMA", "WNA01 : name", "Kundnamn", "OKCUNM", "ZCCUNM", "String", 36, None, "Ja", "Ja", "", ""),
    (5, "OCUSMA", "WTO03 : city", "Stad", "OKTOWN", "ZCTOWN", "String", 20, None, "Ja", "Ja", "", ""),
    (6, "OCUSMA", "WCO04 : organization number 1", "Organisationsnummer", "OKCORG", "ZCCORG", "String", 11, None, "Ja", "Ja", "", ""),
    (7, "OCUSMA", "WPY01 : payer", "Betalare", "OKPYNO", "ZCPYNO", "String", 10, None, "Ja", "Ja", "", ""),
    (8, "OCUSMA", "WCU14 : statistics customer", "Statistikkund", "OKCUST", "ZCCUST", "String", 10, None, "Ja", "Ja", "", ""),
    (9, "OCUSMA", "WBLCD : customer stop", "Kundspärr", "OKBLCD", "ZCBLCD", "Decimal", 1, 0, "Ja", "Ja", "", ""),
    (10, "OCUSMA", "WCR24 : credit limit 1", "Kreditlimit 1", "OKCRLM", "ZCCRLM", "Decimal", 15, 2, "Ja", "Ja", "", ""),
    (11, "OCUSMA", "WTB07 : Order value not invoiced", "Ej fakturerat ordervärde", "OKTBLG", "ZCTBLG", "Decimal", 15, 2, "Ja", "Ja", "", ""),
    (12, "OCUSMA", "WTO24 : outstanding invoice amount", "Fakturerat men ej betalt", "OKTOIN", "ZCTOIN", "Decimal", 15, 2, "Ja", "Ja", "", ""),
    (13, "OCUSMA", "WTD03 : overdue invoice amount", "Förfallet", "OKTDIN", "ZCTDIN", "Decimal", 15, 2, "Ja", "Ja", "", ""),
    (14, "OCUSMA", "WRGD1 : entry date", "Registreringsdatum", "OKRGDT", "ZCCRDT", "Decimal", 8, 0, "Ja", "Ja", "", ""),
    (15, "CSYTAB", "Beskrivning - Kundgrupp", "Beskrivning - Kundgrupp", "OKCUCL_Descr", "ZCTX01", "String", 40, None, "Ja", "Ja", "", ""),
    (16, "ZCUSMA", "Certifikat", "Certifikatsnummer - Kyla", "ZKCFZ0", "ZCCFZ0", "", None, None, "Ja", "Ja", "",
     "Transformering: Om detta fält har ett värde sätts '1'. Annars sätts '0'"),
    (17, "ZCUSMA", "Temporär kreditlimit", "Temporär kreditlimit", "ZKTCL3", "ZCTCL3", "Decimal", 15, 2, "Ja", "Ja", "", ""),
    (18, "ZCUSMA", "Temporär kreditlimit - T.o.m. datum", "Temporär kreditlimit - T.o.m. datum", "ZKTDC3", "ZCTDC3", "Decimal", 8, 0, "Ja", "Ja", "", ""),
    (None, "OCUSMA", "WYR01 : your reference 1", "Kontaktperson", "OKYREF", "", "String", 30, None, "Nej", "Ja", "Migreras en gång", ""),
]
PARENT = ('// Om betalarnummer skiljer sig från kundnummer\nif (!OKCUNO.equals(OKPYNO) && (!OKPYNO.equals(""))) {\n'
          'return OKPYNO;\n} else if (OKCUNO.equals(OKPYNO) && (!OKCUST.equals(""))) {\nreturn OKCUST;\n}')
MAPP = [  # källa, seq, beskrivning, regel, format, objekt, etikett, api
    ("OKCUNO", "2", "Kundnummer", "", "", "Account", "Kundnummer", "OKCUNO__c"),
    ("OKCUNM", "4", "Kundnamn", "", "", "Account", "Kontonamn", "Name"),
    ("OKCUST/OKPYNO", "8/7", "Koncern/betalare", PARENT, "", "Account", "Överordnat konto", "Parent__c"),
    ("Används ej", "", "", "", "", "Account", "Telefon", "Phone"),
    ("OKCUCL + OKCUCL_Descr", "3 / 15", "Kundgrupp", 'Concatenation: OKCUCL + " - " + OKCUCL_Descr', "", "", "Kundgrupp", "OKCUCL__c"),
    ("OKBLCD", "9", "Kundspärr", 'Translation:\nFrom "0" to "0 - Ej Spärrad"\nFrom "1" to "1 - Delvis spärrad"\nFrom "2" to "2 - Helt spärrad"',
     "", "", "Kundspärr", "OKBLCD__c"),
    ("OKRGDT", "14", "Registreringsdatum", "Från YYYYMMDD till YYYY-MM-DD", "YYYY-MM-DD", "", "Registreringsdatum", "OKRGDT__c"),
    ("ZKCFZ0", "16", "Certifikatsnummer - Kyla", "", "", "", "Kylcertifikat", "ZKCFZ0__c"),
    ("ZCEMAR", "19", "Epostadress för PDF faktura", "", "", "", "E-post faktura", "Faktura_Epost__c"),
]


def _bok() -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Source M3"
    ws.append(["", "Object ID", "Customer"])
    ws.append(["", "File Delimiter", "semi-colon ;"])
    ws.append(["Sequence number", "DB Table", "Label", "Description", "Field Name", "Field name in ZCUCRM", "Data type",
               "Length", "Decimals", "Integration", "Migrering", "Kommentar ", "Transformering "])
    ws.append(["", "M3 Table name", "", "Beskrivning", "", "", "", "", "", "Nightly integration", "One-time import"])
    for r in KALLA:
        ws.append(list(r))
    m = wb.create_sheet("MappingTable M3-SF")
    m.append(["", "", "", "", "M3", "", "", "", "", "", "", "Salesforce"])
    m.append(["Field Level", "Source Field", "Seq.No in source file", "Field name in source file", "Source field description",
              "Can be null", "Transformation Rules", "Formatting Rules", "Data type", "Max Length", "Decimals", "Target Object",
              "Target Label (Display)", "Target Field (API-name)", "Created in Salesforce", "Data Attribute Maintained in Salesforce", "Comments"])
    for kalla, seq, besk, regel, fmt, obj, etik, api in MAPP:
        m.append(["", kalla, seq, "TBD", besk, "", regel, fmt, "ZCEMAR" if api == "Faktura_Epost__c" else "string", "", "", obj, etik, api])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _rad(knr, namn, ort="Göteborg", org="556000-0001", betalare="", koncern="", sparr="0", limit="100000,00",
         ej_fakt="20000,00", ej_betalt="15000,50", forf="0", kyla="", temp="", temp_tom="", mejl=""):
    return ";".join(["20", knr, "IN", namn, ort, org, betalare or knr, koncern, sparr, limit, ej_fakt, ej_betalt, forf,
                     "20240115", "Installatör", kyla, temp, temp_tom, mejl])


def _ladda(text, **kw):
    params = "&".join(f"{k}={v}" for k, v in kw.items())
    return client.post("/api/crm/m3/flode" + ("?" + params if params else ""), headers=ADMIN,
                       files={"fil": ("kundflode.csv", text.encode("cp1252"), "text/csv")})


def test_mappningsboken_blir_katalogen_och_bara_admin_far_byta_den():
    assert client.post("/api/crm/m3/katalog", headers=SALJ, files={"fil": ("bok.xlsx", _bok())}).status_code == 403
    r = client.post("/api/crm/m3/katalog", headers=ADMIN, files={"fil": ("Mappning 1.2.xlsx", _bok())})
    assert r.status_code == 200, r.text
    k = r.json()
    assert k["version"] == "Mappning 1.2" and k["kalla"] == "mappningsbok"
    assert k["n_natt"] == 19 and k["n_migrering"] == 1                    # OKCONO (Nej/Nej) är inte med; e-posten kom från mappningen
    zc = {f["zc"]: f for f in k["falt"]}
    assert "ZCCUNO" in zc and zc["ZCCUNO"]["m3"] == "OKCUNO" and zc["ZCCUNO"]["seq"] == 2
    assert zc["ZCCUCL"]["sf"][0]["regel"] == {"typ": "sammanslagning", "a": "OKCUCL", "sep": " - ", "b": "OKCUCL_Descr"}
    assert zc["ZCCUCL"]["sf"][0]["kallor"] == ["ZCCUCL", "ZCTX01"]
    assert zc["ZCBLCD"]["sf"][0]["regel"]["par"]["2"] == "2 - Helt spärrad"
    assert zc["ZCCFZ0"]["regel"]["typ"] == "har_varde"
    assert zc["ZCEMAR"]["seq"] == 19                                       # ett fält som bara står i mappningen
    assert [e["api"] for e in k["ej_matade"]] == ["Phone"]
    assert k["otolkade"] == []
    assert client.post("/api/crm/m3/katalog", headers=ADMIN, files={"fil": ("x.xlsx", b"inte excel")}).status_code == 422


def test_dagsfilen_utan_rubrik_ger_kunder_salesforcevarden_och_kundkort():
    client.post("/api/crm/m3/katalog", headers=ADMIN, files={"fil": ("Mappning.xlsx", _bok())})
    text = "\r\n".join([_rad("10001", "Exempel Rör & Värme AB", kyla="KC-123", mejl="faktura@example.com"),
                        _rad("10002", "Exempel Bygg Väst AB", ort="Borås", org="556000-0002", betalare="10001", sparr="2"),
                        _rad("10003", "Exempel Fastighet AB", org="556000-0003", koncern="10001")])
    r = _ladda(text)
    assert r.status_code == 200, r.text
    j = r.json()
    assert (j["rader"], j["nya"], j["andrade"], j["n_fel"], j["rubrik"]) == (3, 3, 0, 0, False)
    k = client.get("/api/crm/m3/konton/10001", headers=SALJ).json()
    sf = {x["zc"]: x for x in k["falt"]}
    assert sf["ZCCUCL"]["sf"][0]["varde"] == "IN - Installatör"
    assert sf["ZCBLCD"]["sf"][0]["varde"] == "0 - Ej Spärrad"
    assert sf["ZCCRDT"]["sf"][0]["varde"] == "2024-01-15"
    assert sf["ZCCRDT"]["tolkat"] == "2024-01-15" and sf["ZCCRLM"]["tolkat"] == 100000.0
    assert sf["ZCCFZ0"]["sf"][0]["varde"] == "1"                          # kylcertifikat finns -> flagga
    assert sf["ZCEMAR"]["varde"] == "faktura@example.com"
    assert k["overordnat"] == ""                                           # kund = betalare, ingen koncern
    assert client.get("/api/crm/m3/konton/10002", headers=SALJ).json()["overordnat"] == "10001"     # betalaren
    assert client.get("/api/crm/m3/konton/10003", headers=SALJ).json()["overordnat"] == "10001"     # koncernen
    with SessionLocal() as db:
        c = db.query(CrmCustomer).filter(CrmCustomer.motor_customer_id == "10002").one()
        assert (c.name, c.ort, c.org_no, c.segment) == ("Exempel Bygg Väst AB", "Borås", "556000-0002", "Installatör")
    kr = client.get("/api/crm/m3/konton/10002", headers=SALJ).json()["kredit"]
    assert kr["sparr"] == 2 and kr["sparr_text"] == "Helt spärrad"
    assert kr["limit"] == 100000.0 and kr["utnyttjat"] == 35000.5 and kr["tillganglig"] == 64999.5


def test_nasta_fil_sparar_andringarna_och_skriver_inte_over_det_saljaren_satt():
    client.post("/api/crm/m3/katalog", headers=ADMIN, files={"fil": ("Mappning.xlsx", _bok())})
    _ladda(_rad("20001", "Exempel VVS Montage AB", org="556000-0201"))
    with SessionLocal() as db:
        c = db.query(CrmCustomer).filter(CrmCustomer.motor_customer_id == "20001").one()
        c.segment, c.anteckning = "Byggentreprenör", "egen anteckning"
        db.commit()
    r = _ladda(_rad("20001", "Exempel VVS Montage AB", org="556000-0201", ort="Kungsbacka", ej_fakt="45000,00")).json()
    assert (r["nya"], r["andrade"], r["falt_andringar"]) == (0, 1, 2)
    assert set(r["per_falt"]) == {"ZCTOWN", "ZCTBLG"}
    assert r["exempel"][0]["andringar"][0]["etikett"] in ("Stad", "Ej fakturerat ordervärde")
    k = client.get("/api/crm/m3/konton/20001", headers=SALJ).json()
    assert {h["falt"] for h in k["historik"]} == {"ZCTOWN", "ZCTBLG"}
    with SessionLocal() as db:
        c = db.query(CrmCustomer).filter(CrmCustomer.motor_customer_id == "20001").one()
        assert c.ort == "Kungsbacka" and c.segment == "Byggentreprenör" and c.anteckning == "egen anteckning"
    lika = _ladda(_rad("20001", "Exempel VVS Montage AB", org="556000-0201", ort="Kungsbacka", ej_fakt="45000,00")).json()
    assert (lika["andrade"], lika["oforandrade"]) == (0, 1)
    detalj = client.get(f"/api/crm/m3/korningar/{r['id']}", headers=SALJ).json()
    assert len(detalj["andringar"]) == 2


def test_en_kund_som_redan_finns_i_crm_hittas_pa_organisationsnumret():
    client.post("/api/crm/m3/katalog", headers=ADMIN, files={"fil": ("Mappning.xlsx", _bok())})
    with SessionLocal() as db:
        c = CrmCustomer(name="Exempel Gammal AB", org_no="5560000301")
        db.add(c); db.commit()
        cid = c.id
    _ladda(_rad("30001", "Exempel Gammal & Ny AB", org="556000-0301"))
    with SessionLocal() as db:
        assert db.get(CrmCustomer, cid).motor_customer_id == "30001"
        assert db.query(CrmCustomer).filter(CrmCustomer.org_no.in_(["556000-0301", "5560000301"])).count() == 1
    ruta = client.get(f"/api/crm/m3/kund/{cid}", headers=SALJ).json()
    assert ruta["finns"] and ruta["kundnr"] == "30001" and ruta["kredit"]["sparr"] == 0


def test_rubrikrad_med_blandade_namn_okanda_kolumner_och_provlasning():
    client.post("/api/crm/m3/katalog", headers=ADMIN, files={"fil": ("Mappning.xlsx", _bok())})
    text = "ZCCUNO;OKCUNM;Name;BillingCity;Okänt_fält\r\n40001;Exempel Prov AB;;Alingsås;x\r\n;utan nummer;;;\r\n"
    p = _ladda(text, prov="true").json()
    assert p["prov"] and p["rubrik"] and p["nya"] == 1 and p["okanda"] == ["BillingCity", "Okänt_fält"]
    assert p["n_fel"] == 1 and p["fel"][0]["fel"] == "kundnummer saknas"
    assert client.get("/api/crm/m3/konton/40001", headers=SALJ).status_code == 404     # provläsningen sparade inget
    assert _ladda(text).json()["nya"] == 1
    assert client.get("/api/crm/m3/konton/40001", headers=SALJ).status_code == 200


def test_maskinen_behover_nyckeln_och_nyckeln_visas_en_gang():
    client.post("/api/crm/m3/katalog", headers=ADMIN, files={"fil": ("Mappning.xlsx", _bok())})
    fil = {"fil": ("natt.csv", _rad("55001", "Exempel Natt AB").encode(), "text/csv")}
    assert client.post("/api/crm/m3/flode/maskin", files=fil).status_code == 401
    assert client.post("/api/crm/m3/nyckel", headers=SALJ).status_code == 403
    k = client.post("/api/crm/m3/nyckel", headers=ADMIN).json()["nyckel"]
    assert k.startswith("m3_") and len(k) > 30
    assert "nyckel" not in client.get("/api/crm/m3/nyckel", headers=ADMIN).json()
    assert client.post("/api/crm/m3/flode/maskin", files=fil, headers={"X-M3-Nyckel": "m3_fel"}).status_code == 401
    r = client.post("/api/crm/m3/flode/maskin", files=fil, headers={"X-M3-Nyckel": k})
    assert r.status_code == 200 and r.json()["nya"] == 1
    assert client.get("/api/crm/m3/korningar", headers=SALJ).json()["korningar"][0]["kalla"] == "maskin"
    client.delete("/api/crm/m3/nyckel", headers=ADMIN)
    assert client.post("/api/crm/m3/flode/maskin", files=fil, headers={"X-M3-Nyckel": k}).status_code == 401


def test_migreringen_skapar_kontakten_och_den_temporara_limiten_galler_till_sitt_datum():
    client.post("/api/crm/m3/katalog", headers=ADMIN, files={"fil": ("Mappning.xlsx", _bok())})
    imorgon = (dt.date.today() + dt.timedelta(days=1)).strftime("%Y%m%d")
    igar = (dt.date.today() - dt.timedelta(days=1)).strftime("%Y%m%d")
    text = ("ZCCUNO;ZCCUNM;OKYREF;ZCCRLM;ZCTCL3;ZCTDC3\r\n60001;Exempel Migrering AB;Anna Exempelsson;50000;80000;" + imorgon +
            "\r\n60002;Exempel Utgången AB;;50000;80000;" + igar + "\r\n")
    assert _ladda(text, lage="migrering").json()["nya"] == 2
    with SessionLocal() as db:
        c = db.query(CrmCustomer).filter(CrmCustomer.motor_customer_id == "60001").one()
        assert [k.name for k in db.query(CrmContact).filter(CrmContact.customer_id == c.id)] == ["Anna Exempelsson"]
    assert client.get("/api/crm/m3/konton/60001", headers=SALJ).json()["kredit"]["limit"] == 80000.0
    assert client.get("/api/crm/m3/konton/60002", headers=SALJ).json()["kredit"]["limit"] == 50000.0


def test_utan_mappningsbok_galler_grundkatalogen_och_mallen_har_ratt_ordning():
    client.delete("/api/crm/m3/katalog", headers=ADMIN)
    k = client.get("/api/crm/m3/katalog", headers=SALJ).json()
    assert k["kalla"] == "inbyggd" and k["n"] == 30
    r = _ladda("OKCUNO;OKCUNM;OKTOWN;OKBLCD\r\n70001;Exempel Grund AB;Lerum;1\r\n").json()
    assert r["nya"] == 1 and r["rubrik"]
    assert client.get("/api/crm/m3/konton/70001", headers=SALJ).json()["kredit"]["sparr_text"] == "Delvis spärrad"
    utan = _ladda("70002;Exempel\r\n")
    assert utan.status_code == 422 and "rubrikrad" in utan.json()["detail"]
    client.post("/api/crm/m3/katalog", headers=ADMIN, files={"fil": ("Mappning.xlsx", _bok())})
    mall = client.get("/api/crm/m3/mall.csv", headers=SALJ)
    assert mall.text.lstrip("\ufeff").splitlines()[0].split(";")[:4] == ["ZCSTAT", "ZCCUNO", "ZCCUCL", "ZCCUNM"]
