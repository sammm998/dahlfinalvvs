"""Exempelritningen: ett påhittat hus som läses, mängdas och öppnas i CAD med ett klick, utan egna filer."""
import os
import tempfile
import uuid

_TMP = tempfile.mkdtemp(prefix="exempel-ritning-")
os.environ.setdefault("VVS_DATABASE_URL", f"sqlite:///{_TMP}/ex.db")
os.environ.setdefault("VVS_STORAGE_ROOT", os.path.join(_TMP, "storage"))
os.environ.setdefault("VVS_SECRET_KEY", "test-secret-for-exempel-ritning-only-0123456789abcdef")

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import exempel_ritning, jobs  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.db import AnalysisJob, Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
app.include_router(exempel_ritning.router)
client = TestClient(app)


def _h():
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@ex.test", password_hash=hash_password("x" * 12), role="member")
        db.add(u); db.commit(); db.refresh(u)
        return {"Authorization": f"Bearer {create_token(u)}"}


def test_ritningen_ar_en_vektor_pdf_med_skala_och_ledningar():
    from vvs_engine.pdf.extract import extract_document
    from vvs_engine.pipeline import analyze_page
    pdf = exempel_ritning.bygg_pdf()
    assert pdf.startswith(b"%PDF") and pdf == exempel_ritning.bygg_pdf()
    path = os.path.join(_TMP, "ex.pdf")
    open(path, "wb").write(pdf)
    pa = analyze_page(extract_document(path).pages[0])
    rader = {q["designation"]: q["confirmed_total_m"] for q in pa.quantities}
    assert 14.0 <= rader["VS1-S13-22"] <= 16.0 and 14.0 <= rader["VS2-S13-22"] <= 16.0
    assert len(rader) >= 6


def test_exemplet_laggs_upp_en_gang_lases_och_far_ett_cad_blad(monkeypatch):
    korda = []
    monkeypatch.setattr(jobs, "submit", lambda jid: korda.append(jid))
    h = _h()
    r = client.post("/api/exempel/ritning", headers=h)
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["ny"] and j["drawing_id"] and j["job_id"] and j["cad_sheet_id"]
    assert korda == [j["job_id"]]
    with SessionLocal() as db:
        job = db.get(AnalysisJob, j["job_id"])
        assert job.summary.get("exempel") is True and job.summary.get("ai_model") == "none"
        from app.db import CadSheet
        blad = db.get(CadSheet, j["cad_sheet_id"])
        assert len(blad.content["entities"]) > 20
    # en gång till ger samma projekt och samma läsning, utan ny läsning
    r2 = client.post("/api/exempel/ritning", headers=h).json()
    assert (r2["project_id"], r2["job_id"], r2["ny"]) == (j["project_id"], j["job_id"], False)
    assert korda == [j["job_id"]]
    assert client.get("/api/exempel/ritning", headers=h).json()["finns"] is True
    # en annan användare får sitt eget exempel
    assert client.post("/api/exempel/ritning", headers=_h()).json()["project_id"] != j["project_id"]
    assert client.delete("/api/exempel/ritning", headers=h).status_code == 200
    assert client.get("/api/exempel/ritning", headers=h).json()["finns"] is False


def test_lasningen_av_exemplet_ger_mangder():
    from app.db import Drawing
    h = _h()
    import app.jobs as J
    orig = J.submit
    try:
        J.submit = lambda jid: None
        j = client.post("/api/exempel/ritning", headers=h).json()
    finally:
        J.submit = orig
    J.run_job(j["job_id"])
    with SessionLocal() as db:
        job = db.get(AnalysisJob, j["job_id"])
        assert job.status == "COMPLETED", (job.status, job.error)
        assert db.get(Drawing, j["drawing_id"]).n_pages == 1
        import json
        from app.storage import storage
        q = json.load(open(os.path.join(storage.path(job.result_key), "quantities.json")))
        rader = {r["designation"]: r["confirmed_total_m"] for r in q["rows"]}
    # samma väg som en uppladdad ritning: alla sex ledningar får sina meter
    assert 14.0 <= rader["VS1-S13-22"] <= 16.0 and 14.0 <= rader["VS2-S13-22"] <= 16.0, rader
    assert all(v > 0 for v in rader.values()) and len(rader) == 6, rader
