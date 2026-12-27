"""CRM Fas 2: API-tester och GLB-kontroll. Egen SQLite-databas, bara CRM-routrarna."""
import datetime as dt
import json
import os
import struct
import tempfile

_TMP = tempfile.mkdtemp(prefix="crm-sales-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/crm.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-crm-sales-only-0123456789"

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import crm_api, crm_page, crm_sales_api  # noqa: E402
from app.auth import create_token, hash_password  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402
from app.glb import build_glb  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (crm_api.router, crm_api.public, crm_page.page, crm_sales_api.router, crm_sales_api.public_router):
    app.include_router(r)
client = TestClient(app)


def _auth():
    import uuid
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@sales.test", password_hash=hash_password("x" * 12), role="member", name="Säljare")
        db.add(u); db.commit(); db.refresh(u)
        return {"Authorization": f"Bearer {create_token(u)}"}


def _deal(h, title="Plan 11", value=1_200_000, heat="het"):
    return client.post("/api/crm/deals", json={"title": title, "customer": "Skanska", "value_sek": value, "heat": heat}, headers=h).json()["id"]


def test_score_forecast_and_inspection_respond():
    h = _auth()
    did = _deal(h)
    assert 0 <= client.get(f"/api/crm/deals/{did}/score", headers=h).json()["poang"] <= 100
    f = client.get("/api/crm/forecast?period_end=2026-12-31", headers=h).json()
    assert f["antal_oppna"] >= 1 and f["viktad_prognos_sek"] > 0
    assert "inaktiva" in client.get("/api/crm/pipeline-inspection", headers=h).json()


def test_account_plan_reports_gaps_and_saves():
    h = _auth()
    did = _deal(h)
    cust_id = client.get(f"/api/crm/deals/{did}", headers=h).json()["customer"]
    customers = client.get("/api/crm/customers", headers=h).json()
    cid = next(c["id"] for c in customers if c["name"] == "Skanska")
    r = client.put(f"/api/crm/customers/{cid}/plan", json={"data": {"mål": "Vinna plan 11"}}, headers=h).json()
    assert "mål" not in r["saknas"] and "beslutsfattare" in r["saknas"]


def test_cadence_due_then_mark_step_done():
    h = _auth()
    did = _deal(h)
    c = client.post(f"/api/crm/deals/{did}/cadence", json={"start_at": (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=6)).isoformat()}, headers=h).json()
    st = client.get(f"/api/crm/deals/{did}/cadence", headers=h).json()
    assert [s["dag"] for s in st["forfaller_nu"]] == [0, 2, 5]
    first = st["steps"][0]["id"]
    client.patch(f"/api/crm/cadence/{c['id']}/steps/{first}", json={"klar": True}, headers=h)
    st = client.get(f"/api/crm/deals/{did}/cadence", headers=h).json()
    assert 0 not in [s["dag"] for s in st["forfaller_nu"]]


def test_quota_progress_per_user():
    h = _auth()
    _deal(h, value=500_000)
    client.put("/api/crm/quotas", json={"period": "2026-12", "amount_sek": 1_000_000}, headers=h)
    q = client.get("/api/crm/quotas/2026-12", headers=h).json()
    assert q["kvot_sek"] == 1_000_000 and q["vunnet_sek"] == 0 and q["gap_sek"] == 1_000_000


def test_project_attach_creates_event_and_glb_downloads():
    h = _auth()
    did = _deal(h, title="Projektering")
    body = {"model_name": "A-40-V-01", "pipes": [
        {"system": "Tappvatten", "material": "PEX", "dn": 16, "length_m": 4.5, "key": "tv|pex|16"},
        {"system": "Avlopp", "material": "PP", "dn": 110, "length_m": 2.0, "key": "av|pp|110"}]}
    r = client.post(f"/api/crm/deals/{did}/projekt", json=body, headers=h).json()
    assert r["rör_m"] == 6.5 and r["rader"] == 2
    deal = client.get(f"/api/crm/deals/{did}", headers=h).json()
    assert deal["stage"] == "Kalkyl pågår"
    assert any("Projektering kopplad" in e["text"] for e in deal["timeline"])
    g = client.get(f"/api/crm/deals/{did}/projekt/glb", headers=h)
    assert g.status_code == 200 and g.content[:4] == b"glTF"


def test_glb_is_valid_and_carries_metadata():
    data = build_glb([
        {"p0": [0, 0, 0], "p1": [2, 0, 0], "radius": 0.02, "extras": {"system": "Tappvatten", "dn": 16, "key": "k1"}},
        {"p0": [0, 1, 0], "p1": [0, 1, 3], "radius": 0.05, "extras": {"system": "Avlopp", "dn": 110, "key": "k2"}},
    ])
    magic, version, total = struct.unpack_from("<4sII", data, 0)
    assert magic == b"glTF" and version == 2 and total == len(data)
    jlen, jtype = struct.unpack_from("<I4s", data, 12)
    assert jtype == b"JSON"
    gltf = json.loads(data[20:20 + jlen].decode("utf-8"))
    assert gltf["asset"]["version"] == "2.0"
    # En nod och en mesh per sträcka: ett klick i 3D kan peka ut en sträcka och dess nyckel.
    assert [n["extras"]["key"] for n in gltf["nodes"]] == ["k1", "k2"]
    assert [n["mesh"] for n in gltf["nodes"]] == [0, 1]
    assert gltf["accessors"][1]["count"] == 8           # 8 hörn per låda
    assert gltf["accessors"][2]["count"] == 8           # en färg per hörn
    assert gltf["accessors"][0]["count"] == 36          # 12 trianglar per låda
    assert gltf["meshes"][1]["primitives"][0]["attributes"]["COLOR_0"] == 5


def test_glb_rejects_empty_model():
    try:
        build_glb([])
    except ValueError:
        return
    raise AssertionError("tom modell skulle ge fel")


def test_public_model_route_serves_glb_by_token_only_and_hides_internals():
    h = _auth()
    did = _deal(h, title="Publik modell")
    client.post(f"/api/crm/deals/{did}/offers", json={"titel": "O", "kund": "K", "rader": [{"beskrivning": "x", "antal": 1, "inkop_sek": 10, "marginal_procent": 5}]}, headers=h)
    client.post(f"/api/crm/deals/{did}/projekt", json={"model_name": "M", "pipes": [
        {"system": "Tappvatten", "material": "PEX", "dn": 16, "length_m": 3.0, "key": "tv"}]}, headers=h)
    vid = client.get(f"/api/crm/deals/{did}", headers=h).json()["offers"][0]["id"]
    token = client.post(f"/api/crm/offers/{vid}/send", headers=h).json()["url_path"].split("/o/")[1]
    g = client.get(f"/api/public/o/{token}/model.glb")
    assert g.status_code == 200 and g.content[:4] == b"glTF"
    assert b"inkop" not in g.content and b"marginal" not in g.content
    assert client.get("/api/public/o/inte-giltig/model.glb").status_code == 404
