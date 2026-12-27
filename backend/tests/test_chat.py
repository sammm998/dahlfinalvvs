"""Intern chatt: kanaler med människor och agenter, @-taggning, inbjudan och agentsvar.

Testerna körs utan språkmodell, alltså i kommandoläge. Det är också det läge en installation
hamnar i innan nyckeln är satt, så det är värt att veta att allt fungerar där.
"""
import os
import tempfile
import uuid

_TMP = tempfile.mkdtemp(prefix="chat-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/chat.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-chat-only-0123456789abcdef"
os.environ.pop("OPENAI_API_KEY", None)          # kommandoläge
os.environ.pop("VVS_OPENAI_CONFIG_FILE", None)

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import chat_agents, chat_api, crm_api  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.crm_models import CrmCustomer  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
app.include_router(chat_api.router)
app.include_router(crm_api.router)
client = TestClient(app)


def _user(namn="Anna Andersson"):
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@chat.test", password_hash=hash_password("x" * 12),
                 role="member", name=namn)
        db.add(u); db.commit(); db.refresh(u)
        return u.id, {"Authorization": f"Bearer {create_token(u)}"}


def _kanal(h, agenter=(), personer=()):
    r = client.post("/api/chat/channels", json={"name": "Kanal " + uuid.uuid4().hex[:5],
                                                "agenter": list(agenter), "personer": list(personer)}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


# ---------------------------------------------------------------- laget
def test_agentlaget_listas_med_sina_kommandon():
    r = client.get("/api/chat/agents")
    assert r.status_code == 200
    j = r.json()
    ids = {a["id"] for a in j["agenter"]}
    assert {"kund", "pris", "ritning", "projektering", "offert"} <= ids
    kund = next(a for a in j["agenter"] if a["id"] == "kund")
    assert any(k["namn"] == "skapa_kund" for k in kund["kommandon"])
    assert j["ai"] is False          # ingen nyckel i testmiljön


def test_varje_agent_har_minst_ett_verktyg():
    for a in chat_agents.ROSTER:
        assert chat_agents.tools_for(a["id"]), f"{a['id']} saknar verktyg"


# ---------------------------------------------------------------- kanaler
def test_kanal_skapas_med_agenter_och_personer():
    _, h = _user()
    uid2, _ = _user("Bertil Berg")
    kid = _kanal(h, agenter=["kund", "pris"], personer=[uid2])
    j = client.get(f"/api/chat/channels/{kid}", headers=h).json()
    typer = {(m["typ"], m["id"]) for m in j["medlemmar"]}
    assert ("agent", "kund") in typer and ("agent", "pris") in typer
    assert sum(1 for m in j["medlemmar"] if m["typ"] == "user") == 2
    assert j["meddelanden"][0]["typ"] == "system"


def test_utomstaende_ser_inte_kanalen():
    _, h1 = _user()
    _, h2 = _user()
    kid = _kanal(h1)
    assert client.get(f"/api/chat/channels/{kid}", headers=h2).status_code == 404
    assert client.post(f"/api/chat/channels/{kid}/messages", json={"text": "hej"}, headers=h2).status_code == 404


def test_kanal_utan_namn_avvisas():
    _, h = _user()
    assert client.post("/api/chat/channels", json={"name": "   "}, headers=h).status_code == 422


def test_bjud_in_agent_och_person_i_efterhand():
    _, h = _user()
    uid2, _ = _user("Cecilia Cederlund")
    kid = _kanal(h)
    assert client.post(f"/api/chat/channels/{kid}/members", json={"typ": "agent", "id": "ritning"},
                       headers=h).status_code == 201
    assert client.post(f"/api/chat/channels/{kid}/members", json={"typ": "user", "id": uid2},
                       headers=h).status_code == 201
    # samma igen ska avvisas, inte dubbleras
    assert client.post(f"/api/chat/channels/{kid}/members", json={"typ": "agent", "id": "ritning"},
                       headers=h).status_code == 409
    assert client.post(f"/api/chat/channels/{kid}/members", json={"typ": "agent", "id": "finns-inte"},
                       headers=h).status_code == 404


def test_sista_manniskan_kan_inte_tas_bort():
    _, h = _user()
    uid, _ = _user()
    kid = _kanal(h)
    r = client.delete(f"/api/chat/channels/{kid}/members/user/{uid}", headers=h)
    assert r.status_code == 404           # är inte med
    me = client.get(f"/api/chat/channels/{kid}", headers=h).json()["medlemmar"]
    jag = next(m for m in me if m["typ"] == "user")
    assert client.delete(f"/api/chat/channels/{kid}/members/user/{jag['id']}", headers=h).status_code == 409


# ---------------------------------------------------------------- samtalet
def test_ensam_agent_svarar_utan_att_taggas():
    _, h = _user()
    kid = _kanal(h, agenter=["kund"])
    r = client.post(f"/api/chat/channels/{kid}/messages", json={"text": "vad kan du?"}, headers=h)
    assert r.status_code == 201
    m = r.json()["meddelanden"]
    assert m[0]["typ"] == "user"
    assert m[1]["typ"] == "agent" and m[1]["av"] == "kund"
    assert "skapa_kund" in m[1]["text"]          # kommandolistan i AI-löst läge


def test_flera_agenter_svarar_bara_den_som_taggas():
    _, h = _user()
    kid = _kanal(h, agenter=["kund", "pris", "ritning"])
    r = client.post(f"/api/chat/channels/{kid}/messages",
                    json={"text": "@ritning hur läser jag en skala?"}, headers=h)
    svar = [m for m in r.json()["meddelanden"] if m["typ"] == "agent"]
    assert len(svar) == 1 and svar[0]["av"] == "ritning"


def test_flera_agenter_ingen_taggad_ger_inget_agentsvar():
    _, h = _user()
    kid = _kanal(h, agenter=["kund", "pris"])
    r = client.post(f"/api/chat/channels/{kid}/messages", json={"text": "god morgon"}, headers=h)
    assert all(m["typ"] != "agent" for m in r.json()["meddelanden"])


def test_person_kan_taggas_utan_att_nagon_agent_svarar():
    _, h = _user("Anna Andersson")
    uid2, _ = _user("Bertil Berg")
    kid = _kanal(h, agenter=["kund"], personer=[uid2])
    r = client.post(f"/api/chat/channels/{kid}/messages",
                    json={"text": "@bertilberg tittar du på detta?"}, headers=h)
    j = r.json()["meddelanden"]
    assert ["user", uid2] in j[0]["taggade"]
    assert all(m["typ"] != "agent" for m in j)       # bara personen taggades


# ---------------------------------------------------------------- agenten utför saker
def test_agenten_skapar_kund_pa_riktigt():
    _, h = _user()
    kid = _kanal(h, agenter=["kund"])
    namn = "Exempel Rör AB " + uuid.uuid4().hex[:5]
    r = client.post(f"/api/chat/channels/{kid}/messages",
                    json={"text": f"skapa_kund namn={namn} orgnr=556677-8899"}, headers=h)
    agent = [m for m in r.json()["meddelanden"] if m["typ"] == "agent"][0]
    assert namn in agent["text"]
    assert agent["verktyg"][0]["namn"] == "skapa_kund"
    # och kunden finns i CRM
    with SessionLocal() as db:
        c = db.query(CrmCustomer).filter(CrmCustomer.name == namn).one_or_none()
        assert c is not None and c.org_no == "556677-8899"
    assert any(x["id"] == c.id for x in client.get("/api/crm/customers", headers=h).json())


def test_agenten_sager_ifran_nar_kunden_redan_finns():
    _, h = _user()
    kid = _kanal(h, agenter=["kund"])
    namn = "Dubbel " + uuid.uuid4().hex[:5]
    client.post(f"/api/chat/channels/{kid}/messages", json={"text": f"skapa_kund namn={namn}"}, headers=h)
    r = client.post(f"/api/chat/channels/{kid}/messages", json={"text": f"skapa_kund namn={namn}"}, headers=h)
    agent = [m for m in r.json()["meddelanden"] if m["typ"] == "agent"][0]
    assert "finns redan" in agent["text"]


def test_agenten_skapar_uppgift_som_syns_i_crm():
    _, h = _user()
    kid = _kanal(h, agenter=["kund"])
    r = client.post(f"/api/chat/channels/{kid}/messages",
                    json={"text": "skapa_uppgift vad=Ring Exempelkunden om måtten"}, headers=h)
    agent = [m for m in r.json()["meddelanden"] if m["typ"] == "agent"][0]
    assert "Ring Exempelkunden om måtten" in agent["text"]
    dag = client.get("/api/crm/my-day", headers=h).json()
    assert any("Ring Exempelkunden" in u["title"] for u in dag["uppgifter"])


def test_agenten_vagrar_verktyg_utanfor_sitt_omrade():
    _, h = _user()
    kid = _kanal(h, agenter=["ritning"])
    r = client.post(f"/api/chat/channels/{kid}/messages",
                    json={"text": "skapa_kund namn=Fel Agent AB"}, headers=h)
    agent = [m for m in r.json()["meddelanden"] if m["typ"] == "agent"][0]
    assert "skapa_kund" not in agent["text"].split("\n")[0]    # faller tillbaka på hjälptexten
    with SessionLocal() as db:
        assert db.query(CrmCustomer).filter(CrmCustomer.name == "Fel Agent AB").one_or_none() is None


def test_ritningsagenten_oppnar_mangdningen_i_stallet_for_att_lova_lasa_filen():
    _, h = _user()
    kid = _kanal(h, agenter=["ritning"])
    r = client.post(f"/api/chat/channels/{kid}/messages", json={"text": "oppna_mangdning"}, headers=h)
    agent = [m for m in r.json()["meddelanden"] if m["typ"] == "agent"][0]
    res = agent["verktyg"][0]["resultat"]
    assert res["ui_action"] == {"typ": "oppna", "vy": "ritning"}


def test_kanallistan_visar_senaste_meddelandet():
    _, h = _user()
    kid = _kanal(h, agenter=["kund"])
    client.post(f"/api/chat/channels/{kid}/messages", json={"text": "pipeline"}, headers=h)
    rad = next(k for k in client.get("/api/chat/channels", headers=h).json() if k["id"] == kid)
    assert rad["sist"]["typ"] == "agent"


def test_strommen_kraver_giltig_token():
    _, h = _user()
    kid = _kanal(h)
    assert client.get(f"/api/chat/channels/{kid}/stream?t=skrot").status_code == 401


def test_kommando_med_data_svarar_lasbart():
    """pipeline och sok_kund svarade förut bara "Klart.", vilket inte sa något."""
    _, h = _user()
    kid = _kanal(h, agenter=["kund"])
    client.post(f"/api/chat/channels/{kid}/messages",
                json={"text": "skapa_affar titel=Linden etapp 9 kund=Linden Bygg varde=250000"}, headers=h)
    r = client.post(f"/api/chat/channels/{kid}/messages", json={"text": "pipeline"}, headers=h)
    svar = [m for m in r.json()["meddelanden"] if m["typ"] == "agent"][0]["text"]
    assert "Klart." != svar
    assert "Förfrågan" in svar and "affärer" in svar

    r2 = client.post(f"/api/chat/channels/{kid}/messages", json={"text": "sok_kund namn=Linden Bygg"}, headers=h)
    svar2 = [m for m in r2.json()["meddelanden"] if m["typ"] == "agent"][0]["text"]
    assert "Linden Bygg" in svar2 and "Linden etapp 9" in svar2


def test_ai_status_visar_aldrig_nyckeln():
    _, h = _user()
    j = client.get("/api/chat/ai-status", headers=h).json()
    assert j["ai"] is False and j["nyckel_finns"] is False
    assert "nyckel" not in str(j.get("nyckel_borjar") or "").lower()
    assert all("KEY" not in str(v) or k == "variabler_tjansten_ser" for k, v in j.items())
