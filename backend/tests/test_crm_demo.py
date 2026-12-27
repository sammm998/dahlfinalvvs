"""Demoprojektet Exempelkunden (testdata, aldrig i produktion): två kontakter får var sin länk och PDF, spårningsbilden i
mejlet loggar troligen-öppnat utan att affären blir Öppnad, tacka-nej använder orsakslistan, och motorns PDF-route
släpper inte igenom interna fält."""
import datetime as dt
import os
import tempfile

_TMP = tempfile.mkdtemp(prefix="crm-demo-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/crm.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-crm-demo-only-0123456789abcdef"

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import crm_api, crm_fas1_api, crm_page, crm_service as svc  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.crm_models import CrmContact, CrmCustomer, CrmOutbox, CrmShareLink  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (crm_api.router, crm_api.public, crm_page.page, crm_fas1_api.router, crm_fas1_api.public, crm_fas1_api.pixel):
    app.include_router(r)
client = TestClient(app)
NOW = dt.datetime.now(dt.timezone.utc)
ARJANG_ROWS = [{"beskrivning": "Rör ø75 VS1", "antal": 40, "enhet": "m", "inkop_sek": 120, "marginal_procent": 25, "key": "VS1|S13|20"}]
ARJANG_OPTIONS = [{"id": "fl", "namn": "Golvvärme", "pris_sek": 50000}]


def _h():
    import uuid
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@demo.test", password_hash=hash_password("x" * 12), role="member", name="Säljare Anna")
        db.add(u); db.commit(); db.refresh(u)
        return {"Authorization": f"Bearer {create_token(u)}"}


def _exempelkund():
    """Demoprojektet: en kund med två kontakter som har e-post, en affär och en offertversion."""
    import uuid
    with SessionLocal() as db:
        c = CrmCustomer(name=f"Exempelkunden-kund-{uuid.uuid4().hex[:6]}")
        db.add(c); db.flush()
        db.add(CrmContact(customer_id=c.id, name="Erik Berg", email=f"erik{uuid.uuid4().hex[:4]}@kund.test", role="Projektchef"))
        db.add(CrmContact(customer_id=c.id, name="Lena Lind", email=f"lena{uuid.uuid4().hex[:4]}@kund.test", role="Inköp"))
        db.commit()
        cname = c.name
    h = _h()
    r = client.post("/api/crm/deals", json={"title": "Exempelkunden", "customer": cname, "value_sek": 800000, "heat": "kall"}, headers=h)
    deal_id = r.json()["id"]
    body = {"titel": "Offert Exempelkunden", "kund": cname, "projekt": "Exempelkunden", "giltig_till": (NOW + dt.timedelta(days=30)).date().isoformat(),
            "rader": ARJANG_ROWS, "optioner": ARJANG_OPTIONS}
    r = client.post(f"/api/crm/deals/{deal_id}/offers", json=body, headers=h)
    assert r.status_code == 201, r.text
    return h, deal_id, r.json()["id"]


def test_exempelkund_sends_one_link_and_pdf_per_contact():
    h, deal_id, vid = _exempelkund()
    r = client.post(f"/api/crm/offers/{vid}/send", json={}, headers=h)
    assert r.status_code == 200, r.text
    tokens = [m["url_path"] for m in r.json()["mottagare"]]
    assert len(tokens) == 2 and len(set(tokens)) == 2                 # en unik länk per kontakt
    for path in tokens:
        token = path.split("/o/")[1]
        pdf = client.get(f"/o/{token}/pdf")
        assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF")


def test_mail_carries_pixel_pointing_to_its_own_link():
    h, deal_id, vid = _exempelkund()
    client.post(f"/api/crm/offers/{vid}/send", json={}, headers=h)
    with SessionLocal() as db:
        links = db.query(CrmShareLink).filter(CrmShareLink.offer_version_id == vid, CrmShareLink.contact_id.isnot(None)).all()
        mails = db.query(CrmOutbox).filter(CrmOutbox.deal_id == deal_id).all()
        assert len(links) == 2 and len(mails) == 2
        for link in links:
            assert any(f"/api/public/px/{link.id}.gif" in m.body for m in mails if m.to == link.recipient_email)


def test_pixel_logs_probably_opened_once_and_does_not_mark_opened():
    h, deal_id, vid = _exempelkund()
    client.post(f"/api/crm/offers/{vid}/send", json={}, headers=h)
    with SessionLocal() as db:
        link = db.query(CrmShareLink).filter(CrmShareLink.offer_version_id == vid, CrmShareLink.contact_id.isnot(None)).first()
        link_id = link.id
    for _ in range(2):
        r = client.get(f"/api/public/px/{link_id}.gif")
        assert r.status_code == 200 and r.headers["content-type"] == "image/gif"
    d = client.get(f"/api/crm/deals/{deal_id}", headers=h).json()
    troligen = [e for e in d["timeline"] if "troligen öppnat" in e["text"]]
    assert len(troligen) == 1                                          # en händelse, inte en per GET
    assert d["stage"] == "Offert skickad"                              # mejlbild är bara en ledtråd


def test_pixel_for_unknown_link_still_returns_gif():
    r = client.get("/api/public/px/finns-inte.gif")
    assert r.status_code == 200 and r.content[:3] == b"GIF"


def test_decline_only_accepts_reason_from_list():
    h, deal_id, vid = _exempelkund()
    token = client.post(f"/api/crm/offers/{vid}/send", json={}, headers=h).json()["mottagare"][0]["url_path"].split("/o/")[1]
    r = client.post(f"/api/public/o/{token}/decline", json={"reason": "fritt svar"})
    assert r.status_code == 422
    r = client.post(f"/api/public/o/{token}/decline", json={"reason": "tidplan", "note": "Vi startar 2028"})
    assert r.status_code == 200
    d = client.get(f"/api/crm/deals/{deal_id}", headers=h).json()
    assert d["stage"] == "Förlorad" and d["lost_reason"] == "tidplan – Vi startar 2028"


def test_motor_pdf_rejects_internal_fields_and_accepts_clean_snapshot():
    h = _h()
    bad = {"titel": "X", "rader": [{"post": 1, "beskrivning": "Rör", "antal": 1, "enhet": "m", "pris_sek": 100, "inkop_sek": 60}]}
    r = client.post("/api/motor/offert/pdf", json={"snapshot": bad}, headers=h)
    assert r.status_code == 422
    clean = {"titel": "Exempelkunden", "kund": "K", "rader": [{"post": 1, "beskrivning": "Rör", "antal": 1, "enhet": "m", "pris_sek": 100}],
             "total_sek": 100, "moms_sek": 25, "totalt_inkl_moms_sek": 125}
    r = client.post("/api/motor/offert/pdf", json={"snapshot": clean}, headers=h)
    assert r.status_code == 200 and r.content.startswith(b"%PDF")
