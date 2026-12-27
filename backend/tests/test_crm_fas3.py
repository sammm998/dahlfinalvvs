"""De delar som saknades helt: jämförelse rad för rad, återkallad länk, säljchefens sannolikhet per steg,
filer per affär, teamets uppgifter, förhandsgranskat offertmejl, rapport per säljare och Min dags tre nya delar."""
import datetime as dt
import os
import tempfile

_TMP = tempfile.mkdtemp(prefix="crm-fas3-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/crm.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-crm-fas3-only-0123456789abcdef"

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import crm_api, crm_fas1_api, crm_fas3, crm_page  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.crm_models import CrmContact, CrmCustomer, CrmOfferVersion, CrmShareLink  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (crm_api.router, crm_api.public, crm_page.page, crm_fas1_api.router, crm_fas1_api.public, crm_fas3.router):
    app.include_router(r)
client = TestClient(app)
NOW = dt.datetime.now(dt.timezone.utc)


def _user(role="member", name="Säljare Anna"):
    import uuid
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@f3.test", password_hash=hash_password("x" * 12), role=role, name=name)
        db.add(u); db.commit(); db.refresh(u)
        return u.id, {"Authorization": f"Bearer {create_token(u)}"}


def _deal(h, with_contacts=True):
    import uuid
    cname = f"Kund-{uuid.uuid4().hex[:6]}"
    with SessionLocal() as db:
        c = CrmCustomer(name=cname); db.add(c); db.flush()
        if with_contacts:
            db.add(CrmContact(customer_id=c.id, name="Erik Berg", email=f"e{uuid.uuid4().hex[:4]}@kund.test"))
        db.commit()
    r = client.post("/api/crm/deals", json={"title": "Exempelkunden", "customer": cname, "value_sek": 500000}, headers=h)
    return r.json()["id"]


def _offer(h, deal_id, rader, giltig_dagar=30):
    body = {"titel": "Offert", "kund": "K", "giltig_till": (NOW + dt.timedelta(days=giltig_dagar)).date().isoformat(),
            "rader": rader}
    r = client.post(f"/api/crm/deals/{deal_id}/offers", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


R1 = [{"beskrivning": "Rör ø75", "antal": 10, "enhet": "m", "inkop_sek": 100, "marginal_procent": 20},
      {"beskrivning": "Böj", "antal": 4, "enhet": "st", "inkop_sek": 50, "marginal_procent": 20}]
R2 = [{"beskrivning": "Rör ø75", "antal": 14, "enhet": "m", "inkop_sek": 100, "marginal_procent": 20},
      {"beskrivning": "Ventil", "antal": 2, "enhet": "st", "inkop_sek": 300, "marginal_procent": 20}]


def test_compare_shows_added_removed_and_changed_rows():
    _, h = _user()
    did = _deal(h)
    a, b = _offer(h, did, R1), _offer(h, did, R2)
    r = client.get(f"/api/crm/offers/{a}/compare/{b}", headers=h)
    assert r.status_code == 200, r.text
    j = r.json()
    status = {rad["post"]: rad["status"] for rad in j["rader"]}
    assert status["1"] == "ändrad"                      # antal 10 → 14
    assert status["2"] == "ändrad"                      # Böj → Ventil
    assert j["skillnad_sek"] == j["till"]["total_sek"] - j["fran"]["total_sek"]
    rad1 = next(x for x in j["rader"] if x["post"] == "1")
    assert rad1["andrat"]["antal"] == [10.0, 14.0]


def test_compare_refuses_versions_from_different_deals():
    _, h = _user()
    a = _offer(h, _deal(h), R1)
    b = _offer(h, _deal(h), R2)
    assert client.get(f"/api/crm/offers/{a}/compare/{b}", headers=h).status_code == 422


def test_revoked_link_stops_working_for_the_customer():
    _, h = _user()
    did = _deal(h)
    vid = _offer(h, did, R1)
    token = client.post(f"/api/crm/offers/{vid}/send", json={}, headers=h).json()["url_path"].split("/o/")[1]
    assert client.get(f"/api/public/o/{token}").status_code == 200
    links = client.get(f"/api/crm/offers/{vid}/links", headers=h).json()
    assert len(links) == 1 and links[0]["aterkallad"] is None
    r = client.post(f"/api/crm/links/{links[0]['id']}/revoke", headers=h)
    assert r.status_code == 200 and r.json()["status"] == "återkallad"
    assert client.get(f"/api/public/o/{token}").status_code == 404
    # andra gången säger den bara att den redan är återkallad
    assert client.post(f"/api/crm/links/{links[0]['id']}/revoke", headers=h).json()["status"] == "redan återkallad"


def test_only_sales_manager_sets_stage_probability_and_it_is_used():
    _, säljare = _user()
    _, chef = _user(role="säljchef", name="Chef")
    assert client.put("/api/crm/stages/Förhandling", json={"probability": 75}, headers=säljare).status_code == 403
    r = client.put("/api/crm/stages/Förhandling", json={"probability": 75}, headers=chef)
    assert r.status_code == 200
    tabell = {s["stage"]: s for s in client.get("/api/crm/stages", headers=chef).json()}
    assert tabell["Förhandling"]["probability"] == 75 and tabell["Förhandling"]["standard"] == 60
    did = _deal(chef)
    client.patch(f"/api/crm/deals/{did}", json={"stage": "Förhandling"}, headers=chef)
    assert client.get(f"/api/crm/deals/{did}", headers=chef).json()["probability"] == 75


def test_unknown_stage_is_refused():
    _, chef = _user(role="säljchef")
    assert client.put("/api/crm/stages/Semester", json={"probability": 50}, headers=chef).status_code == 422


def test_team_tasks_need_manager_role():
    _, säljare = _user()
    _, chef = _user(role="säljchef")
    assert client.get("/api/crm/tasks?scope=team", headers=säljare).status_code == 403
    assert client.get("/api/crm/tasks?scope=team", headers=chef).status_code == 200
    assert client.get("/api/crm/tasks", headers=säljare).status_code == 200


def test_preview_shows_the_mail_without_sending_or_creating_a_link():
    _, h = _user()
    did = _deal(h)
    vid = _offer(h, did, R1)
    r = client.post(f"/api/crm/offers/{vid}/preview", json={"bifoga_pdf": True}, headers=h)
    assert r.status_code == 200
    j = r.json()
    assert j["amne"].startswith("Offert:") and "Erik Berg" in j["text"]
    assert len(j["mottagare"]) == 1
    with SessionLocal() as db:                                   # ingen länk skapad, inget skickat
        assert db.query(CrmShareLink).filter(CrmShareLink.offer_version_id == vid).count() == 0
    assert client.get(f"/api/crm/deals/{did}", headers=h).json()["offers"][0]["status"] == "utkast"


def test_preview_uses_the_sellers_own_subject_and_text():
    _, h = _user()
    vid = _offer(h, _deal(h), R1)
    j = client.post(f"/api/crm/offers/{vid}/preview",
                    json={"amne": "Vårt förslag", "text": "Hej! Hör av dig."}, headers=h).json()
    assert j["amne"] == "Vårt förslag" and j["text"] == "Hej! Hör av dig."


def test_send_uses_subject_and_valid_until_from_the_dialog():
    _, h = _user()
    did = _deal(h)
    vid = _offer(h, did, R1)
    nytt = (NOW + dt.timedelta(days=10)).date().isoformat()
    r = client.post(f"/api/crm/offers/{vid}/send",
                    json={"amne": "Offert Exempelkunden v1", "text": "Hej, här är offerten.", "giltig_till": nytt}, headers=h)
    assert r.status_code == 200 and r.json()["mottagare"][0]["amne"] == "Offert Exempelkunden v1"
    with SessionLocal() as db:
        v = db.get(CrmOfferVersion, vid)
        assert v.snapshot_json["giltig_till"] == nytt


def test_my_day_lists_unanswered_comments_and_offers_about_to_expire():
    _, h = _user()
    did = _deal(h)
    vid = _offer(h, did, R1, giltig_dagar=3)
    token = client.post(f"/api/crm/offers/{vid}/send", json={}, headers=h).json()["url_path"].split("/o/")[1]
    client.post(f"/api/public/o/{token}/comments", json={"body": "Kan ni dela upp posten?", "author_name": "Erik"})
    d = client.get("/api/crm/my-day", headers=h).json()
    assert any(c["deal_id"] == did for c in d["olasta_kommentarer"])
    gar = next(g for g in d["gar_ut_inom_7_dagar"] if g["deal_id"] == did)
    assert 0 <= gar["dagar_kvar"] <= 7


def test_my_day_flags_offer_not_opened_after_three_workdays():
    _, h = _user()
    did = _deal(h)
    vid = _offer(h, did, R1)
    client.post(f"/api/crm/offers/{vid}/send", json={}, headers=h)
    with SessionLocal() as db:                                   # backdatera utskicket
        v = db.get(CrmOfferVersion, vid)
        v.sent_at = NOW - dt.timedelta(days=9)
        db.commit()
    d = client.get("/api/crm/my-day", headers=h).json()
    assert any(x["deal_id"] == did for x in d["ej_oppnade_efter_3_arbetsdagar"])


def test_files_per_deal_lists_uploads():
    _, h = _user()
    did = _deal(h)
    assert client.get(f"/api/crm/deals/{did}/files", headers=h).json() == []
    r = client.post("/api/crm/uploads", json={"deal_id": did, "filename": "modell.ifc",
                                              "size_bytes": 12, "part_size": 5 * 1024 ** 2}, headers=h)
    assert r.status_code in (200, 201), r.text
    rows = client.get(f"/api/crm/deals/{did}/files", headers=h).json()
    assert len(rows) == 1 and rows[0]["filnamn"] == "modell.ifc"


def test_report_per_seller_and_month():
    _, h = _user(name="Anna Berg")
    did = _deal(h)
    client.patch(f"/api/crm/deals/{did}", json={"stage": "Vunnen"}, headers=h)
    rows = client.get("/api/crm/reports/per-saljare", headers=h).json()
    mine = [r for r in rows if r["saljare"] == "Anna Berg"]
    assert mine and sum(r["vunnet_sek"] for r in mine) == 500000


def test_engagement_separates_humans_from_scanners_and_builds_a_heatmap():
    from app.crm_models import CrmEngagementEvent, CrmViewSession
    _, h = _user()
    did = _deal(h)
    vid = _offer(h, did, R1)
    token = client.post(f"/api/crm/offers/{vid}/send", json={}, headers=h).json()["url_path"].split("/o/")[1]
    with SessionLocal() as db:
        link = db.query(CrmShareLink).filter(CrmShareLink.offer_version_id == vid).first()
        db.add(CrmViewSession(share_link_id=link.id, human=True, visible_ms=240000, interactions=9,
                              user_agent="Mozilla/5.0 (iPhone)"))
        db.add(CrmViewSession(share_link_id=link.id, human=False, visible_ms=200, interactions=0,
                              user_agent="SafeLinks"))
        for rad in ("1", "1", "2"):
            db.add(CrmEngagementEvent(share_link_id=link.id, type="line_focused", payload={"rad": rad}))
        db.add(CrmEngagementEvent(share_link_id=link.id, type="model_interacted", payload={}))
        db.commit()
    j = client.get(f"/api/crm/offers/{vid}/engagement", headers=h).json()
    m = j["mottagare"][0]
    assert m["oppningar"] == 1 and m["robotbesok"] == 1          # skannaren räknas för sig
    assert m["aktiv_tid_s"] == 240 and m["sett_3d"] is True
    assert j["varmekarta_rader"][0] == {"nyckel": "1", "traffar": 2}


def test_upload_is_refused_when_the_disk_would_fill(monkeypatch):
    """Databasen delar disk med filerna. En fil som inte ryms innanför marginalen ska avvisas
    redan vid initieringen, inte när disken är full och databasen slutat skriva."""
    from app import crm_service as svc
    _, h = _user()
    did = _deal(h)
    monkeypatch.setattr(svc, "free_bytes", lambda: svc.RESERVED_BYTES + 100 * 1024 ** 2)   # 100 MB kvar
    r = client.post("/api/crm/uploads", json={"deal_id": did, "filename": "stor.ifc",
                                               "size_bytes": 300 * 1024 ** 2, "part_size": 8 * 1024 ** 2}, headers=h)
    assert r.status_code == 507
    assert "får inte plats" in r.json()["detail"]
    # en fil som ryms går igenom
    r = client.post("/api/crm/uploads", json={"deal_id": did, "filename": "liten.ifc",
                                               "size_bytes": 50 * 1024 ** 2, "part_size": 8 * 1024 ** 2}, headers=h)
    assert r.status_code in (200, 201), r.text


def test_storage_endpoint_reports_what_is_left_for_files():
    _, h = _user()
    j = client.get("/api/crm/storage", headers=h).json()
    assert j["kan_lasas"] is True
    assert j["ledigt_for_filer_bytes"] >= 0 and j["totalt_bytes"] > 0
