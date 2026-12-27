"""Massuppladdning: en ZIP med en hel handling blir en ritning per fil. CAD-blad lagras komprimerade."""
import io
import os
import tempfile
import zipfile

_tmp = tempfile.mkdtemp()
os.environ.setdefault("VVS_DATABASE_URL", f"sqlite:///{_tmp}/t.db")
os.environ.setdefault("VVS_STORAGE_ROOT", f"{_tmp}/store")

import pymupdf  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.db import Base, engine, SessionLocal, CadSheet, CadRevision, repack_large_json  # noqa: E402

Base.metadata.create_all(engine)
c = TestClient(app)


def _pdf(text: str) -> bytes:
    d = pymupdf.open(); pg = d.new_page(width=842, height=595)
    pg.draw_line((50, 50), (500, 50)); pg.insert_text((60, 80), text)
    b = d.tobytes(); d.close(); return b


def _login():
    import uuid
    from app.auth import create_token, hash_password
    from app.db import User
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@example.com", password_hash=hash_password("x" * 12))
        db.add(u); db.commit(); db.refresh(u)
        return {"Authorization": f"Bearer {create_token(u)}"}


def test_a_zip_of_drawings_becomes_one_drawing_per_file():
    h = _login()
    pid = c.post("/api/projects", json={"name": "Exempel ZIP"}, headers=h).json()["id"]
    buf = io.BytesIO()
    pdfs = [_pdf(f"Exempelritning {n}") for n in range(12)]
    with zipfile.ZipFile(buf, "w") as z:
        for n in range(12):
            z.writestr(f"Plan {n // 4}/V-{n:02d}.pdf", pdfs[n])
        z.writestr("V-00-kopia.pdf", pdfs[0])                          # samma fil igen: känns igen
        z.writestr("trasig.pdf", b"%PDF-inte en pdf")
        z.writestr("__MACOSX/._V-00.pdf", b"x")
        z.writestr("läsmig.txt", b"hej")
    r = c.post(f"/api/projects/{pid}/drawings/zip", files={"file": ("handling.zip", buf.getvalue(), "application/zip")},
               headers=h)
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["uploaded"] == 12 and j["duplicates"] == 1
    assert [f["file"] for f in j["failed"]] == ["trasig.pdf"]
    names = {d["filename"] for d in c.get(f"/api/projects/{pid}", headers=h).json()["drawings"]}
    assert len(names) == 12 and "V-11.pdf" in names


def test_a_zip_with_only_a_model_says_so():
    h = _login()
    pid = c.post("/api/projects", json={"name": "Exempel IFC-ZIP"}, headers=h).json()["id"]
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("modell.ifc", "ISO-10303-21;")
    j = c.post(f"/api/projects/{pid}/drawings/zip", files={"file": ("m.zip", buf.getvalue())}, headers=h).json()
    assert j["ifc_only"] is True and j["uploaded"] == 0


def test_cad_content_is_stored_packed_and_reads_back_the_same():
    from sqlalchemy import text
    h = _login()
    pid = c.post("/api/projects", json={"name": "Exempel CAD"}, headers=h).json()["id"]
    sid = c.post("/api/cad/sheets", json={"project_id": pid, "name": "Blad"}, headers=h).json()["id"]
    db = SessionLocal()
    s = db.get(CadSheet, sid)
    big = {**(s.content or {}), "objects": [{"id": f"o{i}", "kind": "line", "a": [i, 0], "b": [i, 1000]} for i in range(4000)]}
    s.content = big
    db.add(CadRevision(sheet_id=sid, revision=1, content=big)); db.commit(); db.close()
    with engine.connect() as cx:
        kinds = cx.execute(text("select typeof(content) from cad_sheets where id=:i"), {"i": sid}).scalar()
        n = cx.execute(text("select length(content) from cad_sheets where id=:i"), {"i": sid}).scalar()
    assert kinds == "blob" and n < 200_000
    db = SessionLocal()
    assert db.get(CadSheet, sid).content == big
    db.close()
    # en rad sparad okomprimerat innan packningen fanns packas om och läses likadant
    import json
    with engine.begin() as cx:
        cx.execute(text("update cad_revisions set content=:t where sheet_id=:i"), {"t": json.dumps(big), "i": sid})
    got = repack_large_json(pause_s=0)
    assert got["packed"] >= 1
    db = SessionLocal()
    assert db.query(CadRevision).filter(CadRevision.sheet_id == sid).first().content == big
    db.close()


def test_smarthangers_pipes_and_hangers_are_packed_and_old_rows_repack():
    import json
    from sqlalchemy import text
    from app.db import HangerSet, Project, User
    with SessionLocal() as db:
        u = User(email="hs@example.com", password_hash="x"); db.add(u); db.flush()
        p = Project(name="Exempel SmartHangers", owner_id=u.id); db.add(p); db.flush()
        pipes = {"segments": [{"id": f"s{i}", "a": [i, 0, 2.7], "b": [i + 1, 0, 2.7], "dn": 22} for i in range(3000)]}
        hangers = [{"id": f"h{i}", "at": [i, 0, 2.7], "typ": "Exempelupphängning"} for i in range(1500)]
        hs = HangerSet(project_id=p.id, name="Exempel", pipes=pipes, hangers=hangers); db.add(hs); db.commit()
        sid = hs.id
    with engine.connect() as cx:
        assert cx.execute(text("select typeof(pipes), typeof(hangers) from hanger_sets where id=:i"), {"i": sid}).one() == ("blob", "blob")
    with engine.begin() as cx:
        cx.execute(text("update hanger_sets set pipes=:p, hangers=:h where id=:i"),
                   {"p": json.dumps(pipes), "h": json.dumps(hangers), "i": sid})
    assert repack_large_json(pause_s=0)["packed"] >= 2
    with SessionLocal() as db:
        hs = db.get(HangerSet, sid)
        assert hs.pipes == pipes and hs.hangers == hangers
