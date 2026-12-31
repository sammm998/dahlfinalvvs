"""AI-behörighet per användare: grundregeln, egna listor, administratören och spärren i ingångarna."""
import os
import tempfile
import uuid

_TMP = tempfile.mkdtemp(prefix="ai-access-")
os.environ.setdefault("VVS_DATABASE_URL", f"sqlite:///{_TMP}/ai.db")
os.environ.setdefault("VVS_STORAGE_ROOT", os.path.join(_TMP, "storage"))
os.environ.setdefault("VVS_SECRET_KEY", "test-secret-for-ai-access-0123456789abcdef")

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import admin, ai_access, desk  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
app.include_router(admin.router)
app.include_router(desk.router)
client = TestClient(app)


def _user(role="member"):
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@example.com", password_hash=hash_password("x" * 12), role=role)
        db.add(u); db.commit(); db.refresh(u)
        return u.id, {"Authorization": f"Bearer {create_token(u)}"}


def _moduler(uid):
    with SessionLocal() as db:
        return ai_access.moduler(db, db.get(User, uid))


def test_grundregeln_ger_alla_ai_tills_administratoren_kraver_behorighet():
    _, adm = _user("admin")
    uid, _ = _user()
    client.put("/api/admin/ai-behorighet", json={"kraver_behorighet": False}, headers=adm)
    assert _moduler(uid) == list(ai_access.MODULER)
    r = client.put("/api/admin/ai-behorighet", json={"kraver_behorighet": True}, headers=adm)
    assert r.status_code == 200 and r.json()["kraver_behorighet"] is True
    assert _moduler(uid) == []
    client.put("/api/admin/ai-behorighet", json={"kraver_behorighet": False}, headers=adm)


def test_egen_lista_vinner_over_grundregeln_och_administratoren_har_allt():
    aid, adm = _user("admin")
    uid, _ = _user()
    r = client.put(f"/api/admin/users/{uid}", json={"ai_moduler": ["beskrivning"]}, headers=adm)
    assert r.json()["ai"] == {"moduler": ["beskrivning"], "kalla": "egen behörighet"}
    assert client.put(f"/api/admin/users/{uid}", json={"ai_moduler": ["okand"]}, headers=adm).status_code == 400
    r = client.put(f"/api/admin/users/{uid}", json={"ai_grundregel": True}, headers=adm)
    assert r.json()["ai"]["kalla"] == "tjänstens grundregel"
    with SessionLocal() as db:
        a = db.get(User, aid)
        a.ai_moduler = []
        db.commit()
    assert _moduler(aid) == list(ai_access.MODULER), "en administratör har alltid alla moduler"


def test_bara_administratoren_andrar_behorigheten():
    uid, member = _user()
    assert client.put("/api/admin/ai-behorighet", json={"kraver_behorighet": True}, headers=member).status_code == 403
    assert client.put(f"/api/admin/users/{uid}", json={"ai_moduler": list(ai_access.MODULER)}, headers=member).status_code == 403


def test_agenten_svarar_403_med_vem_som_slar_pa_den():
    _, adm = _user("admin")
    uid, member = _user()
    client.put(f"/api/admin/users/{uid}", json={"ai_moduler": ["beskrivning"]}, headers=adm)
    r = client.post("/api/desk/ask", json={"fraga": "hej"}, headers=member)
    assert r.status_code == 403 and "administratör" in r.json()["detail"]


def test_matarens_sparr_galler_varje_anrop_for_den_som_saknar_modulen():
    _, adm = _user("admin")
    uid, _ = _user()
    client.put(f"/api/admin/users/{uid}", json={"ai_moduler": ["agent"]}, headers=adm)
    with SessionLocal() as db:
        assert ai_access.blocked(db, uid, "agent") is None
        assert "inte påslagen" in ai_access.blocked(db, uid, "ritning")
        assert ai_access.blocked(db, uid, None) is None, "utan känd modul räcker någon modul"
        assert ai_access.blocked(db, None, "ritning") is None, "tjänstens egna processer spärras inte"
    client.put(f"/api/admin/users/{uid}", json={"ai_moduler": []}, headers=adm)
    with SessionLocal() as db:
        assert ai_access.blocked(db, uid, None)
