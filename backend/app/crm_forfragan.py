"""Förfrågan in, tilldelning och mottagning (Dahls steg 1, 12 och 13).

Tre steg som ser enkla ut och som nästan alltid är där det läcker.

  in            förfrågan kommer utifrån, från webbformuläret eller lagd för hand. Den är
                obehandlad post och hamnar inte i pipelinen: en förfrågan kan vara skräp,
                dubblett eller fel bransch, och en prognos som räknar med allt som hört av sig
                är ingen prognos.
  tilldela      någon får den på sitt bord. Säljchef och administratör tilldelar vem som helst;
                en säljare får ta en otilldelad själv, men inte ta någon annans.
  ta emot       den tilldelade kvitterar. Det är hela poängen med steget: utan kvittens vet
                ingen om förfrågan ligger och väntar på en person som inte sett den. Därför
                räknas timmarna sedan tilldelningen, och de som inte kvitterats märks ut.

Den publika vägen in är oautentiserad och behandlas därefter: fälten är hårt begränsade, svaret
säger bara att förfrågan tagits emot, och ingenting ur databasen läcker tillbaka.
"""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session

from . import crm_service as svc
from .auth import current_user
from .crm_api import _owner_user, forbid_read_only, role_of
from .crm_models import CrmDeal, CrmInquiry, CrmLead
from .db import User, get_db

router = APIRouter(prefix="/api/crm", tags=["crm-forfragan"])
public = APIRouter(prefix="/api/public", tags=["crm-forfragan-public"])

STATUS = ("ny", "tilldelad", "mottagen", "omvandlad", "avfard")
KALLOR = ("webb", "telefon", "mejl", "mässa", "rekommendation")
FORDELARE = ("säljchef", "admin")

# Efter så här många timmar utan kvittens räknas en tilldelning som obesvarad. En arbetsdag:
# ligger den längre har den hunnit bli nästa dags problem utan att någon sagt till.
KVITTENSGRANS_TIMMAR = 8


def _nu() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def _tz(d: dt.datetime | None) -> dt.datetime | None:
    """Tider ur SQLite kommer tillbaka utan tidszon; utan det går de inte att subtrahera."""
    if d is None:
        return None
    return d if d.tzinfo else d.replace(tzinfo=dt.timezone.utc)


class ForfraganIn(BaseModel):
    namn: str = Field(min_length=2, max_length=255)
    foretag: str = Field(default="", max_length=255)
    epost: str = Field(default="", max_length=255)
    telefon: str = Field(default="", max_length=64)
    ort: str = Field(default="", max_length=120)
    omfattning: str = Field(default="", max_length=2000)
    onskad_start: dt.date | None = None
    varde_hint_sek: int = Field(default=0, ge=0, le=10_000_000_000)
    projekt: str = Field(default="", max_length=255)          # 02.01
    svarsdatum: dt.date | None = None                         # 02.01
    kalla: str = Field(default="webb", max_length=32)

    @field_validator("kalla")
    @classmethod
    def _kalla(cls, v):
        if v not in KALLOR:
            raise ValueError(f"källan ska vara en av: {', '.join(KALLOR)}")
        return v

    @field_validator("namn", "foretag", "ort")
    @classmethod
    def _rent(cls, v):
        v = " ".join(str(v).split())
        if "<" in v or ">" in v:
            raise ValueError("fältet får inte innehålla < eller >")
        return v

    @field_validator("epost")
    @classmethod
    def _epost(cls, v):
        v = v.strip()
        if v and ("@" not in v or " " in v):
            raise ValueError("ogiltig e-postadress")
        return v


@public.post("/forfragan", status_code=201)
def ta_emot_publik(body: ForfraganIn, db: Session = Depends(get_db)) -> dict:
    """Webbformulärets väg in. Oautentiserad, så svaret säger bara att den kommit fram."""
    if not body.epost and not body.telefon:
        raise HTTPException(422, "Ange e-post eller telefon, annars går du inte att nå")
    f = CrmInquiry(**body.model_dump())
    db.add(f)
    db.commit()
    return {"mottagen": True,
            "besked": "Tack, förfrågan har kommit fram. En säljare hör av sig."}


@router.post("/forfragningar", status_code=201)
def lagg_in(body: ForfraganIn, db: Session = Depends(get_db),
            user: User = Depends(current_user)) -> dict:
    """Lagd för hand, till exempel efter ett telefonsamtal."""
    forbid_read_only(user)
    f = CrmInquiry(**body.model_dump())
    db.add(f)
    db.commit()
    return _dict(db, f)


@router.get("/forfragningar")
def lista(status: str = "", db: Session = Depends(get_db),
          user: User = Depends(current_user)) -> dict:
    q = db.query(CrmInquiry)
    # 01.23: säljaren ser sina egna och de otilldelade (inkorgen); fördelare och läsare ser alla
    if role_of(user) not in (*FORDELARE, "kalkylator"):
        q = q.filter((CrmInquiry.tilldelad_id == user.id) | (CrmInquiry.tilldelad_id == ""))
    if status:
        if status not in STATUS:
            raise HTTPException(422, f"okänd status: {status}")
        q = q.filter(CrmInquiry.status == status)
    rader = q.order_by(CrmInquiry.created_at.desc()).all()
    ut = [_dict(db, f) for f in rader]
    return {
        "poster": ut,
        "otilldelade": sum(1 for f in ut if f["status"] == "ny"),
        "okvitterade": sum(1 for f in ut if f["ej_kvitterad"]),
        "mina": sum(1 for f in ut if f["tilldelad_id"] == user.id),
        "kvittensgrans_timmar": KVITTENSGRANS_TIMMAR,
    }


class TilldelaIn(BaseModel):
    user_id: str = Field(default="", max_length=32)     # tomt = ta den själv


@router.post("/forfragningar/{fid}/tilldela")
def tilldela(fid: str, body: TilldelaIn | None = None, db: Session = Depends(get_db),
             user: User = Depends(current_user)) -> dict:
    forbid_read_only(user)
    f = _hamta(db, fid)
    if f.status in ("omvandlad", "avfard"):
        raise HTTPException(409, f"Förfrågan är {f.status} och tilldelas inte om")

    till = (body.user_id if body else "") or user.id
    if till != user.id and role_of(user) not in FORDELARE:
        raise HTTPException(403, "Bara säljchef eller administratör fördelar till någon annan")
    if f.tilldelad_id and f.tilldelad_id != user.id and role_of(user) not in FORDELARE:
        raise HTTPException(403, "Förfrågan ligger redan hos någon annan")
    if not db.get(User, till):
        raise HTTPException(404, "Användaren finns inte")

    byte = bool(f.tilldelad_id) and f.tilldelad_id != till
    f.tilldelad_id = till
    f.tilldelad_av = user.email
    f.tilldelad_at = _nu()
    # Byter förfrågan händer måste den kvitteras på nytt; den nya personen har inte sett den.
    f.mottagen_at = None if byte or f.status != "mottagen" else f.mottagen_at
    f.status = "tilldelad" if f.mottagen_at is None else "mottagen"
    db.commit()
    return _dict(db, f)


@router.post("/forfragningar/{fid}/ta-emot")
def ta_emot(fid: str, db: Session = Depends(get_db), user: User = Depends(current_user)) -> dict:
    """Kvittensen. Bara den som fått förfrågan kan kvittera den - inte någon annan åt hen."""
    forbid_read_only(user)
    f = _hamta(db, fid)
    if not f.tilldelad_id:
        raise HTTPException(409, "Förfrågan är inte tilldelad någon")
    if f.tilldelad_id != user.id:
        raise HTTPException(403, "Bara den som förfrågan ligger hos kan ta emot den")
    if f.mottagen_at:
        raise HTTPException(409, "Förfrågan är redan mottagen")
    f.mottagen_at = _nu()
    f.status = "mottagen"
    db.commit()
    return _dict(db, f)


class AvfardIn(BaseModel):
    skal: str = Field(min_length=2, max_length=500)


@router.post("/forfragningar/{fid}/avfard")
def avfard(fid: str, body: AvfardIn, db: Session = Depends(get_db),
           user: User = Depends(current_user)) -> dict:
    forbid_read_only(user)
    f = _hamta(db, fid)
    if f.status == "omvandlad":
        raise HTTPException(409, "Förfrågan är redan omvandlad")
    f.status = "avfard"
    f.avfard_skal = body.skal.strip()
    db.commit()
    return _dict(db, f)


class OmvandlaIn(BaseModel):
    till: str = Field(default="lead")        # lead | affar
    titel: str = Field(default="", max_length=255)
    varde_sek: int = Field(default=0, ge=0)

    @field_validator("till")
    @classmethod
    def _till(cls, v):
        if v not in ("lead", "affar"):
            raise ValueError("till ska vara lead eller affar")
        return v


@router.post("/forfragningar/{fid}/omvandla", status_code=201)
def omvandla(fid: str, body: OmvandlaIn, db: Session = Depends(get_db),
             user: User = Depends(current_user)) -> dict:
    """Först när förfrågan är kvitterad får den bli lead eller affär.

    Annars kan den glida in i pipelinen utan att någon tagit ansvar för den, och då är både
    kvittensen och prognosen värdelösa.
    """
    forbid_read_only(user)
    f = _hamta(db, fid)
    if f.status == "omvandlad":
        raise HTTPException(409, "Förfrågan är redan omvandlad")
    if not f.mottagen_at:
        raise HTTPException(409, "Ta emot förfrågan först - annars vet ingen vems den är")

    agare = f.tilldelad_id or user.id
    if body.till == "lead":
        ny = CrmLead(owner_id=agare, name=f.namn, company=f.foretag, email=f.epost,
                     phone=f.telefon, source=f.kalla if f.kalla in ("webb", "rekommendation") else "kall",
                     scope=(f.omfattning or "")[:64], value_hint_sek=f.varde_hint_sek or body.varde_sek)
        db.add(ny)
        db.flush()
        f.lead_id = ny.id
    else:
        cust = svc.ensure_customer(db, f.foretag or f.namn)
        ny = CrmDeal(owner_id=agare, customer_id=cust.id if cust else None,
                     title=body.titel.strip() or f.omfattning[:60] or f.namn,
                     scope=(f.omfattning or "")[:64],
                     value_sek=body.varde_sek or f.varde_hint_sek,
                     heat="varm", stage="Förfrågan", probability=svc.PROBABILITY["Förfrågan"],
                     svarsdatum=f.svarsdatum)
        db.add(ny)
        db.flush()
        f.deal_id = ny.id
        svc.log_event(db, ny, "event", f"Skapad ur förfrågan från {f.namn}",
                      actor=_owner_user(db, user))
    f.status = "omvandlad"
    db.commit()
    return {**_dict(db, f), "skapad_id": ny.id, "typ": body.till}


def _hamta(db: Session, fid: str) -> CrmInquiry:
    f = db.get(CrmInquiry, fid)
    if not f:
        raise HTTPException(404, "Förfrågan finns inte")
    return f


def _dict(db: Session, f: CrmInquiry) -> dict:
    tilldelad = db.get(User, f.tilldelad_id) if f.tilldelad_id else None
    vantat = None
    if f.tilldelad_at and not f.mottagen_at:
        vantat = round((_nu() - _tz(f.tilldelad_at)).total_seconds() / 3600, 1)
    return {
        "id": f.id, "namn": f.namn, "foretag": f.foretag, "epost": f.epost, "telefon": f.telefon,
        "ort": f.ort, "omfattning": f.omfattning, "projekt": f.projekt,
        "svarsdatum": f.svarsdatum.isoformat() if f.svarsdatum else None,
        "onskad_start": f.onskad_start.isoformat() if f.onskad_start else None,
        "varde_hint_sek": f.varde_hint_sek, "kalla": f.kalla, "status": f.status,
        "tilldelad_id": f.tilldelad_id,
        "tilldelad_namn": (tilldelad.name or tilldelad.email) if tilldelad else "",
        "tilldelad_av": f.tilldelad_av,
        "tilldelad_at": _tz(f.tilldelad_at).isoformat() if f.tilldelad_at else None,
        "mottagen_at": _tz(f.mottagen_at).isoformat() if f.mottagen_at else None,
        "vantat_timmar": vantat,
        "ej_kvitterad": bool(vantat is not None and vantat >= KVITTENSGRANS_TIMMAR),
        "avfard_skal": f.avfard_skal, "lead_id": f.lead_id, "deal_id": f.deal_id,
        "created_at": _tz(f.created_at).isoformat() if f.created_at else None,
    }
