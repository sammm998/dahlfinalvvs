"""Kundportalen: kunden loggar in med en egen inloggning och ser bara sitt eget.

Här provas tre saker. Ett kundbevis gäller aldrig hos personalen, och ett personalbevis gäller aldrig i
kundportalen. En kund ser aldrig en annan kunds projekt, offerter eller meddelanden. Och hela vägen fungerar:
inbjudan, lösenord, översikt, projekt, offert, godkännande och meddelanden.
"""
import os
import tempfile
import uuid

_TMP = tempfile.mkdtemp(prefix="kundportal-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/kp.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-kundportal-only-0123456789abcdef"

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import kundportal  # noqa: E402
from fastapi import Depends  # noqa: E402

from app.auth import create_token, current_user, hash_password  # noqa: E402
from app.crm_models import CrmCustomer, CrmDeal, CrmOfferVersion  # noqa: E402
from app.db import Base, SessionLocal, User, engine  # noqa: E402

Base.metadata.create_all(engine)
app = FastAPI()
for r in (kundportal.kund, kundportal.personal):
    app.include_router(r)


@app.get("/staff-only")
def _staff_only(user: User = Depends(current_user)):
    return {"id": user.id}


client = TestClient(app)


def _user(role="member"):
    with SessionLocal() as db:
        u = User(email=f"{uuid.uuid4().hex[:8]}@exempel.test", password_hash=hash_password("x" * 12), role=role, name="Säljare Exempel")
        db.add(u); db.commit(); db.refresh(u)
        return u.id, {"Authorization": f"Bearer {create_token(u)}"}


def _kund_med_offert(owner_id):
    with SessionLocal() as db:
        c = CrmCustomer(name=f"Exempel Rör {uuid.uuid4().hex[:5]} AB", ort="Exempelstad", ansvarig_id=owner_id)
        db.add(c); db.flush()
        d = CrmDeal(owner_id=owner_id, customer_id=c.id, title="Exempelhuset", value_sek=123456, probability=60)
        db.add(d); db.flush()
        v = CrmOfferVersion(deal_id=d.id, number=1, status="skickad", snapshot_sha256="abc",
                            snapshot_json={"titel": "Offert Exempelhuset", "rader": [{"post": 1, "beskrivning": "Rör", "antal": 2, "pris_sek": 500}],
                                           "total_sek": 1000, "moms_sek": 250, "totalt_inkl_moms_sek": 1250},
                            internal_json={"tb_sek": 777, "rader": [{"inkop_sek": 111}]})
        db.add(v); db.commit()
        return c.id, d.id, v.id


def _bjud_in_och_logga_in(h, cid, email):
    r = client.post(f"/api/kundportal/customers/{cid}/accounts", json={"email": email, "namn": "Anna Exempelsson"}, headers=h)
    assert r.status_code == 201, r.text
    token = r.json()["lank"].rsplit("/", 1)[1]
    assert client.get(f"/api/kund/invite/{token}").json()["email"] == email
    r = client.post(f"/api/kund/invite/{token}", json={"password": "Ett-bra-losen-1"})
    assert r.status_code == 200, r.text
    # länken går bara att använda en gång
    assert client.post(f"/api/kund/invite/{token}", json={"password": "Ett-bra-losen-2"}).status_code == 404
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def test_hela_vagen_och_inga_interna_falt():
    uid, h = _user()
    cid, did, vid = _kund_med_offert(uid)
    kh = _bjud_in_och_logga_in(h, cid, f"anna{uuid.uuid4().hex[:5]}@example.com")
    p = client.post(f"/api/kundportal/customers/{cid}/projects", json={"title": "Exempelhuset", "deal_id": did}, headers=h).json()
    client.patch(f"/api/kundportal/projects/{p['id']}", json={"phase": 2, "progress": 45, "next_step": "Vi väntar på ditt svar"}, headers=h)
    client.post(f"/api/kundportal/projects/{p['id']}/updates", json={"text": "Mängdningen är klar", "kind": "milstolpe"}, headers=h)

    ov = client.get("/api/kund/overview", headers=kh).json()
    assert [x["title"] for x in ov["projekt"]] == ["Exempelhuset"]
    assert ov["projekt"][0]["fas"] == "Offert" and ov["projekt"][0]["progress"] == 45
    assert len(ov["offerter"]) == 1 and ov["offerter"][0]["total_sek"] == 1000
    texter = [u["text"] for u in ov["flode"]]
    assert "Mängdningen är klar" in texter and any("Offert" in t for t in texter)
    full = client.get(f"/api/kund/projects/{p['id']}", headers=kh).json()
    o = client.get(f"/api/kund/offers/{vid}", headers=kh).json()
    allt = str(ov) + str(full) + str(o)
    for internt in ("tb_sek", "inkop", "internal", "probability", "123456", "value_sek", "heat"):
        assert internt not in allt, internt

    assert client.post(f"/api/kund/offers/{vid}/approve", json={"snapshot_sha256": "fel"}, headers=kh).status_code == 409
    assert client.post(f"/api/kund/offers/{vid}/approve", json={"snapshot_sha256": "abc"}, headers=kh).json()["status"] == "godkand"
    assert client.get(f"/api/kund/offers/{vid}/pdf", headers=kh).headers["content-type"] == "application/pdf"

    assert client.post("/api/kund/messages", json={"text": "Hej, när kommer leveransen?"}, headers=kh).status_code == 201
    kunder = client.get("/api/kundportal/customers", headers=h).json()["kunder"]
    assert next(k for k in kunder if k["id"] == cid)["olasta"] == 1
    assert client.post(f"/api/kundportal/customers/{cid}/messages", json={"text": "Nästa vecka"}, headers=h).status_code == 201
    assert client.get("/api/kund/overview", headers=kh).json()["olasta"] == 1
    msgs = client.get("/api/kund/messages", headers=kh).json()["meddelanden"]
    assert [m["text"] for m in msgs] == ["Hej, när kommer leveransen?", "Nästa vecka"]
    assert client.get("/api/kund/overview", headers=kh).json()["olasta"] == 0


def test_bevisen_galler_bara_pa_sin_sida():
    uid, h = _user()
    cid, _d, _v = _kund_med_offert(uid)
    kh = _bjud_in_och_logga_in(h, cid, f"bo{uuid.uuid4().hex[:5]}@example.com")
    # kundbeviset öppnar inget hos personalen
    assert client.get("/staff-only", headers=kh).status_code == 401
    assert client.get("/staff-only", headers=h).status_code == 200
    assert client.get("/api/kundportal/customers", headers=kh).status_code == 401
    # personalbeviset öppnar inget i kundportalen
    assert client.get("/api/kund/overview", headers=h).status_code == 401
    assert client.get("/api/kund/overview").status_code == 401


def test_en_kund_ser_aldrig_en_annans():
    uid, h = _user()
    c1, d1, v1 = _kund_med_offert(uid)
    c2, d2, v2 = _kund_med_offert(uid)
    k1 = _bjud_in_och_logga_in(h, c1, f"c1{uuid.uuid4().hex[:5]}@example.com")
    p2 = client.post(f"/api/kundportal/customers/{c2}/projects", json={"title": "Annans hus", "deal_id": d2}, headers=h).json()
    client.post(f"/api/kundportal/customers/{c2}/messages", json={"text": "hemligt"}, headers=h)
    assert client.get(f"/api/kund/projects/{p2['id']}", headers=k1).status_code == 404
    assert client.get(f"/api/kund/offers/{v2}", headers=k1).status_code == 404
    assert client.post(f"/api/kund/offers/{v2}/approve", json={"snapshot_sha256": "abc"}, headers=k1).status_code == 404
    assert client.post("/api/kund/messages", json={"text": "x", "kp_project_id": p2["id"]}, headers=k1).status_code == 404
    assert "hemligt" not in str(client.get("/api/kund/messages", headers=k1).json())
    assert client.get("/api/kund/overview", headers=k1).json()["projekt"] == []
    # en affär hos en annan kund kan inte delas till den här
    assert client.post(f"/api/kundportal/customers/{c1}/projects", json={"title": "x", "deal_id": d2}, headers=h).status_code == 404


def test_spart_konto_och_fel_losenord():
    uid, h = _user()
    cid, _d, _v = _kund_med_offert(uid)
    email = f"cia{uuid.uuid4().hex[:5]}@example.com"
    kh = _bjud_in_och_logga_in(h, cid, email)
    assert client.post("/api/kund/login", json={"email": email, "password": "fel-losen-123"}).status_code == 401
    assert client.post("/api/kund/login", json={"email": email.upper(), "password": "Ett-bra-losen-1"}).status_code == 200
    aid = client.get(f"/api/kundportal/customers/{cid}", headers=h).json()["konton"][0]["id"]
    _ok, kalk = _user(role="kalkylator")
    assert client.patch(f"/api/kundportal/accounts/{aid}", json={"aktiv": False}, headers=kalk).status_code == 403
    assert client.patch(f"/api/kundportal/accounts/{aid}", json={"aktiv": False}, headers=h).status_code == 200
    assert client.get("/api/kund/overview", headers=kh).status_code == 401
    assert client.post("/api/kund/login", json={"email": email, "password": "Ett-bra-losen-1"}).status_code == 401


def _glb(payload: bytes = b"{}") -> bytes:
    js = payload + b" " * (-len(payload) % 4)
    body = len(js).to_bytes(4, "little") + b"JSON" + js
    return b"glTF" + (2).to_bytes(4, "little") + (12 + len(body)).to_bytes(4, "little") + body


def test_3d_modellen_syns_bara_hos_ratt_kund():
    uid, h = _user()
    cid, did, vid = _kund_med_offert(uid)
    kh = _bjud_in_och_logga_in(h, cid, f"modell{uuid.uuid4().hex[:5]}@example.com")
    p = client.post(f"/api/kundportal/customers/{cid}/projects", json={"title": "Exempelhuset", "deal_id": did}, headers=h).json()
    # utan modell: inget att hämta
    assert client.get(f"/api/kund/projects/{p['id']}", headers=kh).json()["modell"] is None
    assert client.get(f"/api/kund/projects/{p['id']}/modell", headers=kh).status_code == 404
    # en fil som inte är glTF tas inte emot
    r = client.post(f"/api/kundportal/projects/{p['id']}/modell", files={"file": ("x.glb", b"inte en modell" * 3)}, headers=h)
    assert r.status_code == 422
    glb = _glb(b'{"asset":{"version":"2.0"}}')
    r = client.post(f"/api/kundportal/projects/{p['id']}/modell", files={"file": ("Exempelhuset.glb", glb)}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["modell"]["bytes"] == len(glb)
    assert any("3D" in u["text"] for u in r.json()["uppdateringar"])
    # personalens lista visar modellen
    rad = [x for x in client.get("/api/kundportal/projects", headers=h).json()["projekt"] if x["id"] == p["id"]][0]
    assert rad["modell"]["namn"] == "Exempelhuset.glb"
    # kunden hämtar exakt samma bytes, och offerten vet att det finns en modell
    m = client.get(f"/api/kund/projects/{p['id']}/modell", headers=kh)
    assert m.status_code == 200 and m.content == glb and m.headers["content-type"] == "model/gltf-binary"
    assert client.get(f"/api/kund/offers/{vid}", headers=kh).json()["modell"] is True
    # en annan kund når den inte, och utan inloggning går det inte heller
    cid2, _, _ = _kund_med_offert(uid)
    kh2 = _bjud_in_och_logga_in(h, cid2, f"annan{uuid.uuid4().hex[:5]}@example.com")
    assert client.get(f"/api/kund/projects/{p['id']}/modell", headers=kh2).status_code == 404
    assert client.get(f"/api/kund/projects/{p['id']}/modell").status_code == 401
    # en kalkylator får inte lägga upp, och personalbeviset gäller inte på kundens väg
    _, hk = _user("kalkylator")
    assert client.post(f"/api/kundportal/projects/{p['id']}/modell", files={"file": ("a.glb", glb)}, headers=hk).status_code == 403
    assert client.get(f"/api/kund/projects/{p['id']}/modell", headers=h).status_code == 401
    # borttagen modell: filen är borta
    r = client.delete(f"/api/kundportal/projects/{p['id']}/modell", headers=h)
    assert r.status_code == 200 and r.json()["modell"] is None
    assert client.get(f"/api/kund/projects/{p['id']}/modell", headers=kh).status_code == 404
    assert not os.path.exists(os.path.join(os.environ["VVS_STORAGE_ROOT"], "kundportal", p["id"]))
