"""Säkerhet och GDPR för CRM: headers på publika vägar, hastighetsbegränsning, export/radering per kontakt, rensning."""
import datetime as dt
import os
import tempfile

_TMP = tempfile.mkdtemp(prefix="crm-sec-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/crm.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-crm-security-only-0123456789abcdef"

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import crm_api, crm_fas1_api, crm_gdpr, crm_page, crm_security  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.crm_models import CrmAcceptance, CrmContact, CrmCustomer, CrmDeal, CrmEngagementEvent, CrmOfferVersion, CrmShareLink, CrmViewSession  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (crm_api.router, crm_api.public, crm_page.page, crm_fas1_api.router, crm_fas1_api.public, crm_gdpr.router):
    app.include_router(r)
crm_security.install(app)
client = TestClient(app)

OFFER = {"titel": "Offert", "kund": "K", "rader": [{"beskrivning": "x", "antal": 1, "inkop_sek": 10, "marginal_procent": 5}]}


def _auth():
    import uuid
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@sec.test", password_hash=hash_password("x" * 12), role="member", name="Säljare")
        db.add(u); db.commit(); db.refresh(u)
        return u.id, {"Authorization": f"Bearer {create_token(u)}"}


def test_public_pages_are_noindex_and_have_csp_and_no_embed():
    crm_security.reset_for_tests()
    r = client.get("/o/inte-giltig")
    assert r.headers["x-robots-tag"].startswith("noindex")
    assert "frame-ancestors 'none'" in r.headers["content-security-policy"]
    assert r.headers["referrer-policy"] == "no-referrer"
    assert r.headers["x-content-type-options"] == "nosniff"


def test_offer_page_carries_the_customer_footer_line():
    crm_security.reset_for_tests()
    _, h = _auth()
    deal = client.post("/api/crm/deals", json={"title": "Fot", "customer": "Fotkund", "value_sek": 1}, headers=h).json()["id"]
    vid = client.post(f"/api/crm/deals/{deal}/offers", json=OFFER, headers=h).json()["id"]
    token = client.post(f"/api/crm/offers/{vid}/send", json={}, headers=h).json()["url_path"].split("/o/")[1]
    crm_security.reset_for_tests()
    assert "Dahl ser när offerten öppnas" in client.get(f"/o/{token}").text


def test_rate_limit_blocks_write_flood_on_public_paths():
    crm_security.reset_for_tests()
    codes = [client.post("/api/public/o/nope/accept", json={}).status_code for _ in range(25)]
    assert 429 in codes
    assert codes.index(429) == crm_security.LIMITS["write"]          # 21:a anropet blockeras
    crm_security.reset_for_tests()


def test_rate_limit_is_per_ip_and_window_resets():
    crm_security.reset_for_tests()
    for _ in range(crm_security.LIMITS["write"]):
        assert crm_security.allow("10.0.0.1", "write", now=0.0)
    assert not crm_security.allow("10.0.0.1", "write", now=1.0)
    assert crm_security.allow("10.0.0.2", "write", now=1.0)          # annan IP påverkas inte
    assert crm_security.allow("10.0.0.1", "write", now=61.0)         # fönstret har rullat
    crm_security.reset_for_tests()


def test_internal_routes_are_not_rate_limited_by_the_public_guard():
    crm_security.reset_for_tests()
    _, h = _auth()
    codes = [client.get("/api/crm/deals", headers=h).status_code for _ in range(30)]
    assert set(codes) == {200}


def _contact_setup(h, owner_id):
    import uuid
    with SessionLocal() as db:
        cust = CrmCustomer(name=f"GDPR-{uuid.uuid4().hex[:6]}")
        db.add(cust); db.flush()
        c = CrmContact(customer_id=cust.id, name="Erik Berg", email=f"erik{uuid.uuid4().hex[:4]}@kund.test", phone="0701", role="Chef")
        db.add(c); db.flush()
        deal = CrmDeal(owner_id=owner_id, customer_id=cust.id, title="GDPR-affär", stage="Förfrågan", probability=10)
        db.add(deal); db.flush()
        ver = CrmOfferVersion(deal_id=deal.id, number=1, status="skickad", snapshot_json={}, internal_json={}, snapshot_sha256="0" * 64)
        db.add(ver); db.flush()
        link = CrmShareLink(offer_version_id=ver.id, token_hash=uuid.uuid4().hex, contact_id=c.id, expires_at=dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=30))
        db.add(link); db.flush()
        db.commit()
        return c.id, c.email, ver.id, link.id


def test_export_returns_contact_data_for_owner_and_hides_it_from_others():
    crm_security.reset_for_tests()
    uid, h = _auth()
    cid, email, _, _ = _contact_setup(h, uid)
    ex = client.get(f"/api/crm/contacts/{cid}/export", headers=h)
    assert ex.status_code == 200 and ex.json()["kontakt"]["e_post"] == email
    _, other = _auth()
    assert client.get(f"/api/crm/contacts/{cid}/export", headers=other).status_code == 404


def test_delete_contact_anonymises_acceptance_and_removes_contact():
    crm_security.reset_for_tests()
    uid, h = _auth()
    cid, email, ver_id, link_id = _contact_setup(h, uid)
    with SessionLocal() as db:
        db.add(CrmAcceptance(offer_version_id=ver_id, snapshot_sha256="0" * 64, name="Erik Berg", title="Chef", email=email, total_sek=5))
        db.commit()
    assert client.delete(f"/api/crm/contacts/{cid}", headers=h).json()["raderad"] is True
    with SessionLocal() as db:
        assert db.get(CrmContact, cid) is None
        link = db.get(CrmShareLink, link_id)
        assert link.contact_id is None and link.recipient_name == "raderad"
        acc = db.query(CrmAcceptance).filter(CrmAcceptance.offer_version_id == ver_id).one()
        assert acc.name == "raderad" and acc.email == "raderad" and acc.total_sek == 5   # beloppet kvarstår


def test_retention_purges_events_older_than_24_months_and_keeps_recent():
    from app.crm_gdpr import purge_old_events
    now = dt.datetime.now(dt.timezone.utc)
    with SessionLocal() as db:
        old = now - dt.timedelta(days=800)
        uid, _ = _auth_ids()
        cid, _, ver_id, link_id = _contact_setup_db(uid)
        db.add(CrmEngagementEvent(share_link_id=link_id, type="heartbeat", payload={}, occurred_at=old))
        db.add(CrmEngagementEvent(share_link_id=link_id, type="heartbeat", payload={}, occurred_at=now))
        db.add(CrmViewSession(share_link_id=link_id, human=True, started_at=old, last_seen_at=old))
        db.commit()
        res = purge_old_events(db, now)
    assert res["handelser"] >= 1 and res["besok"] >= 1
    with SessionLocal() as db:
        assert db.query(CrmEngagementEvent).filter(CrmEngagementEvent.occurred_at < now - dt.timedelta(days=700)).count() == 0
        assert db.query(CrmEngagementEvent).filter(CrmEngagementEvent.occurred_at >= now - dt.timedelta(minutes=5)).count() >= 1


def _auth_ids():
    return _auth()


def _contact_setup_db(owner_id):
    import uuid
    with SessionLocal() as db:
        cust = CrmCustomer(name=f"RET-{uuid.uuid4().hex[:6]}")
        db.add(cust); db.flush()
        deal = CrmDeal(owner_id=owner_id, customer_id=cust.id, title="Ret", stage="Förfrågan", probability=10)
        db.add(deal); db.flush()
        ver = CrmOfferVersion(deal_id=deal.id, number=1, status="skickad", snapshot_json={}, internal_json={}, snapshot_sha256="0" * 64)
        db.add(ver); db.flush()
        link = CrmShareLink(offer_version_id=ver.id, token_hash=uuid.uuid4().hex, expires_at=dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=30))
        db.add(link); db.commit()
        return cust.id, deal.id, ver.id, link.id
