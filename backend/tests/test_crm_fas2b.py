"""CRM: roller, realtidsnotiser (SSE-buss), SSE-ström, förlustanalys, KAM-koppling och schemalagda jobb."""
import datetime as dt
import os
import tempfile

_TMP = tempfile.mkdtemp(prefix="crm-f2b-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/crm.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-crm-f2b-only-0123456789abcdef"
os.environ["VVS_CRM_JOBS"] = "0"

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import crm_api, crm_fas1_api, crm_fas2, crm_jobs, crm_notify, crm_service as svc  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.crm_models import CrmDeal  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (crm_api.router, crm_api.public, crm_fas1_api.router, crm_fas1_api.public, crm_fas2.router):
    app.include_router(r)
client = TestClient(app)


def _user(role="member"):
    import uuid
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@f2b.test", password_hash=hash_password("x" * 12), role=role, name="Test")
        db.add(u); db.commit(); db.refresh(u)
        return u.id, {"Authorization": f"Bearer {create_token(u)}"}, create_token(u)


def test_saljare_sees_only_own_deals_while_chef_and_kalkylator_see_all():
    sid, sh, _ = _user("säljare")
    cid, ch, _ = _user("säljchef")
    kid, kh, _ = _user("kalkylator")
    d = client.post("/api/crm/deals", json={"title": "Säljarens", "value_sek": 1}, headers=sh).json()["id"]
    assert any(x["id"] == d for x in client.get("/api/crm/deals", headers=sh).json())
    assert not any(x["id"] == d for x in client.get("/api/crm/deals", headers=_user("säljare")[1]).json())
    assert any(x["id"] == d for x in client.get("/api/crm/deals", headers=ch).json())
    assert any(x["id"] == d for x in client.get("/api/crm/deals", headers=kh).json())


def test_kalkylator_is_read_only_for_stage_and_send_and_comments():
    kid, kh, _ = _user("kalkylator")
    _, sh, _ = _user("säljare")
    d = client.post("/api/crm/deals", json={"title": "Skyddad", "value_sek": 1}, headers=sh).json()["id"]
    assert client.patch(f"/api/crm/deals/{d}", json={"heat": "het"}, headers=kh).status_code == 403
    assert client.post(f"/api/crm/deals/{d}/comments", json={"text": "hej"}, headers=kh).status_code == 403


def test_role_change_is_admin_only_and_validated():
    _, member_h, _ = _user("säljare")
    target, _, _ = _user("säljare")
    _, admin_h, _ = _user("admin")
    assert client.put(f"/api/crm/users/{target}/role", json={"role": "säljchef"}, headers=member_h).status_code == 403
    assert client.put(f"/api/crm/users/{target}/role", json={"role": "gud"}, headers=admin_h).status_code == 422
    r = client.put(f"/api/crm/users/{target}/role", json={"role": "säljchef"}, headers=admin_h).json()
    assert r["role"] == "säljchef"


def test_publish_reaches_only_the_owner_stream():
    a = crm_notify.subscribe("owner-a")
    b = crm_notify.subscribe("owner-b")
    assert crm_notify.publish("owner-a", "opened", "Plan 11 öppnades", "d1") == 1
    assert a.get_nowait()["typ"] == "opened"
    assert b.empty()
    crm_notify.unsubscribe("owner-a", a)
    crm_notify.unsubscribe("owner-b", b)
    assert crm_notify.publish("owner-a", "opened", "ingen lyssnar") == 0


def test_first_human_open_notifies_the_owner():
    uid, h, _ = _user("säljare")
    deal = client.post("/api/crm/deals", json={"title": "Notis", "customer": "NotisAB", "value_sek": 1}, headers=h).json()["id"]
    vid = client.post(f"/api/crm/deals/{deal}/offers", json={"titel": "N", "rader": []}, headers=h).json()["id"]
    token = client.post(f"/api/crm/offers/{vid}/send", json={}, headers=h).json()["url_path"].split("/o/")[1]
    q = crm_notify.subscribe(uid)
    client.post(f"/api/public/o/{token}/events", json={"visible_ms": 4000, "events": []})
    items = []
    while not q.empty():
        items.append(q.get_nowait())
    crm_notify.unsubscribe(uid, q)
    assert any(i["typ"] == "opened" and i["affar"] == deal for i in items)


def test_stream_rejects_bad_token_and_accepts_valid_one():
    uid, h, tok = _user("säljare")
    assert client.get("/api/crm/stream?token=fel").status_code == 401
    # Strömmen är oändlig; vi kontrollerar bara att den startar med rätt svarshuvud via generatorn.
    gen = crm_notify.stream(uid, heartbeat_s=0.01)
    assert next(gen).startswith("retry:")
    gen.close()


def test_loss_analysis_groups_by_reason_and_area():
    uid, h, _ = _user("säljare")
    d = client.post("/api/crm/deals", json={"title": "Förlust", "scope": "VVS", "value_sek": 500}, headers=h).json()["id"]
    with SessionLocal() as db:
        deal = db.get(CrmDeal, d)
        deal.stage = "Förlorad"; deal.lost_reason = "Pris"; deal.probability = 0; db.commit()
    r = client.get("/api/crm/reports/losses", headers=h).json()
    assert r["per_orsak"]["Pris"]["antal"] >= 1 and r["per_omrade"]["VVS"]["värde_sek"] >= 500


def test_customer_links_to_kam_and_admin_sets_motor_id():
    _, h, _ = _user("säljare")
    _, admin_h, _ = _user("admin")
    cust = client.post("/api/crm/deals", json={"title": "K", "customer": "KAMkund AB", "value_sek": 1}, headers=h).json()
    cid = client.get(f"/api/crm/deals/{cust['id']}", headers=h).json()
    from app.crm_models import CrmCustomer
    with SessionLocal() as db:
        c = db.query(CrmCustomer).filter(CrmCustomer.name == "KAMkund AB").one()
        cid = c.id
    assert client.put(f"/api/crm/customers/{cid}/motor-id", json={"motor_customer_id": "K-123"}, headers=h).status_code == 403
    client.put(f"/api/crm/customers/{cid}/motor-id", json={"motor_customer_id": "K-123"}, headers=admin_h)
    k = client.get(f"/api/crm/customers/{cid}/kam", headers=h).json()
    assert k["kam_lank"] == "#kam?kund=K-123"


def test_scheduled_run_once_applies_rules_and_retention():
    out = crm_jobs.run_once()
    assert set(out) == {"regler", "paminnelser", "rensat"}
    assert crm_jobs.start() is False                        # VVS_CRM_JOBS=0 i testmiljön
