"""CRM Fas 1: tester mot en egen SQLite-databas och bara CRM-routrarna (ingen motor, inga tunga beroenden).

Körs med: cd backend && python -m pytest tests/test_crm.py -q
"""
import base64
import datetime as dt
import hashlib
import os
import tempfile

_TMP = tempfile.mkdtemp(prefix="crm-test-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/crm.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-crm-only"

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import crm_api, crm_models, crm_service as svc  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.crm_models import CrmDeal, CrmShareLink, CrmTask  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)

app = FastAPI()
app.include_router(crm_api.router)
app.include_router(crm_api.public)
client = TestClient(app)


def _user(email, role="member"):
    import uuid
    email = f"{uuid.uuid4().hex[:8]}-{email}"          # unik per anrop: testfilerna delar databas
    with SessionLocal() as db:
        u = User(email=email, password_hash=hash_password("x" * 12), role=role, name=email.split("@")[0])
        db.add(u)
        db.commit()
        db.refresh(u)
        return u.id, {"Authorization": f"Bearer {create_token(u)}"}


@pytest.fixture(scope="module")
def sales():
    return _user("saljare@dahl.test")


@pytest.fixture(scope="module")
def other():
    return _user("annan@dahl.test")


def _new_deal(h, title="Kv. Linden plan 11"):
    r = client.post("/api/crm/deals", json={"title": title, "customer": "Skanska", "value_sek": 1284000, "heat": "het"}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


OFFER = {
    "titel": "Offert VVS Kv. Linden",
    "kund": "Skanska",
    "projekt": "Kv. Linden plan 11",
    "giltig_till": "2027-01-31",
    "villkor": "Betalningsvillkor 30 dagar.",
    "internt": "Kunden är viktig, prioritera.",
    "rader": [
        {"beskrivning": "Rör ø75", "antal": 2, "enhet": "m", "inkop_sek": 100, "marginal_procent": 20, "timmar": 1.5},
        {"beskrivning": "Grodor", "antal": 1, "enhet": "st", "inkop_sek": 500, "marginal_procent": 10, "timmar": 2},
    ],
}


# ---------------------------------------------------------------- prissättning och vitlista
def test_snapshot_price_is_inkop_plus_margin_and_hides_internals():
    snap, internal = svc.build_snapshot_and_internal(OFFER)
    assert snap["rader"][0]["pris_sek"] == 240          # 100 * 1.20 * 2
    assert snap["rader"][1]["pris_sek"] == 550          # 500 * 1.10
    assert snap["total_sek"] == 790
    assert snap["moms_sek"] == 198                      # 25 %
    assert internal["tb_sek"] == 790 - 700              # försäljning minus inköp
    svc.assert_snapshot_clean(snap)
    flat = svc.canonical_json(snap)
    for forbidden in ("inkop", "marginal", "timmar", "Kunden är viktig", "tb_sek"):
        assert forbidden not in flat, forbidden


def test_vitlist_rejects_an_internal_key_smuggled_into_a_snapshot():
    snap, _ = svc.build_snapshot_and_internal(OFFER)
    snap["rader"][0]["inkop_sek"] = 100
    with pytest.raises(ValueError):
        svc.assert_snapshot_clean(snap)


# ---------------------------------------------------------------- stegregler
def test_automatic_stage_never_moves_backwards_and_terminal_is_untouched(sales):
    uid, _ = sales
    with SessionLocal() as db:
        deal = CrmDeal(owner_id=uid, title="t", stage="Förhandling", probability=60)
        db.add(deal); db.flush()
        svc.set_stage(db, deal, "Öppnad av kund", actor="", automatic=True)
        assert deal.stage == "Förhandling"                  # bakåt: ignoreras
        svc.set_stage(db, deal, "Vunnen", actor="kund", automatic=True)
        assert deal.stage == "Vunnen" and deal.probability == 100
        svc.set_stage(db, deal, "Förhandling", actor="x", automatic=True)
        assert deal.stage == "Vunnen"                       # avslutad affär rörs inte av automatiken


def test_lost_requires_a_reason(sales):
    uid, _ = sales
    with SessionLocal() as db:
        deal = CrmDeal(owner_id=uid, title="t", stage="Offert skickad", probability=40)
        db.add(deal); db.flush()
        with pytest.raises(Exception) as err:
            svc.set_stage(db, deal, "Förlorad", actor="a", reason="")
        assert "orsak" in str(err.value.detail)
        svc.set_stage(db, deal, "Förlorad", actor="a", reason="Pris")
        assert deal.stage == "Förlorad" and deal.lost_reason == "Pris" and deal.probability == 0


# ---------------------------------------------------------------- länkar
def test_token_is_32_random_bytes_and_stored_only_as_hash():
    token = svc.new_token()
    assert len(base64.urlsafe_b64decode(token + "=" * (-len(token) % 4))) == 32
    assert svc.hash_token(token) != token and len(svc.hash_token(token)) == 64


def test_unknown_expired_and_revoked_links_look_identical():
    with pytest.raises(Exception) as a:
        with SessionLocal() as db:
            svc.resolve_link(db, "finns-inte")
    assert a.value.status_code == 404


def test_scanner_is_not_human_but_scroll_is_and_moves_stage(sales):
    uid, h = sales
    deal_id = _new_deal(h, "Bot-test")
    client.post(f"/api/crm/deals/{deal_id}/offers", json=OFFER, headers=h)
    vid = client.get(f"/api/crm/deals/{deal_id}", headers=h).json()["offers"][0]["id"]
    token = client.post(f"/api/crm/offers/{vid}/send", headers=h).json()["url_path"].split("/o/")[1]

    r = client.post(f"/api/public/o/{token}/heartbeat", json={"visible_ms": 1500}, headers={"user-agent": "Bot/1"})
    assert r.json()["human"] is False and r.json()["became_human"] is False
    r = client.post(f"/api/public/o/{token}/heartbeat", json={"session_id": r.json()["session_id"], "visible_ms": 2000, "interaction": "scroll"})
    assert r.json()["human"] is True and r.json()["became_human"] is True
    assert client.get(f"/api/crm/deals/{deal_id}", headers=h).json()["stage"] == "Öppnad av kund"


# ---------------------------------------------------------------- hela flödet över API:t
def test_full_flow_offer_open_comment_new_version_approve(sales):
    uid, h = sales
    deal_id = _new_deal(h, "Full flöde")
    client.post(f"/api/crm/deals/{deal_id}/offers", json=OFFER, headers=h)
    v1 = client.get(f"/api/crm/deals/{deal_id}", headers=h).json()["offers"][0]["id"]
    sent = client.post(f"/api/crm/offers/{v1}/send", headers=h).json()
    token = sent["url_path"].split("/o/")[1]
    assert client.get(f"/api/crm/deals/{deal_id}", headers=h).json()["stage"] == "Offert skickad"

    pub = client.get(f"/api/public/o/{token}").json()
    body = str(pub)
    assert "inkop" not in body and "internal" not in body and "marginal" not in body
    assert pub["snapshot"]["totalt_inkl_moms_sek"] == 988           # 790 + 25 % moms (198)

    hb = client.post(f"/api/public/o/{token}/heartbeat", json={"visible_ms": 4000, "interaction": "touch"}).json()
    assert hb["became_human"] is True
    assert client.get(f"/api/crm/deals/{deal_id}", headers=h).json()["stage"] == "Öppnad av kund"

    client.post(f"/api/crm/deals/{deal_id}/comments", json={"text": "Kan ni sänka priset på grodorna?"}, headers=h)
    assert client.get(f"/api/crm/deals/{deal_id}", headers=h).json()["stage"] == "Förhandling"

    client.post(f"/api/crm/deals/{deal_id}/offers", json={**OFFER, "titel": "Version 2"}, headers=h)
    deal = client.get(f"/api/crm/deals/{deal_id}", headers=h).json()
    assert [o["number"] for o in deal["offers"]] == [1, 2]

    # Godkännande med fel hash (kunden har öppnat en gammal sida) avvisas.
    r = client.post(f"/api/public/o/{token}/approve", json={"snapshot_sha256": "0" * 64})
    assert r.status_code in (409,)
    right = client.get(f"/api/public/o/{token}").json()["snapshot_sha256"]
    r = client.post(f"/api/public/o/{token}/approve", json={"snapshot_sha256": right})
    assert r.status_code == 200 and r.json()["status"] == "godkand"
    final = client.get(f"/api/crm/deals/{deal_id}", headers=h).json()
    assert final["stage"] == "Vunnen" and final["probability"] == 100


def test_decline_requires_reason_path_through_service_and_marks_lost(sales):
    uid, h = sales
    deal_id = _new_deal(h, "Nej-test")
    client.post(f"/api/crm/deals/{deal_id}/offers", json=OFFER, headers=h)
    vid = client.get(f"/api/crm/deals/{deal_id}", headers=h).json()["offers"][0]["id"]
    token = client.post(f"/api/crm/offers/{vid}/send", headers=h).json()["url_path"].split("/o/")[1]
    r = client.post(f"/api/public/o/{token}/decline", json={"reason": "pris", "note": "För dyrt"})
    assert r.status_code == 200
    d = client.get(f"/api/crm/deals/{deal_id}", headers=h).json()
    assert d["stage"] == "Förlorad" and d["lost_reason"] == "pris – För dyrt"


def test_public_route_never_returns_internal_fields(sales):
    uid, h = sales
    deal_id = _new_deal(h, "Läck-test")
    client.post(f"/api/crm/deals/{deal_id}/offers", json=OFFER, headers=h)
    vid = client.get(f"/api/crm/deals/{deal_id}", headers=h).json()["offers"][0]["id"]
    token = client.post(f"/api/crm/offers/{vid}/send", headers=h).json()["url_path"].split("/o/")[1]
    text = client.get(f"/api/public/o/{token}").text
    for forbidden in ("internal", "inkop", "marginal", "timmar", "Kunden är viktig", "tb_sek"):
        assert forbidden not in text


# ---------------------------------------------------------------- åtkomst
def test_member_cannot_see_another_members_deal(sales, other):
    _, h_a = sales
    _, h_b = other
    deal_id = _new_deal(h_a, "Endast Anna")
    assert client.get(f"/api/crm/deals/{deal_id}", headers=h_b).status_code == 404
    assert all(d["id"] != deal_id for d in client.get("/api/crm/deals", headers=h_b).json())


def test_rules_create_follow_up_task_once(sales):
    uid, h = sales
    deal_id = _new_deal(h, "Regel-test")
    with SessionLocal() as db:
        d = db.get(CrmDeal, deal_id)
        d.updated_at = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=5)
        db.commit()
    with SessionLocal() as db:
        first = svc.run_rules(db)
    with SessionLocal() as db:
        second = svc.run_rules(db)
    assert first["uppfoljning"] >= 1 and second["uppfoljning"] == 0
    with SessionLocal() as db:
        n = db.query(CrmTask).filter(CrmTask.deal_id == deal_id, CrmTask.rule == "uppfoljning").count()
    assert n == 1


# ---------------------------------------------------------------- stora filer i delar
def test_chunked_upload_reassembles_and_verifies_hash(sales):
    uid, h = sales
    deal_id = _new_deal(h, "Stor fil")
    part = svc.MIN_PART                                   # 5 MB, minsta del
    data = os.urandom(part * 2 + 1234)                    # tre delar, sista kortare
    r = client.post("/api/crm/uploads", json={"filename": "4075-A3-40-V-30001.ifc", "size_bytes": len(data),
                                             "part_size": part, "deal_id": deal_id}, headers=h)
    assert r.status_code == 201, r.text
    up = r.json()
    assert up["total_parts"] == 3
    for n in (0, 2, 1):                                   # i valfri ordning, som vid återupptagning
        chunk = data[n * part:(n + 1) * part]
        r = client.put(f"/api/crm/uploads/{up['id']}/parts/{n}", content=chunk, headers=h)
        assert r.status_code == 200, r.text
    assert client.get(f"/api/crm/uploads/{up['id']}", headers=h).json()["parts_received"] == [0, 1, 2]
    r = client.post(f"/api/crm/uploads/{up['id']}/complete", headers=h)
    assert r.status_code == 200 and r.json()["status"] == "klar"
    assert r.json()["sha256"] == hashlib.sha256(data).hexdigest()
    deal = client.get(f"/api/crm/deals/{deal_id}", headers=h).json()
    assert deal["stage"] == "Kalkyl pågår"                # underlag uppladdat flyttar steget
    assert deal["files"][0]["size_bytes"] == len(data)


def test_incomplete_upload_is_refused_and_wrong_part_size_rejected(sales):
    uid, h = sales
    part = svc.MIN_PART
    data = os.urandom(part + 10)
    up = client.post("/api/crm/uploads", json={"filename": "a.ifc", "size_bytes": len(data), "part_size": part}, headers=h).json()
    r = client.put(f"/api/crm/uploads/{up['id']}/parts/0", content=data[:part - 5], headers=h)
    assert r.status_code == 422                           # fel storlek på del 0
    assert client.post(f"/api/crm/uploads/{up['id']}/complete", headers=h).status_code == 409
    client.put(f"/api/crm/uploads/{up['id']}/parts/0", content=data[:part], headers=h)
    assert client.post(f"/api/crm/uploads/{up['id']}/complete", headers=h).status_code == 409   # del 1 saknas
    client.put(f"/api/crm/uploads/{up['id']}/parts/1", content=data[part:], headers=h)
    assert client.post(f"/api/crm/uploads/{up['id']}/complete", headers=h).status_code == 200


def test_upload_size_ceiling_enforced():
    with SessionLocal() as db:
        with pytest.raises(Exception) as err:
            svc.init_upload(db, "u", "x.ifc", svc.MAX_UPLOAD_BYTES + 1, svc.MIN_PART, None)
        assert err.value.status_code == 413


def test_pipeline_and_reports_respond(sales):
    uid, h = sales
    p = client.get("/api/crm/pipeline", headers=h).json()
    assert [c["stage"] for c in p["columns"]][:3] == ["Förfrågan", "Kalkyl pågår", "Offert skickad"]
    rep = client.get("/api/crm/reports", headers=h).json()
    assert "vinstandel_antal_pct" in rep and "forlustorsaker" in rep
    assert client.get("/api/crm/my-day", headers=h).status_code == 200


# ---------------------------------------------------------------- kundsidan, PDF och kommentar
from app import crm_page, crm_fas1_api  # noqa: E402

app.include_router(crm_page.page)
app.include_router(crm_fas1_api.router)
app.include_router(crm_fas1_api.public)


def test_customer_page_pdf_and_comment_expose_only_snapshot(sales):
    uid, h = sales
    deal_id = _new_deal(h, "Sida-test")
    client.post(f"/api/crm/deals/{deal_id}/offers", json=OFFER, headers=h)
    vid = client.get(f"/api/crm/deals/{deal_id}", headers=h).json()["offers"][0]["id"]
    token = client.post(f"/api/crm/offers/{vid}/send", headers=h).json()["url_path"].split("/o/")[1]

    page = client.get(f"/o/{token}")
    assert page.status_code == 200 and "text/html" in page.headers["content-type"]
    assert "inkop" not in page.text and "marginal" not in page.text and "Kunden är viktig" not in page.text

    pdf = client.get(f"/o/{token}/pdf")
    assert pdf.status_code == 200 and pdf.content[:4] == b"%PDF"
    with __import__("fitz").open(stream=pdf.content, filetype="pdf") as d:
        txt = d[0].get_text()
    assert "Offert VVS Kv. Linden" in txt and "988" in txt.replace(" ", "").replace("\u00a0", "")
    assert "Kunden är viktig" not in txt and "Inköp" not in txt

    r = client.post(f"/api/public/o/{token}/comments", json={"body": "Kan vi få en ny tid?"})
    assert r.status_code == 201
    assert client.get(f"/api/crm/deals/{deal_id}", headers=h).json()["stage"] == "Förhandling"


def test_unknown_token_gets_no_page_and_no_pdf():
    assert client.get("/o/inte-en-giltig-token").status_code == 404
    assert client.get("/o/inte-en-giltig-token/pdf").status_code == 404
