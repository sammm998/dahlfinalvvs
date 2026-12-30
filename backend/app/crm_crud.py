"""CRM: lägga upp och ändra kunder, kontakter och uppgifter för hand.

Tidigare kunde en kund bara uppstå som sidoeffekt av att en affär fick ett kundnamn, och en
uppgift bara hänga på en affär. Säljaren behöver kunna lägga upp en kund innan det finns någon
affär, föra in kontaktpersonerna, och skriva egna uppgifter som inte hör till någon affär.

Reglerna ligger kvar i crm_service; den här filen är bara HTTP-ytan.
"""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session

from .auth import current_user
from .crm_api import _deal_dict, _visible_deals, forbid_read_only
from .crm_models import CrmContact, CrmCustomer, CrmDeal, CrmTask
from .db import User, get_db

router = APIRouter(prefix="/api/crm", tags=["crm"])


# ---------------------------------------------------------------- scheman
def _icke_tomt(v: str | None) -> str | None:
    """Ett namn av bara mellanslag är inget namn; det ger ett kundkort utan rubrik."""
    if v is None:
        return None
    v = v.strip()
    if not v:
        raise ValueError("Namnet kan inte vara tomt")
    return v


class CustomerIn(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    _rensa = field_validator("name")(_icke_tomt)
    org_no: str = Field(default="", max_length=32)
    motor_customer_id: str = Field(default="", max_length=64)


class CustomerPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    _rensa = field_validator("name")(_icke_tomt)
    org_no: str | None = Field(default=None, max_length=32)
    motor_customer_id: str | None = Field(default=None, max_length=64)


class ContactIn(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    _rensa = field_validator("name")(_icke_tomt)
    email: str = Field(default="", max_length=255)
    phone: str = Field(default="", max_length=64)
    role: str = Field(default="", max_length=128)


class ContactPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    _rensa = field_validator("name")(_icke_tomt)
    email: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=64)
    role: str | None = Field(default=None, max_length=128)


class TaskIn(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    _rensa = field_validator("title")(_icke_tomt)
    due_at: dt.datetime | None = None
    deal_id: str | None = None


def _customer_dict(db: Session, c: CrmCustomer, user: User) -> dict:
    contacts = db.query(CrmContact).filter(CrmContact.customer_id == c.id).order_by(CrmContact.name).all()
    deals = _visible_deals(db, user).filter(CrmDeal.customer_id == c.id).all()
    return {
        "id": c.id, "name": c.name, "org_no": c.org_no, "motor_customer_id": c.motor_customer_id,
        "contacts": [{"id": k.id, "name": k.name, "email": k.email, "phone": k.phone, "role": k.role}
                     for k in contacts],
        "affarer": len(deals),
        "offererat_sek": sum(d.value_sek for d in deals if d.stage not in ("Förfrågan", "Kalkyl pågår")),
        "vunnet_sek": sum(d.value_sek for d in deals if d.stage in ("Vunnen", "Delvis vunnen")),
        "deals": [_deal_dict(db, d) for d in deals],
    }


def _customer_or_404(db: Session, customer_id: str) -> CrmCustomer:
    c = db.get(CrmCustomer, customer_id)
    if c is None:
        raise HTTPException(status_code=404, detail="Kunden finns inte")
    return c


# ---------------------------------------------------------------- kunder
@router.post("/customers", status_code=201)
def create_customer(body: CustomerIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    namn = body.name.strip()
    # Samma namn två gånger ger två kundkort som delar affärer mellan sig; det vill ingen reda ut i efterhand.
    finns = db.query(CrmCustomer).filter(CrmCustomer.name == namn).one_or_none()
    if finns is not None:
        raise HTTPException(status_code=409, detail=f"Kunden {namn} finns redan")
    c = CrmCustomer(name=namn, org_no=body.org_no.strip(), motor_customer_id=body.motor_customer_id.strip())
    db.add(c)
    db.commit()
    return _customer_dict(db, c, user)


@router.get("/customers/{customer_id}")
def get_customer(customer_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    return _customer_dict(db, _customer_or_404(db, customer_id), user)


@router.patch("/customers/{customer_id}")
def patch_customer(customer_id: str, body: CustomerPatch,
                   db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    c = _customer_or_404(db, customer_id)
    if body.name is not None:
        namn = body.name.strip()
        krock = db.query(CrmCustomer).filter(CrmCustomer.name == namn, CrmCustomer.id != c.id).one_or_none()
        if krock is not None:
            raise HTTPException(status_code=409, detail=f"Kunden {namn} finns redan")
        c.name = namn
    if body.org_no is not None:
        c.org_no = body.org_no.strip()
    if body.motor_customer_id is not None:
        c.motor_customer_id = body.motor_customer_id.strip()
    db.commit()
    return _customer_dict(db, c, user)


# ---------------------------------------------------------------- kontakter
@router.post("/customers/{customer_id}/contacts", status_code=201)
def create_contact(customer_id: str, body: ContactIn,
                   db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    c = _customer_or_404(db, customer_id)
    k = CrmContact(customer_id=c.id, name=body.name.strip(), email=body.email.strip(),
                   phone=body.phone.strip(), role=body.role.strip())
    db.add(k)
    db.commit()
    return {"id": k.id, "name": k.name, "email": k.email, "phone": k.phone, "role": k.role}


@router.patch("/contacts/{contact_id}")
def patch_contact(contact_id: str, body: ContactPatch,
                  db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    k = db.get(CrmContact, contact_id)
    if k is None:
        raise HTTPException(status_code=404, detail="Kontakten finns inte")
    for falt in ("name", "email", "phone", "role"):
        v = getattr(body, falt)
        if v is not None:
            setattr(k, falt, v.strip())
    db.commit()
    return {"id": k.id, "name": k.name, "email": k.email, "phone": k.phone, "role": k.role}


@router.delete("/contacts/{contact_id}", status_code=204)
def delete_contact(contact_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    k = db.get(CrmContact, contact_id)
    if k is None:
        raise HTTPException(status_code=404, detail="Kontakten finns inte")
    db.delete(k)
    db.commit()


# ---------------------------------------------------------------- uppgifter
@router.post("/tasks", status_code=201)
def create_task(body: TaskIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    deal = None
    if body.deal_id:
        deal = _visible_deals(db, user).filter(CrmDeal.id == body.deal_id).one_or_none()
        if deal is None:
            raise HTTPException(status_code=404, detail="Affären finns inte")
    t = CrmTask(deal_id=deal.id if deal else None, owner_id=user.id,
                title=body.title.strip(), due_at=body.due_at)
    db.add(t)
    db.commit()
    return {"id": t.id, "title": t.title, "done": t.done, "deal_id": t.deal_id,
            "due_at": t.due_at.isoformat() if t.due_at else None}


@router.delete("/tasks/{task_id}", status_code=204)
def delete_task(task_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    t = db.get(CrmTask, task_id)
    if t is None:
        raise HTTPException(status_code=404, detail="Uppgiften finns inte")
    # Hör uppgiften till en affär gäller affärens synlighet; en egen uppgift är sin ägares.
    if t.deal_id:
        if _visible_deals(db, user).filter(CrmDeal.id == t.deal_id).one_or_none() is None:
            raise HTTPException(status_code=404, detail="Uppgiften finns inte")
    elif t.owner_id != user.id:
        raise HTTPException(status_code=404, detail="Uppgiften finns inte")
    db.delete(t)
    db.commit()
