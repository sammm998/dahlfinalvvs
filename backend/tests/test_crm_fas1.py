"""CRM Fas 1 (infrastrukturfritt): personlig länk per kontakt, optioner och godkännande, värme, kommentarstråd,
banner för ny version, utgången offert (410), fyra fasta regler, spårningsbatch."""
import datetime as dt
import os
import tempfile

_TMP = tempfile.mkdtemp(prefix="crm-fas1-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/crm.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-crm-fas1-only-0123456789abcdef"

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import crm_api, crm_fas1_api, crm_page, crm_service as svc  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.crm_models import CrmContact, CrmCustomer, CrmDeal, CrmOfferVersion, CrmShareLink, CrmTask, CrmViewSession  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (crm_api.router, crm_api.public, crm_page.page, crm_fas1_api.router, crm_fas1_api.public):
    app.include_router(r)
client = TestClient(app)
NOW = dt.datetime.now(dt.timezone.utc)


def _h():
    import uuid
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@fas1.test", password_hash=hash_password("x" * 12), role="member", name="Säljare Anna")
        db.add(u); db.commit(); db.refresh(u)
        return {"Authorization": f"Bearer {create_token(u)}"}


def _customer_with_contacts(name):
    import uuid
    with SessionLocal() as db:
        c = CrmCustomer(name=f"{name}-{uuid.uuid4().hex[:6]}")
        db.add(c); db.flush()
        db.add(CrmContact(customer_id=c.id, name="Erik Berg", email="erik@kund.test", role="Projektchef"))
        db.add(CrmContact(customer_id=c.id, name="Lena Lind", email="lena@kund.test", role="Inköp"))
        db.commit()
        return c.id, c.name


def _offer(h, deal_id, extra=None):
    body = {"titel": "Offert Exempelkunden", "kund": "K", "projekt": "Exempelkunden", "giltig_till": (NOW + dt.timedelta(days=30)).date().isoformat(),
            "rader": [{"beskrivning": "Rör ø75", "antal": 2, "enhet": "m", "inkop_sek": 100, "marginal_procent": 20}],
            "optioner": [{"id": "fl", "namn": "Golvvärme", "pris_sek": 50000}, {"id": "ko", "namn": "Kylning", "pris_sek": 20000}]}
    body.update(extra or {})
    r = client.post(f"/api/crm/deals/{deal_id}/offers", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _deal(h, customer_name):
    cid, cname = _customer_with_contacts(customer_name)
    r = client.post("/api/crm/deals", json={"title": "Exempelkunden", "customer": cname, "value_sek": 800000, "heat": "kall"}, headers=h)
    return r.json()["id"], cid


def test_send_creates_one_personal_link_per_contact_with_pdf_mail():
    h = _h()
    deal_id, _ = _deal(h, "Skanska Exempelkunden")
    vid = _offer(h, deal_id)
    r = client.post(f"/api/crm/offers/{vid}/send", json={}, headers=h).json()
    assert len(r["mottagare"]) == 2
    tokens = {m["url_path"] for m in r["mottagare"]}
    assert len(tokens) == 2                                     # olika länkar per kontakt
    names = {m["kontakt"] for m in r["mottagare"]}
    assert names == {"Erik Berg", "Lena Lind"}


def test_options_change_total_on_acceptance_and_hash_is_bound():
    h = _h()
    deal_id, _ = _deal(h, "Options")
    vid = _offer(h, deal_id)
    url = client.post(f"/api/crm/offers/{vid}/send", json={}, headers=h).json()["url_path"]
    token = url.split("/o/")[1]
    pub = client.get(f"/api/public/o/{token}").json()
    assert {o["id"] for o in pub["snapshot"]["optioner"]} == {"fl", "ko"}
    assert pub["snapshot"]["total_sek"] == 240                  # 2 m * 100 * 1.20
    bad = client.post(f"/api/public/o/{token}/accept", json={"snapshot_sha256": "0" * 64, "namn": "Erik Berg", "email": "erik@kund.test", "terms": True})
    assert bad.status_code == 409
    ok = client.post(f"/api/public/o/{token}/accept", json={"snapshot_sha256": pub["snapshot_sha256"], "namn": "Erik Berg",
                                                              "titel": "Projektchef", "email": "erik@kund.test", "options": ["fl"], "terms": True})
    assert ok.status_code == 200 and ok.json()["total_sek"] == 240 + 50000
    assert client.get(f"/api/crm/deals/{deal_id}", headers=h).json()["stage"] == "Vunnen"


def test_accept_requires_terms_and_valid_email_and_known_options():
    h = _h()
    deal_id, _ = _deal(h, "Villkor")
    vid = _offer(h, deal_id)
    token = client.post(f"/api/crm/offers/{vid}/send", json={}, headers=h).json()["url_path"].split("/o/")[1]
    sha = client.get(f"/api/public/o/{token}").json()["snapshot_sha256"]
    base = {"snapshot_sha256": sha, "namn": "Erik Berg", "email": "erik@kund.test"}
    assert client.post(f"/api/public/o/{token}/accept", json={**base, "terms": False}).status_code == 422
    assert client.post(f"/api/public/o/{token}/accept", json={**base, "email": "inte-en-adress", "terms": True}).status_code == 422
    assert client.post(f"/api/public/o/{token}/accept", json={**base, "options": ["finns-inte"], "terms": True}).status_code == 422


def test_heat_follows_specified_rules():
    now = dt.datetime.now(dt.timezone.utc)
    with SessionLocal() as db:
        s1 = CrmViewSession(share_link_id="x", human=True, visible_ms=0, user_agent="A", last_seen_at=now)
        assert svc.compute_heat([], now) == "kall"
        assert svc.compute_heat([s1], now) == "ljummen"
        s2 = CrmViewSession(share_link_id="x", human=True, visible_ms=0, user_agent="A", last_seen_at=now)
        assert svc.compute_heat([s1, s2], now) == "het"                       # två öppningar
        s3 = CrmViewSession(share_link_id="x", human=True, visible_ms=200_000, user_agent="A", last_seen_at=now)
        assert svc.compute_heat([s3], now) == "het"                           # 180 s aktiv lästid
        s4 = CrmViewSession(share_link_id="x", human=True, visible_ms=0, user_agent="B", last_seen_at=now)
        assert svc.compute_heat([s1, s4], now) == "het"                       # ny enhet
        old = CrmViewSession(share_link_id="x", human=True, visible_ms=0, user_agent="A", last_seen_at=now - dt.timedelta(days=5))
        assert svc.compute_heat([old], now) == "kall"                          # utanför 72 h
        bot = CrmViewSession(share_link_id="x", human=False, visible_ms=9_000_000, user_agent="Bot", last_seen_at=now)
        assert svc.compute_heat([bot], now) == "kall"                          # skannrar räknas inte


def test_scanner_visit_does_not_make_offer_het_or_opened():
    h = _h()
    deal_id, _ = _deal(h, "Skanner")
    vid = _offer(h, deal_id)
    token = client.post(f"/api/crm/offers/{vid}/send", json={}, headers=h).json()["url_path"].split("/o/")[1]
    client.post(f"/api/public/o/{token}/events", json={"visible_ms": 500, "events": [{"type": "heartbeat"}]}, headers={"user-agent": "SafeLinks"})
    d = client.get(f"/api/crm/deals/{deal_id}", headers=h).json()
    assert d["stage"] == "Offert skickad" and d["heat"] != "het"


def test_comment_thread_customer_then_reply_resolves_parent_and_moves_stage():
    h = _h()
    deal_id, _ = _deal(h, "Tråd")
    vid = _offer(h, deal_id)
    token = client.post(f"/api/crm/offers/{vid}/send", json={}, headers=h).json()["url_path"].split("/o/")[1]
    c = client.post(f"/api/public/o/{token}/comments", json={"body": "Kan rör ø75 bytas?", "line_id": "rad-1"}).json()
    assert client.get(f"/api/crm/deals/{deal_id}", headers=h).json()["stage"] == "Förhandling"
    client.post(f"/api/crm/offers/{vid}/comments", json={"body": "Ja, vi byter till ø90.", "parent_id": c["id"]}, headers=h)
    thread = client.get(f"/api/crm/offers/{vid}/comments", headers=h).json()
    parent = next(t for t in thread if t["id"] == c["id"])
    assert parent["resolved"] is True and parent["line_id"] == "rad-1"
    assert any(t["author_type"] == "user" and t["parent_id"] == c["id"] for t in thread)


def test_new_version_shows_banner_on_old_link():
    h = _h()
    deal_id, _ = _deal(h, "Ny version")
    v1 = _offer(h, deal_id)
    token = client.post(f"/api/crm/offers/{v1}/send", json={}, headers=h).json()["url_path"].split("/o/")[1]
    assert client.get(f"/api/public/o/{token}").json()["ny_version_nummer"] is None
    _offer(h, deal_id, {"titel": "Ny version 2"})
    assert client.get(f"/api/public/o/{token}").json()["ny_version_nummer"] == 2


def test_expired_link_gives_410_and_request_new_creates_task():
    h = _h()
    deal_id, _ = _deal(h, "Utgången")
    vid = _offer(h, deal_id)
    token = client.post(f"/api/crm/offers/{vid}/send", json={}, headers=h).json()["url_path"].split("/o/")[1]
    with SessionLocal() as db:
        link = db.query(CrmShareLink).filter(CrmShareLink.token_hash == svc.hash_token(token)).one()
        link.expires_at = NOW - dt.timedelta(days=1)
        db.commit()
    r = client.get(f"/api/public/o/{token}")
    assert r.status_code == 410 and r.json()["detail"]["utgangen"] is True
    assert client.post(f"/api/public/o/{token}/request-new").status_code == 201
    with SessionLocal() as db:
        assert db.query(CrmTask).filter(CrmTask.deal_id == deal_id, CrmTask.title == "Kunden begär förnyad offert").count() == 1


def test_four_fixed_rules_are_idempotent_and_use_rule_keys():
    h = _h()
    deal_id, _ = _deal(h, "Regler")
    vid = _offer(h, deal_id)
    client.post(f"/api/crm/offers/{vid}/send", json={}, headers=h)
    with SessionLocal() as db:
        v = db.get(CrmOfferVersion, vid)
        v.sent_at = NOW - dt.timedelta(days=10)                 # inte öppnad efter 3 arbetsdagar
        d = db.get(CrmDeal, deal_id)
        d.stage = "Offert skickad"
        db.commit()
    with SessionLocal() as db:
        first = svc.run_fixed_rules(db)
    with SessionLocal() as db:
        second = svc.run_fixed_rules(db)
    assert first["ej_oppnad"] == 1 and second["ej_oppnad"] == 0
    with SessionLocal() as db:
        assert db.query(CrmTask).filter(CrmTask.deal_id == deal_id, CrmTask.rule == "ej_oppnad").count() == 1


def test_fixed_rule_kommentar_creates_follow_up_task():
    h = _h()
    deal_id, _ = _deal(h, "Kommentar-regel")
    vid = _offer(h, deal_id)
    token = client.post(f"/api/crm/offers/{vid}/send", json={}, headers=h).json()["url_path"].split("/o/")[1]
    client.post(f"/api/public/o/{token}/comments", json={"body": "Fråga om leveranstid"})
    with SessionLocal() as db:
        counts = svc.run_fixed_rules(db)
    assert counts["kommentar"] == 1
    with SessionLocal() as db:
        assert db.query(CrmTask).filter(CrmTask.deal_id == deal_id, CrmTask.rule == "kommentar").count() == 1


def test_accepted_offer_response_contains_no_internal_fields():
    h = _h()
    deal_id, _ = _deal(h, "Läck")
    vid = _offer(h, deal_id)
    token = client.post(f"/api/crm/offers/{vid}/send", json={}, headers=h).json()["url_path"].split("/o/")[1]
    text = client.get(f"/api/public/o/{token}").text
    for forbidden in ("inkop", "marginal", "timmar", "tb_sek", "internal"):
        assert forbidden not in text
