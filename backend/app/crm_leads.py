"""Lead: ärendet innan det är en affär, och omvandlingen till affär.

Skilt från pipelinen med flit. Allt som hör av sig är inte en affär, och räknas allt med
blir prognosen värdelös. Ett lead kvalificeras först; när det bär omvandlas det till kund
plus affär i ett steg, och leadet pekar därefter på affären så spåret finns kvar.

Poängen räknas av crm_sales.lead_score ur hur komplett och hur stort ärendet är.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session

from . import crm_sales as sales
from . import crm_service as svc
from .auth import current_user
from .crm_api import _deal_dict, forbid_read_only
from .crm_models import CrmContact, CrmDeal, CrmLead
from .db import User, _now, get_db

router = APIRouter(prefix="/api/crm", tags=["crm"])

KALLOR = ("rekommendation", "webb", "kall", "mässa")
STATUS = ("ny", "kontaktad", "kvalificerad", "omvandlad", "avfärd")
# Ett omvandlat eller avfärdat lead är avgjort och ska inte ändras tillbaka.
KLARA = ("omvandlad", "avfärd")


class LeadIn(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    company: str = Field(default="", max_length=255)
    email: str = Field(default="", max_length=255)
    phone: str = Field(default="", max_length=64)
    source: str = "kall"
    scope: str = Field(default="", max_length=64)
    value_hint_sek: int = Field(default=0, ge=0)
    note: str = ""

    @field_validator("name")
    @classmethod
    def _namn(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("Leadet måste ha ett namn")
        return v


class LeadPatch(BaseModel):
    name: str | None = None
    company: str | None = None
    email: str | None = None
    phone: str | None = None
    source: str | None = None
    scope: str | None = None
    value_hint_sek: int | None = Field(default=None, ge=0)
    status: str | None = None
    note: str | None = None


class OmvandlaIn(BaseModel):
    titel: str = Field(default="", max_length=255)
    varde_sek: int | None = Field(default=None, ge=0)


def _poang(lead: CrmLead) -> int:
    return sales.lead_score(has_email=bool(lead.email), has_phone=bool(lead.phone),
                            scope_known=bool(lead.scope), value_hint_sek=lead.value_hint_sek or 0,
                            source=lead.source)


def _dict(lead: CrmLead) -> dict:
    return {"id": lead.id, "namn": lead.name, "foretag": lead.company, "epost": lead.email,
            "telefon": lead.phone, "kalla": lead.source, "omfattning": lead.scope,
            "varde_sek": lead.value_hint_sek, "status": lead.status, "poang": lead.score,
            "anteckning": lead.note, "deal_id": lead.deal_id,
            "skapad": lead.created_at.isoformat()}


def _mitt(db: Session, user: User, lead_id: str) -> CrmLead:
    lead = db.get(CrmLead, lead_id)
    if lead is None or lead.owner_id != user.id:
        raise HTTPException(status_code=404, detail="Leadet finns inte")
    return lead


@router.get("/leads")
def lista(status: str | None = None, db: Session = Depends(get_db), user: User = Depends(current_user)):
    q = db.query(CrmLead).filter(CrmLead.owner_id == user.id)
    if status:
        q = q.filter(CrmLead.status == status)
    rader = sorted(q.all(), key=lambda x: (-x.score, x.created_at))
    return [_dict(x) for x in rader]


@router.post("/leads", status_code=201)
def skapa(body: LeadIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    if body.source not in KALLOR:
        raise HTTPException(status_code=422, detail=f"Källan måste vara en av: {', '.join(KALLOR)}")
    lead = CrmLead(owner_id=user.id, name=body.name, company=body.company.strip(),
                   email=body.email.strip(), phone=body.phone.strip(), source=body.source,
                   scope=body.scope.strip(), value_hint_sek=body.value_hint_sek, note=body.note.strip())
    lead.score = _poang(lead)
    db.add(lead)
    db.commit()
    return _dict(lead)


@router.patch("/leads/{lead_id}")
def andra(lead_id: str, body: LeadPatch, db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    lead = _mitt(db, user, lead_id)
    if lead.status in KLARA:
        raise HTTPException(status_code=409, detail=f"Leadet är {lead.status} och ändras inte längre")
    if body.source is not None and body.source not in KALLOR:
        raise HTTPException(status_code=422, detail=f"Källan måste vara en av: {', '.join(KALLOR)}")
    if body.status is not None:
        if body.status not in STATUS:
            raise HTTPException(status_code=422, detail=f"Statusen måste vara en av: {', '.join(STATUS)}")
        if body.status == "omvandlad":
            raise HTTPException(status_code=422, detail="Omvandling sker med /leads/{id}/omvandla")
    for falt, kolumn in (("name", "name"), ("company", "company"), ("email", "email"),
                         ("phone", "phone"), ("source", "source"), ("scope", "scope"),
                         ("status", "status"), ("note", "note")):
        v = getattr(body, falt)
        if v is not None:
            setattr(lead, kolumn, v.strip() if isinstance(v, str) else v)
    if body.value_hint_sek is not None:
        lead.value_hint_sek = body.value_hint_sek
    lead.score = _poang(lead)
    lead.updated_at = _now()
    db.commit()
    return _dict(lead)


@router.post("/leads/{lead_id}/omvandla", status_code=201)
def omvandla(lead_id: str, body: OmvandlaIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Lead → kund + affär i ett steg. Kontaktuppgifterna följer med som kontaktperson."""
    forbid_read_only(user)
    lead = _mitt(db, user, lead_id)
    if lead.status in KLARA:
        raise HTTPException(status_code=409, detail=f"Leadet är redan {lead.status}")

    kundnamn = lead.company.strip() or lead.name
    cust = svc.ensure_customer(db, kundnamn)
    # Kontaktpersonen skapas bara om den inte redan står hos kunden.
    if lead.name:
        finns = (db.query(CrmContact)
                 .filter(CrmContact.customer_id == cust.id, CrmContact.name == lead.name).first())
        if finns is None:
            db.add(CrmContact(customer_id=cust.id, name=lead.name, email=lead.email, phone=lead.phone))

    deal = CrmDeal(owner_id=user.id, customer_id=cust.id,
                   title=(body.titel.strip() or f"{kundnamn} – {lead.scope or 'förfrågan'}"),
                   scope=lead.scope,
                   value_sek=body.varde_sek if body.varde_sek is not None else lead.value_hint_sek,
                   stage="Förfrågan", probability=svc.PROBABILITY["Förfrågan"])
    db.add(deal)
    db.flush()
    svc.log_event(db, deal, "event", f"Omvandlad från lead ({lead.source}, {lead.score} poäng)",
                  actor=user.email)

    lead.status = "omvandlad"
    lead.deal_id = deal.id
    lead.updated_at = _now()
    db.commit()
    return {"lead": _dict(lead), "affar": _deal_dict(db, deal), "kund_id": cust.id}


@router.delete("/leads/{lead_id}", status_code=204)
def ta_bort(lead_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    lead = _mitt(db, user, lead_id)
    if lead.status == "omvandlad":
        raise HTTPException(status_code=409, detail="Ett omvandlat lead är spåret till affären och tas inte bort")
    db.delete(lead)
    db.commit()
