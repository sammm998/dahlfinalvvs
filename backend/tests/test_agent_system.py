"""Agenten kan göra det användaren kan: slår upp funktionen, utför den som användaren, visar sidan live."""
import json
import os
import tempfile
import uuid

_tmp = tempfile.mkdtemp()
os.environ.setdefault("VVS_DATABASE_URL", f"sqlite:///{_tmp}/t.db")
os.environ.setdefault("VVS_STORAGE_ROOT", f"{_tmp}/store")

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.db import Base, Project, SessionLocal, User, engine  # noqa: E402
from app import desk as desk_mod  # noqa: E402
from app.agent import run_turn  # noqa: E402

Base.metadata.create_all(engine)


def _user():
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@example.com", password_hash=hash_password("x" * 12))
        db.add(u); db.commit(); db.refresh(u)
        return u.id, {"Authorization": f"Bearer {create_token(u)}"}


def _scripted(steps):
    """En modell som gör precis de anrop provet säger, en runda i taget, och sedan svarar."""
    it = iter(steps)

    def ask(items, tools, prev):
        names = {t["name"] for t in tools}
        assert {"sok_funktion", "utfor", "visa_sida", "visa_bild"} <= names
        try:
            calls = next(it)
        except StopIteration:
            return {"calls": [], "text": "Klart.", "id": "x"}
        return {"calls": [{"call_id": str(i), "name": n, "arguments": json.dumps(a)} for i, (n, a) in enumerate(calls)],
                "id": "x"}
    return ask


def test_the_agent_creates_a_project_and_shows_it_live():
    uid, _ = _user()
    db = SessionLocal()
    u = db.get(User, uid)
    d = desk_mod.Desk(db, u)
    events = []
    out = run_turn(d, _scripted([
        [("sok_funktion", {"ord": "projekt skapa"})],
        [("utfor", {"metod": "POST", "sokvag": "/api/projects", "data": {"name": "Exempel agentprojekt"}})],
        [("utfor", {"metod": "DELETE", "sokvag": "/api/projects/abc"}), ("utfor", {"metod": "GET", "sokvag": "/api/admin/users"})],
        [("visa_sida", {"sida": "/projekt"}), ("visa_sida", {"sida": "https://example.com"})],
        [("utfor", {"metod": "POST", "sokvag": "/api/crm/offers/abc/send", "data": {}}),
         ("utfor", {"metod": "POST", "sokvag": "/api/motor/admin/x"})],
    ]), "Skapa ett projekt", tools=desk_mod._Registry, on_event=events.append, max_rounds=8)
    assert out["svar"] == "Klart."
    sok = out["verktyg"][0]["resultat"]
    assert any(f["sokvag"] == "/api/projects" and f["metod"] == "POST" for f in sok["funktioner"])
    skapa = out["verktyg"][1]["resultat"]
    assert skapa["ok"] and skapa["visa"].startswith("/projects/")
    assert db.query(Project).filter(Project.owner_id == uid, Project.name == "Exempel agentprojekt").count() == 1
    assert out["verktyg"][2]["resultat"]["forslag"]["metod"] == "DELETE" and d.proposals
    assert "fel" in out["verktyg"][3]["resultat"]
    assert out["verktyg"][4]["resultat"] == {"visa": "/projekt"} and "fel" in out["verktyg"][5]["resultat"]
    assert out["verktyg"][6]["resultat"]["forslag"]["sokvag"] == "/api/crm/offers/abc/send" and len(d.proposals) == 2
    assert "fel" in out["verktyg"][7]["resultat"]
    assert [e["typ"] for e in events].count("verktyg") == 8 and events[0]["typ"] == "tanker"
    db.close()


def test_the_stream_sends_each_step_and_then_the_answer(monkeypatch):
    import tools.astra_transport as tr
    from app import api_budget
    monkeypatch.setattr(api_budget, "require", lambda *a, **k: None)
    monkeypatch.setattr(tr, "agent_transport", lambda **k: _scripted([[("visa_sida", {"sida": "/portal#crm-pipeline"})]]))
    _, h = _user()
    c = TestClient(app)
    r = c.post("/api/desk/ask/stream", json={"fraga": "Visa pipelinen"}, headers=h)
    assert r.status_code == 200
    rows = [json.loads(x) for x in r.text.splitlines() if x.strip()]
    typer = [x["typ"] for x in rows]
    assert typer[0] == "tanker" and "verktyg" in typer and typer[-1] == "klart"
    step = next(x for x in rows if x["typ"] == "verktyg")
    assert step["visa"] == "/portal#crm-pipeline"
    assert rows[-1]["svar"] == "Klart."


def test_the_agent_finds_what_lives_behind_the_motor_and_the_customer_portal():
    from app.agent_system import _sok, _visa, _page_for
    for ord_, want in (("mängdning offert", "/api/motor/mangd"), ("altech korsning", "/api/motor/radiator"),
                       ("badrum alterna", "/api/motor/badrum"), ("besparing", "/api/motor/besparing"),
                       ("krav", "/api/motor/krav"), ("artikel pris", "/api/motor/artiklar"),
                       ("förfrågan", "/api/crm/forfragningar"), ("kundportal", "/api/kundportal")):
        top = [f["sokvag"] for f in _sok(None, ord_)["funktioner"][:6]]
        assert any(t.startswith(want) for t in top), (ord_, top)
    assert not any(f["sokvag"].startswith("/api/motor/{") for f in _sok(None, "motor")["funktioner"])
    assert _visa(None, "/kundportal") == {"visa": "/kundportal"}
    assert _page_for("/api/kundportal/customers", "GET", {}) == "/kundportal"
    assert _page_for("/api/motor/radiator", "POST", {}) == "/portal#radiator"


def test_the_agent_falls_back_to_claude_when_the_first_model_says_no(monkeypatch):
    import tools.astra_transport as astra
    import tools.claude_transport as claude
    monkeypatch.setattr(astra, "available", lambda: (True, "x"))
    monkeypatch.setattr(claude, "available", lambda: (True, "x"))
    monkeypatch.delenv("VVS_AGENT_MODEL", raising=False)

    def broken(**k):
        def ask(items, tools, prev=None):
            raise RuntimeError("Incorrect API key provided")
        return ask
    monkeypatch.setattr(astra, "agent_transport", broken)
    monkeypatch.setattr(claude, "agent_transport", lambda **k: _scripted([[("visa_sida", {"sida": "/kundportal"})]]))
    t = desk_mod._agent_transport()
    first = t([{"role": "user", "content": "visa kundportalen"}], [{"name": n} for n in ("sok_funktion", "utfor", "visa_sida", "visa_bild")])
    assert first["calls"][0]["name"] == "visa_sida"


def test_claude_keeps_the_whole_conversation_itself(monkeypatch):
    import tools.claude_transport as claude
    sent = []
    replies = iter([{"content": [{"type": "tool_use", "id": "t1", "name": "visa_sida", "input": {"sida": "/cad"}},
                                 {"type": "tool_use", "id": "t2", "name": "visa_sida", "input": {"sida": "/kam"}}]},
                    {"content": [{"type": "text", "text": "Klart."}], "stop_reason": "end_turn"}])
    monkeypatch.setattr(claude, "_call", lambda body, src: (sent.append(json.loads(json.dumps(body))), next(replies))[1])
    ask = claude.agent_transport(extra_instructions="EXTRA")
    out = ask([{"role": "user", "content": "visa cad och kam"}], [{"name": "visa_sida", "parameters": {}}])
    assert [c["name"] for c in out["calls"]] == ["visa_sida", "visa_sida"]
    out = ask([{"type": "function_call_output", "call_id": "t1", "output": "{}"},
               {"type": "function_call_output", "call_id": "t2", "output": "{}"}], [{"name": "visa_sida", "parameters": {}}], "x")
    assert out["text"] == "Klart."
    msgs = sent[1]["messages"]
    assert [m["role"] for m in msgs] == ["user", "assistant", "user"]
    assert [b["tool_use_id"] for b in msgs[2]["content"]] == ["t1", "t2"]
    assert "EXTRA" in sent[0]["system"]


def test_an_account_deletes_itself_and_what_is_only_its_own():
    from app.db import CreditEntry, Drawing
    c = TestClient(app)
    mail = f"radera-{uuid.uuid4().hex[:6]}@example.com"
    r = c.post("/api/auth/register", json={"email": mail, "password": "Losenord123!"})
    h = {"Authorization": f"Bearer {r.json()['access_token']}"}
    pid = c.post("/api/projects", json={"name": "Raderas"}, headers=h).json()["id"]
    assert c.post("/api/me/radera", json={"losenord": "fel"}, headers=h).status_code == 403
    with SessionLocal() as db:
        uid = db.query(User).filter_by(email=mail).one().id
        n_kredit = db.query(CreditEntry).filter_by(user_id=uid).count()
    r = c.post("/api/me/radera", json={"losenord": "Losenord123!"}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["projekt"] == 1
    with SessionLocal() as db:
        assert db.query(User).filter_by(email=mail).first() is None
        assert db.get(Project, pid) is None
        assert db.query(CreditEntry).filter_by(user_id=uid).count() == 0      # reskontran står kvar utan namn
        assert db.query(CreditEntry).filter(CreditEntry.user_id.is_(None)).count() >= n_kredit
    assert c.get("/api/projects", headers=h).status_code == 401
    assert c.post("/api/auth/login", data={"username": mail, "password": "Losenord123!"}).status_code in (400, 401)


def test_shared_work_stops_the_deletion():
    from app.crm_models import CrmDeal
    uid, h = _user()
    with SessionLocal() as db:
        db.add(CrmDeal(title="Delad affär", owner_id=uid)); db.commit()
        u = db.get(User, uid); u.password_hash = __import__("app.auth", fromlist=["x"]).hash_password("Losenord123!"); db.commit()
    r = TestClient(app).post("/api/me/radera", json={"losenord": "Losenord123!"}, headers=h)
    assert r.status_code == 409 and "crm_deals" in r.json()["detail"]
    from app.agent_system import _utfor
    assert "fel" in _utfor(None, "POST", "/api/me/radera", data={"losenord": "x"})
