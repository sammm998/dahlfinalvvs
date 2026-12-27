"""Kundkortet, aktiviteter, kundvård, sökning, dubbletter, Salesforce-import och exempelprojektet."""
import io
import os
import tempfile
import uuid

_TMP = tempfile.mkdtemp(prefix="crm-kv-")
os.environ.setdefault("VVS_DATABASE_URL", f"sqlite:///{_TMP}/crm.db")
os.environ.setdefault("VVS_STORAGE_ROOT", os.path.join(_TMP, "storage"))
os.environ.setdefault("VVS_SECRET_KEY", "test-secret-for-crm-kundvard-only-0123456789abcdef")

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import crm_api, crm_kundvard, crm_positioner  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (crm_api.router, crm_kundvard.router, crm_positioner.router):
    app.include_router(r)
client = TestClient(app)


def _h(role="säljchef"):
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@kv.test", password_hash=hash_password("x" * 12), role=role,
                 name=f"Användare {uuid.uuid4().hex[:4]}")
        db.add(u); db.commit(); db.refresh(u)
        return {"Authorization": f"Bearer {create_token(u)}"}


def _kund(h, namn=None):
    namn = namn or f"Testkund {uuid.uuid4().hex[:6]} AB"
    r = client.post("/api/crm/deals", json={"title": f"Affär {namn}", "customer": namn, "value_sek": 100000}, headers=h)
    assert r.status_code == 201, r.text
    lista = client.get("/api/crm/kundlista", headers=h).json()["kunder"]
    return next(k for k in lista if k["name"] == namn), r.json()["id"]


def test_aktivitet_ger_senast_kontaktad_och_uppfoljning():
    h = _h()
    k, deal = _kund(h)
    assert k["senast_kontakt"] is None
    r = client.post("/api/crm/activities", json={"customer_id": k["id"], "deal_id": deal, "typ": "samtal",
                                                 "text": "Gick igenom offerten", "uppfoljning_dagar": 3}, headers=h)
    assert r.status_code == 201, r.text
    assert r.json()["uppfoljning"]
    ov = client.get(f"/api/crm/customers/{k['id']}/oversikt", headers=h).json()
    assert ov["nyckeltal"]["dagar_sedan_kontakt"] == 0
    assert ov["aktiviteter"][0]["typ_namn"] == "Samtal"
    assert any("Följ upp" in t["title"] for t in ov["uppgifter"])
    d = client.get(f"/api/crm/deals/{deal}", headers=h).json()
    assert any("Samtal" in e["text"] for e in d["timeline"])
    assert client.post("/api/crm/activities", json={"customer_id": k["id"], "typ": "fax", "text": "x"}, headers=h).status_code == 422


def test_kundkort_sparas_och_sok_hittar():
    h = _h()
    k, deal = _kund(h)
    assert client.put(f"/api/crm/customers/{k['id']}/kort", json={"segment": "Installatör", "ort": "Teststad"}, headers=h).status_code == 200
    r = client.get("/api/crm/sok", params={"q": "teststad"}, headers=h).json()
    assert any(x["id"] == k["id"] for x in r["kunder"])
    r = client.get("/api/crm/sok", params={"q": k["name"][:14]}, headers=h).json()
    assert any(x["id"] == deal for x in r["affarer"])


def test_kundvard_visar_kunder_utan_kontakt():
    h = _h()
    k, _ = _kund(h)
    kv = client.get("/api/crm/kundvard", params={"dagar": 30}, headers=h).json()
    assert any(x["id"] == k["id"] for x in kv["utan_kontakt"])
    client.post("/api/crm/activities", json={"customer_id": k["id"], "typ": "mote", "text": "Möte"}, headers=h)
    kv = client.get("/api/crm/kundvard", params={"dagar": 30}, headers=h).json()
    assert not any(x["id"] == k["id"] for x in kv["utan_kontakt"])


def test_dubbletter_hittas_och_slas_ihop():
    h = _h()
    bas = f"Dubbeltest {uuid.uuid4().hex[:5]}"
    a, deal_a = _kund(h, f"{bas} AB")
    b, deal_b = _kund(h, f"{bas.upper()} Aktiebolag")
    grupper = client.get("/api/crm/dubbletter", headers=h).json()
    g = next(g for g in grupper if {x["id"] for x in g["kunder"]} == {a["id"], b["id"]})
    assert g["grund"] == "samma namn"
    r = client.post(f"/api/crm/customers/{a['id']}/sla-ihop", json={"fran_id": b["id"]}, headers=h)
    assert r.status_code == 200, r.text
    ov = client.get(f"/api/crm/customers/{a['id']}/oversikt", headers=h).json()
    assert {d["id"] for d in ov["affarer"]} >= {deal_a, deal_b}
    assert client.post(f"/api/crm/customers/{a['id']}/sla-ihop", json={"fran_id": b["id"]}, headers=_h("säljare")).status_code == 403


def test_salesforce_import_provkorning_och_skarp():
    h = _h()
    namn = f"Importkund {uuid.uuid4().hex[:5]} AB"
    konton = f"Account Name,Billing City,Industry\n{namn},Teststad,Installatör\n,,\n".encode()
    r = client.post("/api/crm/import/salesforce", data={"typ": "konto", "dry_run": "true"},
                    files={"fil": ("konton.csv", io.BytesIO(konton), "text/csv")}, headers=h).json()
    assert r["skapade"] == 1 and r["antal_hoppade"] == 1
    assert not any(k["name"] == namn for k in client.get("/api/crm/kundlista", headers=h).json()["kunder"])
    client.post("/api/crm/import/salesforce", data={"typ": "konto", "dry_run": "false"},
                files={"fil": ("konton.csv", io.BytesIO(konton), "text/csv")}, headers=h)
    r = client.post("/api/crm/import/salesforce", data={"typ": "konto", "dry_run": "false"},
                    files={"fil": ("konton.csv", io.BytesIO(konton), "text/csv")}, headers=h).json()
    assert r["skapade"] == 0 and r["fanns_redan"] == 1
    kontakter = f"First Name;Last Name;Email;Account Name\nTest;Person;tp@example.com;{namn}\n".encode()
    r = client.post("/api/crm/import/salesforce", data={"typ": "kontakt", "dry_run": "false"},
                    files={"fil": ("k.csv", io.BytesIO(kontakter), "text/csv")}, headers=h).json()
    assert r["skapade"] == 1
    affarer = f"Opportunity Name,Account Name,Amount,Stage,Close Date\nProjekt X,{namn},\"1 250 000\",Closed Won,2026-03-01\n".encode()
    r = client.post("/api/crm/import/salesforce", data={"typ": "affar", "dry_run": "false"},
                    files={"fil": ("a.csv", io.BytesIO(affarer), "text/csv")}, headers=h).json()
    assert r["skapade"] == 1
    k = next(k for k in client.get("/api/crm/kundlista", headers=h).json()["kunder"] if k["name"] == namn)
    assert k["vunnet_sek"] == 1_250_000 and k["kontakter"] == 1


def test_exempelprojektet_laggs_in_och_tas_bort():
    h = _h()
    client.delete("/api/crm/exempel", headers=h)
    r = client.post("/api/crm/exempel", headers=h)
    assert r.status_code == 201, r.text
    assert r.json()["finns"] and r.json()["affarer"] == 7
    pipe = client.get("/api/crm/deals", headers=h).json()
    steg = {d["stage"] for d in (pipe if isinstance(pipe, list) else pipe.get("deals", [])) if "Kv." in d["title"]}
    assert {"Förfrågan", "Offert skickad", "Förhandling", "Vunnen", "Förlorad"} <= steg
    assert client.post("/api/crm/exempel", headers=h).json()["redan"] is True
    kv = client.get("/api/crm/kundvard", params={"dagar": 60}, headers=h).json()
    assert any(k["name"] == "Exempel VVS Montage AB" for k in kv["vilande"])
    r = client.delete("/api/crm/exempel", headers=h)
    assert r.status_code == 200 and r.json()["borttagna_rader"] > 10
    assert client.get("/api/crm/exempel", headers=h).json()["finns"] is False
