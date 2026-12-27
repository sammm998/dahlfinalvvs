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
