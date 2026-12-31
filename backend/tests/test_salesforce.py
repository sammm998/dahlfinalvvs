"""Registrering i Salesforce: kön, inloggningen, upsert på offertens ID, kontot och vad som händer utan anslutning.
Salesforce är här en låtsad server (httpx.MockTransport); inga riktiga uppgifter eller anrop."""
import json
import os
import tempfile
import uuid

_TMP = tempfile.mkdtemp(prefix="salesforce-")
os.environ.setdefault("VVS_DATABASE_URL", f"sqlite:///{_TMP}/sf.db")
os.environ.setdefault("VVS_STORAGE_ROOT", os.path.join(_TMP, "storage"))
os.environ.setdefault("VVS_SECRET_KEY", "test-secret-for-salesforce-0123456789abcdef")

import httpx  # noqa: E402
import pytest  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import admin, crm_api, salesforce  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.crm_models import CrmCustomer, CrmDeal, SalesforceSync  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
SERIE = f"9{uuid.uuid4().int % 10}"         # egen påhittad nummerserie: testfilerna delar databas
app = FastAPI()
app.include_router(crm_api.router)
app.include_router(admin.router)
client = TestClient(app)


def _user(role="member"):
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@example.com", password_hash=hash_password("x" * 12), role=role, name="Exempel")
        db.add(u); db.commit(); db.refresh(u)
        return u.id, {"Authorization": f"Bearer {create_token(u)}"}


class Falsk:
    """En låtsad Salesforce: inloggning, kontosökning och upsert av Opportunity."""

    def __init__(self, konto="0015g00000ABCDEAAA", neka=False):
        self.konto, self.neka, self.poster, self.fragor = konto, neka, {}, []

    def __call__(self, req: httpx.Request) -> httpx.Response:
        p = req.url.path
        if p.endswith("/services/oauth2/token"):
            if self.neka:
                return httpx.Response(400, json={"error": "invalid_client", "error_description": "fel hemlighet"})
            return httpx.Response(200, json={"access_token": "t", "instance_url": "https://exempel.my.salesforce.com"})
        assert req.headers["Authorization"] == "Bearer t"
        if p.endswith("/query"):
            self.fragor.append(req.url.params["q"])
            return httpx.Response(200, json={"records": [{"Id": self.konto}] if self.konto else []})
        if "/sobjects/Opportunity/Dahl_Offert_ID__c/" in p:
            ext = p.rsplit("/", 1)[1]
            ny = ext not in self.poster
            self.poster[ext] = json.loads(req.content)
            return httpx.Response(201, json={"id": "006XX" + ext[-5:], "success": True}) if ny else httpx.Response(204)
        return httpx.Response(404, json=[{"message": "okänd väg " + p}])


@pytest.fixture
def ansluten(monkeypatch):
    for k, v in {"SALESFORCE_LOGIN_URL": "https://exempel.my.salesforce.com", "SALESFORCE_CLIENT_ID": "id",
                 "SALESFORCE_CLIENT_SECRET": "hemlig"}.items():
        monkeypatch.setenv(k, v)


def _affar(h, titel=f"{SERIE}-00001 Exempelhuset"):
    r = client.post("/api/crm/deals", json={"title": titel, "customer": "Exempel Rör & Värme " + uuid.uuid4().hex[:6], "value_sek": 125000,
                                            "heat": "ljummen"}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


def test_utan_anslutning_koas_affaren_och_star_som_inte_ansluten(monkeypatch):
    for k in ("SALESFORCE_LOGIN_URL", "SALESFORCE_CLIENT_ID", "SALESFORCE_CLIENT_SECRET"):
        monkeypatch.delenv(k, raising=False)
    _, h = _user()
    d = _affar(h, f"{SERIE}-00009 Exempelhallen")
    with SessionLocal() as db:
        assert db.get(SalesforceSync, d).status == "väntar"
        ut = salesforce.skicka(db, max_rader=10000)
        assert ut["ej_ansluten"] >= 1
        r = db.get(SalesforceSync, d)
        assert r.status == "ej_ansluten" and "SALESFORCE_CLIENT_SECRET" in r.fel


def test_affaren_blir_en_affarsmojlighet_och_hålls_i_fas(ansluten):
    _, h = _user()
    d = _affar(h)
    with SessionLocal() as db:
        k = db.get(CrmCustomer, db.get(CrmDeal, d).customer_id)
        k.motor_customer_id = "10234"
        db.commit()
    sf = Falsk()
    with SessionLocal() as db:
        ut = salesforce.skicka(db, max_rader=10000, transport=httpx.MockTransport(sf))
        assert ut["skickade"] >= 1
        r = db.get(SalesforceSync, d)
        assert r.status == "skickad" and r.offert_id == f"{SERIE}-00001" and r.sf_id.startswith("006")
    post = sf.poster[f"{SERIE}-00001"]
    assert post["Name"] == f"{SERIE}-00001 Exempelhuset" and post["Amount"] == 125000
    assert post["StageName"] == "Prospecting" and post["AccountId"] == sf.konto
    assert "AccountNumber = '10234'" in sf.fragor[-1]
    # steget byts i CRM:et: samma post i Salesforce får det nya steget, ingen ny post
    assert client.patch(f"/api/crm/deals/{d}", json={"stage": "Förlorad", "lost_reason": "Pris"}, headers=h).status_code == 200
    with SessionLocal() as db:
        assert db.get(SalesforceSync, d).status == "väntar"
        salesforce.skicka(db, max_rader=10000, transport=httpx.MockTransport(sf))
    assert len([k for k in sf.poster if k == f"{SERIE}-00001"]) == 1
    assert sf.poster[f"{SERIE}-00001"]["StageName"] == "Closed Lost" and "Pris" in sf.poster[f"{SERIE}-00001"]["Description"]


def test_ett_importerat_salesforcekonto_anvands_utan_uppslag(ansluten):
    _, h = _user()
    d = _affar(h, f"{SERIE}-00002 Exempelskolan")
    with SessionLocal() as db:
        k = db.get(CrmCustomer, db.get(CrmDeal, d).customer_id)
        k.extern_id = "001XX000003DHPhYAO"
        db.commit()
    sf = Falsk(konto="")
    with SessionLocal() as db:
        salesforce.skicka(db, max_rader=10000, transport=httpx.MockTransport(sf))
    assert sf.poster[f"{SERIE}-00002"]["AccountId"] == "001XX000003DHPhYAO"
    assert not any("Exempelskolan" in q for q in sf.fragor)


def test_en_nekad_inloggning_star_pa_raden_och_kan_skickas_igen(ansluten):
    _, h = _user()
    _, adm = _user("admin")
    d = _affar(h, f"{SERIE}-00003 Exempelgården")
    with SessionLocal() as db:
        salesforce.skicka(db, max_rader=10000, transport=httpx.MockTransport(Falsk(neka=True)))
        r = db.get(SalesforceSync, d)
        assert r.status == "fel" and "fel hemlighet" in r.fel and r.forsok == 1
    lage = client.get("/api/admin/salesforce", headers=adm).json()
    assert lage["ansluten"] is True and any(x["deal_id"] == d and x["status"] == "fel" for x in lage["rader"])
    assert client.post(f"/api/admin/salesforce/{d}/igen", headers=adm).status_code == 200
    with SessionLocal() as db:
        assert db.get(SalesforceSync, d).status == "väntar"


def test_stegkartan_kan_andras_och_bara_administratoren_ser_salesforce():
    _, h = _user()
    _, adm = _user("admin")
    assert client.get("/api/admin/salesforce", headers=h).status_code == 403
    r = client.put("/api/admin/salesforce/steg", json={"steg": {"Kalkyl pågår": "Needs Analysis", "Okänt": "x"}}, headers=adm)
    assert r.json()["steg"]["Kalkyl pågår"] == "Needs Analysis" and "Okänt" not in r.json()["steg"]


def test_en_borttagen_affar_som_inte_kommit_fram_slapps_ur_kon():
    _, h = _user()
    d = _affar(h, f"{SERIE}-00004 Exempelvillan")
    assert client.delete(f"/api/crm/deals/{d}", headers=h).status_code == 200
    with SessionLocal() as db:
        assert db.get(SalesforceSync, d) is None
