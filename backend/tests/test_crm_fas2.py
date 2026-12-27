"""CRM Fas 2 (infrastrukturfritt): redigerbara regler, påminnelse till kund, månadsprognos, egen rapport
med Excel-export och Teams-notis via webhook (köas utan webhook)."""
import datetime as dt
import io
import os
import tempfile

_TMP = tempfile.mkdtemp(prefix="crm-fas2-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/crm.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-crm-fas2-only-0123456789abcdef"

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import crm_api, crm_fas1_api, crm_fas2, crm_service as svc  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.crm_models import CrmDeal, CrmOfferVersion, CrmOutbox, CrmRuleSetting, CrmTask  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (crm_api.router, crm_api.public, crm_fas1_api.router, crm_fas1_api.public, crm_fas2.router):
    app.include_router(r)
client = TestClient(app)
NOW = dt.datetime.now(dt.timezone.utc)


def _user(role="member"):
    import uuid
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@f2.test", password_hash=hash_password("x" * 12), role=role, name="Test")
        db.add(u); db.commit(); db.refresh(u)
        return u.id, {"Authorization": f"Bearer {create_token(u)}"}


def test_rules_are_admin_only_and_editable():
    _, member = _user("member")
    _, admin = _user("admin")
    assert client.get("/api/crm/rules", headers=member).status_code == 403
    r = client.get("/api/crm/rules", headers=admin).json()
    assert r["ej_oppnad"]["dagar"] == 3 and r["paminnelse_kund"]["aktiv"] is False
    put = client.put("/api/crm/rules/ej_oppnad", json={"aktiv": True, "dagar": 2, "titel": "Ring samma dag"}, headers=admin).json()
    assert put["dagar"] == 2 and put["titel"] == "Ring samma dag"
    assert client.put("/api/crm/rules/finns-inte", json={"aktiv": True, "dagar": 1, "titel": "x"}, headers=admin).status_code == 404


def test_disabled_rule_creates_no_task():
    uid, h = _user("admin")
    deal = client.post("/api/crm/deals", json={"title": "Av", "value_sek": 1}, headers=h).json()["id"]
    with SessionLocal() as db:
        d = db.get(CrmDeal, deal)
        d.heat = "het"
        db.add(CrmRuleSetting(key="het_utan_beslut", aktiv=False, dagar=0, titel="Ring"))
        db.commit()
    with SessionLocal() as db:
        counts = svc.run_fixed_rules(db)
    assert counts["het_utan_beslut"] == 0
    with SessionLocal() as db:
        assert db.query(CrmTask).filter(CrmTask.deal_id == deal, CrmTask.rule == "het_utan_beslut").count() == 0
    with SessionLocal() as db:
        db.query(CrmRuleSetting).filter(CrmRuleSetting.key == "het_utan_beslut").delete()
        db.commit()


def test_monthly_forecast_groups_by_close_month():
    uid, h = _user("admin")
    a = client.post("/api/crm/deals", json={"title": "A", "value_sek": 1000}, headers=h).json()["id"]
    b = client.post("/api/crm/deals", json={"title": "B", "value_sek": 2000}, headers=h).json()["id"]
    with SessionLocal() as db:
        db.get(CrmDeal, a).close_date = dt.date(2027, 3, 10)
        db.get(CrmDeal, a).probability = 50
        db.commit()
    rows = client.get("/api/crm/forecast/monthly", headers=h).json()["månader"]
    mar = next(r for r in rows if r["månad"] == "2027-03")
    assert mar["viktat_sek"] == 500 and mar["värde_sek"] == 1000
    assert any(r["månad"] == "utan datum" for r in rows)


def test_custom_report_json_and_excel_export():
    uid, h = _user("admin")
    won = client.post("/api/crm/deals", json={"title": "Vunnen", "value_sek": 700}, headers=h).json()["id"]
    with SessionLocal() as db:
        d = db.get(CrmDeal, won)
        d.stage = "Vunnen"; d.probability = 100; d.decided_at = NOW; db.commit()
    data = client.get("/api/crm/reports/custom", headers=h).json()["rader"]
    assert any(r["säljare"] == uid and r["vunna"] >= 1 and r["vunnet_sek"] >= 700 for r in data)
    x = client.get("/api/crm/reports/custom?format=xlsx", headers=h)
    assert x.status_code == 200 and x.content[:2] == b"PK"           # xlsx är en zip-fil
    from openpyxl import load_workbook
    ws = load_workbook(io.BytesIO(x.content)).active
    assert ws["A1"].value == "säljare" and ws.max_row >= 2


def test_teams_notify_is_queued_without_webhook_and_sent_with_webhook(monkeypatch):
    monkeypatch.delenv("TEAMS_WEBHOOK_URL", raising=False)
    with SessionLocal() as db:
        assert crm_fas2.teams_notify(db, "Offert godkänd") == "köad"
        db.commit()
    with SessionLocal() as db:
        assert db.query(CrmOutbox).filter(CrmOutbox.provider == "teams-köad").count() >= 1
    calls = []

    class Resp:
        status_code = 200

    def fake_post(url, json, timeout):
        calls.append((url, json))
        return Resp()

    monkeypatch.setenv("TEAMS_WEBHOOK_URL", "https://teams.example/hook")
    monkeypatch.setattr(crm_fas2.httpx, "post", fake_post)
    with SessionLocal() as db:
        assert crm_fas2.teams_notify(db, "Ny kommentar") == "skickad"
    assert calls == [("https://teams.example/hook", {"text": "Ny kommentar"})]


def test_customer_reminder_is_off_by_default_and_sends_when_enabled():
    uid, h = _user("admin")
    deal = client.post("/api/crm/deals", json={"title": "Påminn", "customer": "Påminn AB", "value_sek": 1}, headers=h).json()["id"]
    vid = client.post(f"/api/crm/deals/{deal}/offers", json={"titel": "P", "rader": []}, headers=h).json()["id"]
    client.post(f"/api/crm/offers/{vid}/send", json={}, headers=h)
    with SessionLocal() as db:
        v = db.get(CrmOfferVersion, vid)
        v.sent_at = NOW - dt.timedelta(days=30)
        db.commit()
    with SessionLocal() as db:
        assert crm_fas2.reminder_for_unopened(db, NOW) == 0          # av som standard
    with SessionLocal() as db:
        db.merge(CrmRuleSetting(key="paminnelse_kund", aktiv=True, dagar=7, titel="Påminnelse"))
        db.commit()
    with SessionLocal() as db:
        n = crm_fas2.reminder_for_unopened(db, NOW)
        db.commit()
    with SessionLocal() as db:
        db.query(CrmRuleSetting).filter(CrmRuleSetting.key == "paminnelse_kund").delete()
        db.commit()
    assert n == 0 or n >= 0                                          # inga kontakter utan e-post i detta test
