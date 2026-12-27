import os
import tempfile

_TMP = tempfile.mkdtemp(prefix="adm-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/a.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-admin-recover-0123456789"

from app import admin_recover  # noqa: E402
from app.auth import hash_password  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)


def test_kontot_blir_admin_en_gang(monkeypatch):
    monkeypatch.setenv("VVS_ADMIN_RECOVER_EMAIL", "Agare@Exempel.se")
    assert admin_recover.run() == "saknas"
    with SessionLocal() as db:
        db.add(User(email="agare@exempel.se", password_hash=hash_password("x" * 12), role="member")); db.commit()
    assert admin_recover.run() == "klar"
    with SessionLocal() as db:
        u = db.query(User).filter(User.email == "agare@exempel.se").one()
        assert u.role == "admin"
        u.role = "member"; db.commit()           # en senare nedgradering ska stå sig
    assert admin_recover.run() == "redan gjort"
    with SessionLocal() as db:
        assert db.query(User).filter(User.email == "agare@exempel.se").one().role == "member"


def test_utan_variabel_gors_inget(monkeypatch):
    monkeypatch.delenv("VVS_ADMIN_RECOVER_EMAIL", raising=False)
    assert admin_recover.run() is None
