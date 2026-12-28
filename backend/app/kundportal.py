"""Kundportalen: kundens egen inloggning, där kunden följer sina projekt.

Kunden får en länk av sin kontakt hos oss, väljer ett lösenord och ser sedan:
- de projekt som delats med kunden, med fas, nästa steg och uppdateringar,
- ritningsbladen i projekten,
- offerterna som skickats, där kunden kan godkänna eller tacka nej,
- leveranserna och
- meddelanden med teamet.

Säkerheten bygger på att ett kundkonto inte är en användare. Konton ligger i en egen tabell. Inloggningsbeviset
undertecknas med en egen nyckel, härledd ur tjänstens nyckel. Ett kundbevis går därför inte igenom någon av
personalens kontroller: `current_user`, motorn och chatten känner inte igen det. Kunden kommer bara åt det här
API:t, och bara det som hör till den egna kunden och de projekt som uttryckligen delats.

Interna fält når aldrig kunden. Offerter visas ur `snapshot_json`, aldrig ur `internal_json`. Affärens
sannolikhet, värme och värde lämnar inte personalens sidor.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import secrets

import jwt
from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, Response
from fastapi.security import OAuth2PasswordBearer
from pydantic import BaseModel, Field
from sqlalchemy import Boolean, Date, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, Session, mapped_column

from .auth import current_user, hash_password, login_blocked, login_failed, login_succeeded, verify_or_burn
from .config import settings
from .crm_models import CrmCustomer, CrmDeal, CrmDelivery, CrmOfferVersion
from .db import Base, Drawing, Project, User, _now, _uuid, get_db
from .storage import storage

kund = APIRouter(prefix="/api/kund", tags=["kundportal"])
personal = APIRouter(prefix="/api/kundportal", tags=["kundportal-personal"])

FASER = ["Förfrågan", "Underlag och mängdning", "Offert", "Order", "Leverans", "Klart"]
INVITE_DAYS = 14
MODEL_MAX_BYTES = 150 * 1024 * 1024     # en hel byggnad i glTF ryms; större filer är oftast fel fil
TOKEN_HOURS = 12


# ------------------------------------------------------------------ tabeller
class KpAccount(Base):
    __tablename__ = "kp_accounts"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    customer_id: Mapped[str] = mapped_column(ForeignKey("crm_customers.id"), index=True)
    contact_id: Mapped[str] = mapped_column(String(32), default="")
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(255), default="")
    password_hash: Mapped[str | None] = mapped_column(String(255), nullable=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_by: Mapped[str] = mapped_column(String(32), default="")
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    last_login_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class KpInvite(Base):
    """En välkomstlänk. Bara hashen av token sparas; klartexten visas en gång för den som bjuder in."""
    __tablename__ = "kp_invites"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    account_id: Mapped[str] = mapped_column(ForeignKey("kp_accounts.id"), index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    expires_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True))
    used_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class KpProject(Base):
    """Ett projekt som delats med kunden, med det kunden ska se: fas, hur långt det kommit och nästa steg."""
    __tablename__ = "kp_projects"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    customer_id: Mapped[str] = mapped_column(ForeignKey("crm_customers.id"), index=True)
    project_id: Mapped[str | None] = mapped_column(ForeignKey("projects.id"), nullable=True, index=True)
    deal_id: Mapped[str | None] = mapped_column(ForeignKey("crm_deals.id"), nullable=True, index=True)
    title: Mapped[str] = mapped_column(String(255))
    ort: Mapped[str] = mapped_column(String(120), default="")
    phase: Mapped[int] = mapped_column(Integer, default=0)
    progress: Mapped[int] = mapped_column(Integer, default=0)
    next_step: Mapped[str] = mapped_column(String(500), default="")
    eta: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    show_drawings: Mapped[bool] = mapped_column(Boolean, default=True)
    # 3D-modellen av byggnaden som kunden ser (binärt glTF), med namn, storlek och när den lades upp
    model_key: Mapped[str] = mapped_column(String(255), default="")
    model_name: Mapped[str] = mapped_column(String(255), default="")
    model_bytes: Mapped[int] = mapped_column(Integer, default=0)
    model_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[str] = mapped_column(String(32), default="")
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class KpUpdate(Base):
    __tablename__ = "kp_updates"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    kp_project_id: Mapped[str] = mapped_column(ForeignKey("kp_projects.id"), index=True)
    kind: Mapped[str] = mapped_column(String(16), default="uppdatering")     # uppdatering | milstolpe | fas
    text: Mapped[str] = mapped_column(Text, default="")
    author_name: Mapped[str] = mapped_column(String(255), default="")
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now, index=True)


class KpMessage(Base):
    __tablename__ = "kp_messages"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    customer_id: Mapped[str] = mapped_column(ForeignKey("crm_customers.id"), index=True)
    kp_project_id: Mapped[str | None] = mapped_column(String(32), nullable=True, index=True)
    from_customer: Mapped[bool] = mapped_column(Boolean, default=True)
    author_name: Mapped[str] = mapped_column(String(255), default="")
    text: Mapped[str] = mapped_column(Text, default="")
    read_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)   # läst av mottagaren
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now, index=True)


# ------------------------------------------------------------------ inloggningsbevis
def _key() -> str:
    """Kundbevisets egen nyckel. Den skiljer sig från personalens, så att ett kundbevis aldrig gäller där."""
    return hashlib.sha256((settings.secret_key + "|kundportal|v1").encode()).hexdigest()


def kund_token(acc: KpAccount) -> str:
    exp = dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=TOKEN_HOURS)
    return jwt.encode({"sub": acc.id, "typ": "kund", "exp": exp}, _key(), algorithm="HS256")


_bearer = OAuth2PasswordBearer(tokenUrl="/api/kund/login", auto_error=False)


def current_kund(token: str | None = Depends(_bearer), db: Session = Depends(get_db)) -> KpAccount:
    if not token:
        raise HTTPException(401, "Logga in i kundportalen")
    try:
        p = jwt.decode(token, _key(), algorithms=["HS256"])
    except jwt.PyJWTError:
        raise HTTPException(401, "Inloggningen har gått ut, logga in igen")
    if p.get("typ") != "kund":
        raise HTTPException(401, "Logga in i kundportalen")
    acc = db.get(KpAccount, p.get("sub"))
    if acc is None or not acc.active or not acc.password_hash:
        raise HTTPException(401, "Kontot är inte aktivt")
    return acc


def _hash(t: str) -> str:
    return hashlib.sha256(t.encode()).hexdigest()


def _aware(t: dt.datetime | None) -> dt.datetime | None:
    if t is not None and t.tzinfo is None:
        return t.replace(tzinfo=dt.timezone.utc)
    return t


def _iso(t) -> str | None:
    return t.isoformat() if t is not None else None


# ------------------------------------------------------------------ det kunden ser
def _project_or_404(db: Session, acc: KpAccount, kp_id: str) -> KpProject:
    p = db.get(KpProject, kp_id)
    if p is None or p.customer_id != acc.customer_id:
        raise HTTPException(404, "Projektet finns inte")
    return p


def _offers(db: Session, p: KpProject) -> list[CrmOfferVersion]:
    if not p.deal_id:
        return []
    return (db.query(CrmOfferVersion).filter(CrmOfferVersion.deal_id == p.deal_id,
                                             CrmOfferVersion.status.in_(["skickad", "godkand", "nekad"]))
            .order_by(CrmOfferVersion.number.desc()).all())


def _offer_dict(v: CrmOfferVersion) -> dict:
    s = v.snapshot_json or {}
    return {"id": v.id, "number": v.number, "status": v.status, "titel": s.get("titel") or f"Offert {v.number}",
            "total_sek": s.get("total_sek", 0), "totalt_inkl_moms_sek": s.get("totalt_inkl_moms_sek", 0),
            "giltig_till": s.get("giltig_till", ""), "sent_at": _iso(v.sent_at), "decided_at": _iso(v.decided_at),
            "rader": len(s.get("rader") or [])}


def _deliveries(db: Session, p: KpProject) -> list[dict]:
    if not p.deal_id:
        return []
    rows = db.query(CrmDelivery).filter(CrmDelivery.deal_id == p.deal_id).order_by(CrmDelivery.nummer).all()
    return [{"id": d.id, "nummer": d.nummer, "namn": d.namn or f"Leverans {d.nummer}", "datum": _iso(d.datum),
             "status": d.status, "markning": d.markning} for d in rows]


def _drawings(db: Session, p: KpProject) -> list[dict]:
    if not p.project_id or not p.show_drawings:
        return []
    rows = db.query(Drawing).filter(Drawing.project_id == p.project_id).order_by(Drawing.created_at).all()
    return [{"id": d.id, "namn": d.filename} for d in rows]


def _model_dict(p: KpProject) -> dict | None:
    if not p.model_key:
        return None
    return {"namn": p.model_name, "bytes": p.model_bytes, "at": _iso(p.model_at)}


def _project_dict(db: Session, p: KpProject, full: bool = False) -> dict:
    offers = _offers(db, p)
    out = {"id": p.id, "title": p.title, "ort": p.ort, "phase": max(0, min(p.phase, len(FASER) - 1)),
           "fas": FASER[max(0, min(p.phase, len(FASER) - 1))], "progress": max(0, min(p.progress, 100)),
           "next_step": p.next_step, "eta": _iso(p.eta), "updated_at": _iso(p.updated_at),
           "offerter_att_besvara": sum(1 for v in offers if v.status == "skickad"),
           "ritningar": len(_drawings(db, p)), "modell": _model_dict(p)}
    if full:
        ups = db.query(KpUpdate).filter(KpUpdate.kp_project_id == p.id).order_by(KpUpdate.created_at.desc()).limit(60).all()
        out.update({
            "faser": FASER,
            "uppdateringar": [{"id": u.id, "kind": u.kind, "text": u.text, "av": u.author_name, "at": _iso(u.created_at)} for u in ups],
            "offerter": [_offer_dict(v) for v in offers],
            "leveranser": _deliveries(db, p),
            "ritningslista": _drawings(db, p),
        })
    return out


def _team(db: Session, cust: CrmCustomer) -> dict | None:
    u = db.get(User, cust.ansvarig_id) if cust.ansvarig_id else None
    if u is None:
        return None
    return {"namn": u.name or u.email.split("@")[0], "email": u.email}


class LoginIn(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    password: str = Field(min_length=1, max_length=256)


class PasswordIn(BaseModel):
    password: str = Field(min_length=10, max_length=256)


class ChangePasswordIn(BaseModel):
    current: str = Field(min_length=1, max_length=256)
    password: str = Field(min_length=10, max_length=256)


class MessageIn(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    kp_project_id: str | None = None


class DecisionIn(BaseModel):
    snapshot_sha256: str = ""
    reason: str = Field(default="", max_length=200)


@kund.post("/login")
def kund_login(body: LoginIn, request: Request, db: Session = Depends(get_db)):
    email = body.email.strip().lower()
    ip = request.client.host if request.client else ""
    wait = login_blocked("kund:" + email, ip)
    if wait:
        raise HTTPException(429, f"För många misslyckade försök. Försök igen om {max(1, wait // 60)} minuter.")
    acc = db.query(KpAccount).filter(KpAccount.email == email).one_or_none()
    ok = verify_or_burn(body.password, acc.password_hash if acc is not None else None)
    if not ok or acc is None or not acc.active:
        login_failed("kund:" + email, ip)
        raise HTTPException(401, "Fel e-post eller lösenord")
    login_succeeded("kund:" + email)
    acc.last_login_at = _now()
    db.commit()
    return {"access_token": kund_token(acc), "token_type": "bearer"}


def _invite_or_404(db: Session, token: str) -> tuple[KpInvite, KpAccount]:
    inv = db.query(KpInvite).filter(KpInvite.token_hash == _hash(token)).one_or_none()
    if inv is None or inv.used_at is not None or _aware(inv.expires_at) < dt.datetime.now(dt.timezone.utc):
        raise HTTPException(404, "Länken gäller inte längre. Be din kontakt om en ny.")
    acc = db.get(KpAccount, inv.account_id)
    if acc is None or not acc.active:
        raise HTTPException(404, "Länken gäller inte längre. Be din kontakt om en ny.")
    return inv, acc


@kund.get("/invite/{token}")
def kund_invite(token: str, db: Session = Depends(get_db)):
    _inv, acc = _invite_or_404(db, token)
    cust = db.get(CrmCustomer, acc.customer_id)
    return {"email": acc.email, "namn": acc.name, "kund": cust.name if cust else "", "har_losenord": bool(acc.password_hash)}


@kund.post("/invite/{token}")
def kund_accept(token: str, body: PasswordIn, db: Session = Depends(get_db)):
    inv, acc = _invite_or_404(db, token)
    acc.password_hash = hash_password(body.password)
    acc.last_login_at = _now()
    inv.used_at = _now()
    # en ny länk gör de äldre ogiltiga: bara den senast använda gäller
    for other in db.query(KpInvite).filter(KpInvite.account_id == acc.id, KpInvite.used_at.is_(None)).all():
        other.used_at = _now()
    db.commit()
    return {"access_token": kund_token(acc), "token_type": "bearer"}


@kund.get("/me")
def kund_me(acc: KpAccount = Depends(current_kund), db: Session = Depends(get_db)):
    cust = db.get(CrmCustomer, acc.customer_id)
    return {"namn": acc.name, "email": acc.email, "kund": cust.name if cust else "", "team": _team(db, cust) if cust else None}


@kund.post("/password")
def kund_password(body: ChangePasswordIn, acc: KpAccount = Depends(current_kund), db: Session = Depends(get_db)):
    if not verify_or_burn(body.current, acc.password_hash):
        raise HTTPException(400, "Nuvarande lösenord stämmer inte")
    acc.password_hash = hash_password(body.password)
    db.commit()
    return {"ok": True}


@kund.get("/overview")
def kund_overview(acc: KpAccount = Depends(current_kund), db: Session = Depends(get_db)):
    projs = db.query(KpProject).filter(KpProject.customer_id == acc.customer_id).order_by(KpProject.updated_at.desc()).all()
    ids = [p.id for p in projs]
    names = {p.id: p.title for p in projs}
    ups = (db.query(KpUpdate).filter(KpUpdate.kp_project_id.in_(ids)).order_by(KpUpdate.created_at.desc()).limit(12).all()
           if ids else [])
    unread = db.query(KpMessage).filter(KpMessage.customer_id == acc.customer_id, KpMessage.from_customer.is_(False),
                                        KpMessage.read_at.is_(None)).count()
    lev = []
    for p in projs:
        for d in _deliveries(db, p):
            if d["status"] != "levererad":
                lev.append({**d, "projekt": p.title, "kp_project_id": p.id})
    lev.sort(key=lambda d: d["datum"] or "9999")
    offers = [{**_offer_dict(v), "projekt": p.title, "kp_project_id": p.id} for p in projs for v in _offers(db, p) if v.status == "skickad"]
    return {"projekt": [_project_dict(db, p) for p in projs],
            "flode": [{"id": u.id, "kind": u.kind, "text": u.text, "av": u.author_name, "at": _iso(u.created_at),
                       "projekt": names.get(u.kp_project_id, ""), "kp_project_id": u.kp_project_id} for u in ups],
            "olasta": unread, "leveranser": lev[:6], "offerter": offers}


@kund.get("/projects/{kp_id}")
def kund_project(kp_id: str, acc: KpAccount = Depends(current_kund), db: Session = Depends(get_db)):
    return _project_dict(db, _project_or_404(db, acc, kp_id), full=True)


@kund.get("/projects/{kp_id}/drawings/{drawing_id}/image")
def kund_drawing_image(kp_id: str, drawing_id: str, page: int = 0, px: int = 1400,
                       acc: KpAccount = Depends(current_kund), db: Session = Depends(get_db)):
    import pymupdf
    p = _project_or_404(db, acc, kp_id)
    d = db.get(Drawing, drawing_id)
    if d is None or not p.project_id or d.project_id != p.project_id or not p.show_drawings:
        raise HTTPException(404, "Ritningen finns inte")
    with pymupdf.open(storage.path(d.storage_key)) as doc:
        if not 0 <= page < doc.page_count:
            raise HTTPException(404, "Sidan finns inte")
        pg = doc[page]
        r = pg.rect
        z = max(200, min(int(px), 2400)) / max(r.width, r.height)
        png = pg.get_pixmap(matrix=pymupdf.Matrix(z, z), alpha=False).tobytes("png")
    return Response(png, media_type="image/png", headers={"Cache-Control": "private, max-age=600"})


@kund.get("/projects/{kp_id}/modell")
def kund_model(kp_id: str, acc: KpAccount = Depends(current_kund), db: Session = Depends(get_db)):
    p = _project_or_404(db, acc, kp_id)
    if not p.model_key or not storage.exists(p.model_key):
        raise HTTPException(404, "Projektet har ingen 3D-modell")
    return FileResponse(storage.path(p.model_key), media_type="model/gltf-binary",
                        headers={"Cache-Control": "private, max-age=600"})


def _offer_for(db: Session, acc: KpAccount, vid: str) -> tuple[CrmOfferVersion, KpProject]:
    v = db.get(CrmOfferVersion, vid)
    if v is None or v.status not in ("skickad", "godkand", "nekad"):
        raise HTTPException(404, "Offerten finns inte")
    p = (db.query(KpProject).filter(KpProject.customer_id == acc.customer_id, KpProject.deal_id == v.deal_id).first())
    if p is None:
        raise HTTPException(404, "Offerten finns inte")
    return v, p


@kund.get("/offers/{vid}")
def kund_offer(vid: str, acc: KpAccount = Depends(current_kund), db: Session = Depends(get_db)):
    v, p = _offer_for(db, acc, vid)
    return {**_offer_dict(v), "snapshot": v.snapshot_json, "snapshot_sha256": v.snapshot_sha256,
            "projekt": p.title, "kp_project_id": p.id, "ort": p.ort, "modell": bool(p.model_key)}


@kund.get("/offers/{vid}/pdf")
def kund_offer_pdf(vid: str, acc: KpAccount = Depends(current_kund), db: Session = Depends(get_db)):
    from .crm_page import offer_pdf_bytes
    v, _p = _offer_for(db, acc, vid)
    return Response(offer_pdf_bytes(v.snapshot_json or {}), media_type="application/pdf",
                    headers={"Content-Disposition": f'attachment; filename="offert-{v.number}.pdf"'})


@kund.post("/offers/{vid}/approve")
def kund_approve(vid: str, body: DecisionIn, acc: KpAccount = Depends(current_kund), db: Session = Depends(get_db)):
    from . import crm_service as svc
    v, p = _offer_for(db, acc, vid)
    if v.status == "godkand":
        return {"status": "godkand"}
    if v.status != "skickad":
        raise HTTPException(409, "Offerten kan inte godkännas i sitt nuvarande läge")
    if body.snapshot_sha256 != v.snapshot_sha256:
        raise HTTPException(409, "Offerten har ändrats sedan du öppnade den, ladda om sidan")
    v.status = "godkand"
    v.decided_at = _now()
    v.decided_by = f"{acc.name or acc.email} (kundportalen)"
    deal = db.get(CrmDeal, v.deal_id)
    svc.on_approved(db, deal)
    svc.log_event(db, deal, "event", f"Offertversion {v.number} godkänd av kunden i kundportalen", actor="kund")
    db.add(KpUpdate(kp_project_id=p.id, kind="milstolpe", text=f"Offert {v.number} godkänd", author_name=acc.name or acc.email))
    p.updated_at = _now()
    db.commit()
    return {"status": "godkand"}


@kund.post("/offers/{vid}/decline")
def kund_decline(vid: str, body: DecisionIn, acc: KpAccount = Depends(current_kund), db: Session = Depends(get_db)):
    from . import crm_service as svc
    v, p = _offer_for(db, acc, vid)
    if v.status != "skickad":
        raise HTTPException(409, "Offerten kan inte besvaras i sitt nuvarande läge")
    v.status = "nekad"
    v.decided_at = _now()
    v.decided_by = f"{acc.name or acc.email} (kundportalen)"
    deal = db.get(CrmDeal, v.deal_id)
    why = body.reason.strip() or "ingen orsak angiven"
    svc.log_event(db, deal, "event", f"Offertversion {v.number} avböjd i kundportalen: {why}", actor="kund")
    db.commit()
    return {"status": "nekad"}


def _messages(db: Session, customer_id: str) -> list[dict]:
    rows = (db.query(KpMessage).filter(KpMessage.customer_id == customer_id).order_by(KpMessage.created_at.desc())
            .limit(200).all())
    return [{"id": m.id, "fran_kund": m.from_customer, "av": m.author_name, "text": m.text, "at": _iso(m.created_at),
             "kp_project_id": m.kp_project_id, "last": m.read_at is not None} for m in reversed(rows)]


@kund.get("/messages")
def kund_messages(acc: KpAccount = Depends(current_kund), db: Session = Depends(get_db)):
    out = _messages(db, acc.customer_id)
    for m in db.query(KpMessage).filter(KpMessage.customer_id == acc.customer_id, KpMessage.from_customer.is_(False),
                                        KpMessage.read_at.is_(None)).all():
        m.read_at = _now()
    db.commit()
    return {"meddelanden": out}


@kund.post("/messages", status_code=201)
def kund_send(body: MessageIn, acc: KpAccount = Depends(current_kund), db: Session = Depends(get_db)):
    if body.kp_project_id:
        _project_or_404(db, acc, body.kp_project_id)
    m = KpMessage(customer_id=acc.customer_id, kp_project_id=body.kp_project_id, from_customer=True,
                  author_name=acc.name or acc.email, text=body.text.strip())
    db.add(m)
    db.commit()
    return {"id": m.id}


# ------------------------------------------------------------------ personalens sida
STAFF = {"admin", "member", "säljare", "säljchef", "kalkylator"}


def _staff(user: User = Depends(current_user)) -> User:
    if (user.role or "member") not in STAFF:
        raise HTTPException(403, "Kundportalen sköts av säljare och projektkontoret")
    return user


def _writer(user: User = Depends(_staff)) -> User:
    if (user.role or "member") == "kalkylator":
        raise HTTPException(403, "Kalkylatorn kan läsa kundportalen men inte ändra den")
    return user


def _customer_or_404(db: Session, cid: str) -> CrmCustomer:
    c = db.get(CrmCustomer, cid)
    if c is None:
        raise HTTPException(404, "Kunden finns inte")
    return c


def _kp_or_404(db: Session, kp_id: str) -> KpProject:
    p = db.get(KpProject, kp_id)
    if p is None:
        raise HTTPException(404, "Projektet finns inte i kundportalen")
    return p


def _new_invite(db: Session, acc: KpAccount) -> str:
    token = secrets.token_urlsafe(32)
    db.add(KpInvite(account_id=acc.id, token_hash=_hash(token),
                    expires_at=dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=INVITE_DAYS)))
    return token


def _account_dict(db: Session, a: KpAccount) -> dict:
    pend = (db.query(KpInvite).filter(KpInvite.account_id == a.id, KpInvite.used_at.is_(None))
            .order_by(KpInvite.created_at.desc()).first())
    return {"id": a.id, "email": a.email, "namn": a.name, "aktiv": a.active, "har_loggat_in": bool(a.password_hash),
            "senast_inloggad": _iso(a.last_login_at), "inbjudan_till": _iso(pend.expires_at) if pend else None}


class AccountIn(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    namn: str = Field(default="", max_length=255)
    contact_id: str = Field(default="", max_length=32)


class AccountPatch(BaseModel):
    aktiv: bool


class ShareIn(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    project_id: str | None = None
    deal_id: str | None = None
    ort: str = Field(default="", max_length=120)


class KpPatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=255)
    ort: str | None = Field(default=None, max_length=120)
    phase: int | None = Field(default=None, ge=0, le=len(FASER) - 1)
    progress: int | None = Field(default=None, ge=0, le=100)
    next_step: str | None = Field(default=None, max_length=500)
    eta: dt.date | None = None
    clear_eta: bool = False
    show_drawings: bool | None = None


class UpdateIn(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    kind: str = Field(default="uppdatering", pattern="^(uppdatering|milstolpe)$")


def _staff_name(u: User) -> str:
    return u.name or u.email.split("@")[0]


@personal.get("/customers")
def staff_customers(db: Session = Depends(get_db), user: User = Depends(_staff)):
    custs = db.query(CrmCustomer).order_by(CrmCustomer.name).all()
    out = []
    for c in custs:
        acc = db.query(KpAccount).filter(KpAccount.customer_id == c.id).count()
        prj = db.query(KpProject).filter(KpProject.customer_id == c.id).count()
        ol = db.query(KpMessage).filter(KpMessage.customer_id == c.id, KpMessage.from_customer.is_(True),
                                        KpMessage.read_at.is_(None)).count()
        out.append({"id": c.id, "namn": c.name, "ort": c.ort, "konton": acc, "projekt": prj, "olasta": ol})
    return {"kunder": out}


@personal.get("/customers/{cid}")
def staff_customer(cid: str, db: Session = Depends(get_db), user: User = Depends(_staff)):
    c = _customer_or_404(db, cid)
    from .crm_models import CrmContact
    projs = db.query(KpProject).filter(KpProject.customer_id == c.id).order_by(KpProject.updated_at.desc()).all()
    deals = db.query(CrmDeal).filter(CrmDeal.customer_id == c.id).order_by(CrmDeal.created_at.desc()).all()
    mine = db.query(Project) if (user.role or "member") == "admin" else db.query(Project).filter(Project.owner_id == user.id)
    return {
        "kund": {"id": c.id, "namn": c.name, "ort": c.ort},
        "konton": [_account_dict(db, a) for a in db.query(KpAccount).filter(KpAccount.customer_id == c.id).order_by(KpAccount.created_at).all()],
        "kontakter": [{"id": k.id, "namn": k.name, "email": k.email} for k in db.query(CrmContact).filter(CrmContact.customer_id == c.id).all()],
        "projekt": [{**_project_dict(db, p, full=True), "project_id": p.project_id, "deal_id": p.deal_id,
                     "show_drawings": p.show_drawings} for p in projs],
        "affarer": [{"id": d.id, "titel": d.title, "steg": d.stage} for d in deals],
        "mina_projekt": [{"id": p.id, "namn": p.name} for p in mine.order_by(Project.created_at.desc()).limit(200).all()],
        "meddelanden": _messages(db, c.id),
        "faser": FASER,
    }


@personal.post("/customers/{cid}/accounts", status_code=201)
def staff_invite(cid: str, body: AccountIn, db: Session = Depends(get_db), user: User = Depends(_writer)):
    c = _customer_or_404(db, cid)
    email = body.email.strip().lower()
    if "@" not in email:
        raise HTTPException(422, "Ange en e-postadress")
    acc = db.query(KpAccount).filter(KpAccount.email == email).one_or_none()
    if acc is not None and acc.customer_id != c.id:
        raise HTTPException(409, "Adressen har redan ett konto hos en annan kund")
    if acc is None:
        acc = KpAccount(customer_id=c.id, email=email, name=body.namn.strip(), contact_id=body.contact_id, created_by=user.id)
        db.add(acc)
        db.flush()
    acc.active = True
    token = _new_invite(db, acc)
    db.commit()
    return {"konto": _account_dict(db, acc), "lank": f"/kund/valkommen/{token}", "giltig_dagar": INVITE_DAYS}


@personal.post("/accounts/{aid}/invite")
def staff_reinvite(aid: str, db: Session = Depends(get_db), user: User = Depends(_writer)):
    acc = db.get(KpAccount, aid)
    if acc is None:
        raise HTTPException(404, "Kontot finns inte")
    token = _new_invite(db, acc)
    db.commit()
    return {"konto": _account_dict(db, acc), "lank": f"/kund/valkommen/{token}", "giltig_dagar": INVITE_DAYS}


@personal.patch("/accounts/{aid}")
def staff_account(aid: str, body: AccountPatch, db: Session = Depends(get_db), user: User = Depends(_writer)):
    acc = db.get(KpAccount, aid)
    if acc is None:
        raise HTTPException(404, "Kontot finns inte")
    acc.active = body.aktiv
    if not body.aktiv:
        for inv in db.query(KpInvite).filter(KpInvite.account_id == acc.id, KpInvite.used_at.is_(None)).all():
            inv.used_at = _now()
    db.commit()
    return _account_dict(db, acc)


@personal.post("/customers/{cid}/projects", status_code=201)
def staff_share(cid: str, body: ShareIn, db: Session = Depends(get_db), user: User = Depends(_writer)):
    c = _customer_or_404(db, cid)
    if body.project_id:
        pr = db.get(Project, body.project_id)
        if pr is None or ((user.role or "member") != "admin" and pr.owner_id != user.id):
            raise HTTPException(404, "Projektet finns inte")
    if body.deal_id:
        d = db.get(CrmDeal, body.deal_id)
        if d is None or d.customer_id != c.id:
            raise HTTPException(404, "Affären hör inte till kunden")
    p = KpProject(customer_id=c.id, project_id=body.project_id or None, deal_id=body.deal_id or None,
                  title=body.title.strip(), ort=body.ort.strip() or c.ort, created_by=user.id)
    db.add(p)
    db.flush()
    db.add(KpUpdate(kp_project_id=p.id, kind="fas", text="Projektet finns nu i kundportalen", author_name=_staff_name(user)))
    db.commit()
    return _project_dict(db, p, full=True)


@personal.patch("/projects/{kp_id}")
def staff_patch(kp_id: str, body: KpPatch, db: Session = Depends(get_db), user: User = Depends(_writer)):
    p = _kp_or_404(db, kp_id)
    if body.title is not None:
        p.title = body.title.strip()
    if body.ort is not None:
        p.ort = body.ort.strip()
    if body.phase is not None and body.phase != p.phase:
        p.phase = body.phase
        db.add(KpUpdate(kp_project_id=p.id, kind="fas", text=f"Projektet är nu i fasen {FASER[p.phase]}", author_name=_staff_name(user)))
    if body.progress is not None:
        p.progress = body.progress
    if body.next_step is not None:
        p.next_step = body.next_step.strip()
    if body.clear_eta:
        p.eta = None
    elif body.eta is not None:
        p.eta = body.eta
    if body.show_drawings is not None:
        p.show_drawings = body.show_drawings
    p.updated_at = _now()
    db.commit()
    return _project_dict(db, p, full=True)


@personal.get("/projects")
def staff_projects(db: Session = Depends(get_db), user: User = Depends(_staff)):
    """Alla projekt i kundportalen, för att välja vart en 3D-modell ska."""
    rows = db.query(KpProject, CrmCustomer).join(CrmCustomer, CrmCustomer.id == KpProject.customer_id) \
        .order_by(KpProject.updated_at.desc()).limit(500).all()
    return {"projekt": [{"id": p.id, "title": p.title, "kund": c.name, "modell": _model_dict(p)} for p, c in rows]}


def _glb_ok(head: bytes) -> bool:
    # binärt glTF 2.0: "glTF", version 2, och första biten är JSON
    return len(head) >= 20 and head[:4] == b"glTF" and int.from_bytes(head[4:8], "little") == 2 and head[16:20] == b"JSON"


@personal.post("/projects/{kp_id}/modell")
async def staff_model(kp_id: str, file: UploadFile = File(...), db: Session = Depends(get_db), user: User = Depends(_writer)):
    p = _kp_or_404(db, kp_id)
    head = await file.read(20)
    if not _glb_ok(head):
        raise HTTPException(422, "Filen är inte en 3D-modell i glTF-format (.glb)")
    import tempfile
    size = len(head)
    with tempfile.TemporaryFile() as tmp:
        tmp.write(head)
        while chunk := await file.read(1 << 20):
            size += len(chunk)
            if size > MODEL_MAX_BYTES:
                raise HTTPException(413, f"Modellen är större än {MODEL_MAX_BYTES // (1024 * 1024)} MB")
            tmp.write(chunk)
        tmp.seek(0)
        key = f"kundportal/{p.id}/modell.glb"
        storage.put(key, tmp)
    forsta = not p.model_key
    namn = (file.filename or "modell.glb").rsplit("/", 1)[-1][:255]
    p.model_key, p.model_name, p.model_bytes, p.model_at = key, namn, size, _now()
    p.updated_at = _now()
    db.add(KpUpdate(kp_project_id=p.id, kind="milstolpe",
                    text="Byggnaden finns nu i 3D i portalen" if forsta else "3D-modellen av byggnaden är uppdaterad",
                    author_name=_staff_name(user)))
    db.commit()
    return _project_dict(db, p, full=True)


@personal.delete("/projects/{kp_id}/modell")
def staff_model_delete(kp_id: str, db: Session = Depends(get_db), user: User = Depends(_writer)):
    p = _kp_or_404(db, kp_id)
    if p.model_key:
        storage.delete_prefix(f"kundportal/{p.id}")
    p.model_key, p.model_name, p.model_bytes, p.model_at = "", "", 0, None
    p.updated_at = _now()
    db.commit()
    return _project_dict(db, p, full=True)


@personal.delete("/projects/{kp_id}")
def staff_unshare(kp_id: str, db: Session = Depends(get_db), user: User = Depends(_writer)):
    p = _kp_or_404(db, kp_id)
    if p.model_key:
        storage.delete_prefix(f"kundportal/{p.id}")
    db.query(KpUpdate).filter(KpUpdate.kp_project_id == p.id).delete()
    db.delete(p)
    db.commit()
    return {"ok": True}


@personal.post("/projects/{kp_id}/updates", status_code=201)
def staff_update(kp_id: str, body: UpdateIn, db: Session = Depends(get_db), user: User = Depends(_writer)):
    p = _kp_or_404(db, kp_id)
    u = KpUpdate(kp_project_id=p.id, kind=body.kind, text=body.text.strip(), author_name=_staff_name(user))
    db.add(u)
    p.updated_at = _now()
    db.commit()
    return {"id": u.id}


@personal.post("/customers/{cid}/messages", status_code=201)
def staff_message(cid: str, body: MessageIn, db: Session = Depends(get_db), user: User = Depends(_writer)):
    c = _customer_or_404(db, cid)
    if body.kp_project_id:
        p = _kp_or_404(db, body.kp_project_id)
        if p.customer_id != c.id:
            raise HTTPException(404, "Projektet finns inte")
    m = KpMessage(customer_id=c.id, kp_project_id=body.kp_project_id, from_customer=False,
                  author_name=_staff_name(user), text=body.text.strip())
    db.add(m)
    for x in db.query(KpMessage).filter(KpMessage.customer_id == c.id, KpMessage.from_customer.is_(True),
                                        KpMessage.read_at.is_(None)).all():
        x.read_at = _now()
    db.commit()
    return {"id": m.id}
