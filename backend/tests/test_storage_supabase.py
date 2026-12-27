"""Direktuppladdning till Supabase Storage. Sandlådan når inte supabase.co, så HTTP-anropen ersätts
med svar som motsvarar Supabases API. Det som prövas är vår logik: att tjänstenyckeln aldrig går till
webbläsaren, att en halv fil inte bokförs som klar, och att disklagringen används när inget är satt."""
import os
import tempfile

_TMP = tempfile.mkdtemp(prefix="crm-sb-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/crm.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-storage-supabase-0123456789ab"

import pytest  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import crm_api, crm_fas3, storage_supabase as sb  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.config import settings  # noqa: E402
from app.crm_models import CrmUpload  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
app.include_router(crm_api.router)
app.include_router(crm_fas3.router)
client = TestClient(app)


def _user():
    import uuid
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@sb.test", password_hash=hash_password("x" * 12),
                 role="member", name="Säljare")
        db.add(u); db.commit(); db.refresh(u)
        return {"Authorization": f"Bearer {create_token(u)}"}


@pytest.fixture
def pa(monkeypatch):
    """Slår på Supabase och fångar vad som skickas, utan att något lämnar maskinen."""
    monkeypatch.setattr(settings, "supabase_url", "https://proj.supabase.co", raising=False)
    monkeypatch.setattr(settings, "supabase_service_key", "service-nyckel-hemlig", raising=False)
    monkeypatch.setattr(settings, "supabase_bucket", "underlag", raising=False)
    monkeypatch.setattr(sb, "signed_upload",
                        lambda path: {"url": f"https://proj.supabase.co/storage/v1/object/upload/sign/underlag/{path}?token=abc",
                                      "path": path})
    return monkeypatch


def test_disk_is_used_when_supabase_is_not_configured():
    h = _user()
    assert sb.enabled() is False
    assert client.get("/api/crm/storage", headers=h).json()["lagring"] == "disk"
    r = client.post("/api/crm/uploads/direct", json={"filename": "a.ifc", "size_bytes": 10}, headers=h)
    assert r.status_code == 409


def test_browser_gets_a_signed_address_and_never_the_service_key(pa):
    h = _user()
    assert client.get("/api/crm/storage", headers=h).json()["lagring"] == "supabase"
    r = client.post("/api/crm/uploads/direct",
                    json={"filename": "Modell 4075 (A3).ifc", "size_bytes": 257 * 1024 ** 2}, headers=h)
    assert r.status_code == 201, r.text
    j = r.json()
    assert settings.supabase_service_key not in str(j)        # nyckeln får aldrig med
    assert j["upload_url"].startswith("https://proj.supabase.co/storage/v1/object/upload/sign/underlag/")
    assert j["path"].startswith(j["id"] + "/")
    assert "(" not in j["path"] and " " not in j["path"]      # filnamnet rensat för en URL


def test_half_a_file_is_not_booked_as_finished(pa):
    h = _user()
    j = client.post("/api/crm/uploads/direct", json={"filename": "stor.ifc", "size_bytes": 1000}, headers=h).json()
    borttagna = []
    pa.setattr(sb, "head", lambda path: 400)                  # bara 400 av 1000 byte kom fram
    pa.setattr(sb, "remove", lambda path: borttagna.append(path))
    r = client.post(f"/api/crm/uploads/{j['id']}/direct-complete", headers=h)
    assert r.status_code == 409 and "ofullständig" in r.json()["detail"]
    assert borttagna == [j["path"]]                           # resterna städas bort
    with SessionLocal() as db:
        assert db.get(CrmUpload, j["id"]).status == "uppladdning"


def test_missing_file_is_not_booked_as_finished(pa):
    h = _user()
    j = client.post("/api/crm/uploads/direct", json={"filename": "borta.ifc", "size_bytes": 50}, headers=h).json()
    pa.setattr(sb, "head", lambda path: None)
    r = client.post(f"/api/crm/uploads/{j['id']}/direct-complete", headers=h)
    assert r.status_code == 409 and "finns inte i lagringen" in r.json()["detail"]


def test_whole_file_is_booked_and_gets_a_time_limited_link(pa):
    h = _user()
    j = client.post("/api/crm/uploads/direct", json={"filename": "hel.ifc", "size_bytes": 50}, headers=h).json()
    pa.setattr(sb, "head", lambda path: 50)
    assert client.post(f"/api/crm/uploads/{j['id']}/direct-complete", headers=h).json()["status"] == "klar"
    pa.setattr(sb, "signed_download", lambda path, seconds=3600: f"https://proj.supabase.co/s/{path}?t=x")
    lank = client.get(f"/api/crm/uploads/{j['id']}/link", headers=h).json()
    assert lank["giltig_sekunder"] == 3600 and settings.supabase_service_key not in lank["url"]


def test_file_name_is_cleaned_for_a_url():
    assert sb.safe_path("abc", "4075-A3-40 V-30001_abstractBIM.ifc") == "abc/4075-A3-40-V-30001_abstractBIM.ifc"
    assert sb.safe_path("abc", "../../etc/passwd") == "abc/etc-passwd"
    assert sb.safe_path("abc", "???") == "abc/fil"
