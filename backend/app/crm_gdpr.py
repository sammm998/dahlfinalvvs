"""GDPR för CRM: export och radering per kontakt, samt rensning av händelser äldre än 24 månader (förslag enligt specen)."""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from .auth import current_admin, current_user
from .crm_models import (CrmAcceptance, CrmContact, CrmCustomer, CrmDeal, CrmEngagementEvent, CrmOfferVersion,
                         CrmShareLink, CrmViewSession)
from .db import User, _now, get_db

router = APIRouter(prefix="/api/crm", tags=["crm-gdpr"])
RETENTION_MONTHS = 24
REMOVED = "raderad"


def _contact_visible(db: Session, user: User, contact: CrmContact) -> bool:
    if (user.role or "member") == "admin":
        return True
    return db.query(CrmDeal).filter(CrmDeal.owner_id == user.id, CrmDeal.customer_id == contact.customer_id).first() is not None


def _get_contact(db: Session, user: User, contact_id: str) -> CrmContact:
    c = db.get(CrmContact, contact_id)
    if c is None or not _contact_visible(db, user, c):
        raise HTTPException(status_code=404, detail="Kontakten finns inte")
    return c


@router.get("/contacts/{contact_id}/export")
def export_contact(contact_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    c = _get_contact(db, user, contact_id)
    links = db.query(CrmShareLink).filter(CrmShareLink.contact_id == c.id).all()
    link_ids = [l.id for l in links]
    sessions = db.query(CrmViewSession).filter(CrmViewSession.share_link_id.in_(link_ids)).all() if link_ids else []
    events = db.query(CrmEngagementEvent).filter(CrmEngagementEvent.share_link_id.in_(link_ids)).all() if link_ids else []
    acc = db.query(CrmAcceptance).filter(CrmAcceptance.email == c.email).all() if c.email else []
    return {
        "kontakt": {"namn": c.name, "e_post": c.email, "telefon": c.phone, "roll": c.role},
        "lankar": [{"skapad": l.created_at.isoformat(), "giltig_till": l.expires_at.isoformat(), "aterkallad": l.revoked_at is not None} for l in links],
        "besok": [{"start": s.started_at.isoformat(), "mänskligt": s.human, "aktiv_ms": s.visible_ms} for s in sessions],
        "handelser": [{"typ": e.type, "tid": e.occurred_at.isoformat()} for e in events],
        "godkannanden": [{"namn": a.name, "tid": a.accepted_at.isoformat(), "total_sek": a.total_sek} for a in acc],
    }


@router.delete("/contacts/{contact_id}")
def delete_contact(contact_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    c = _get_contact(db, user, contact_id)
    # Länkar och händelser behålls för statistik men kopplas loss från personen.
    for link in db.query(CrmShareLink).filter(CrmShareLink.contact_id == c.id).all():
        link.contact_id = None
        link.recipient_name = REMOVED
        link.recipient_email = REMOVED
    # Godkännanden är bindande handlingar: personuppgifterna anonymiseras, inte raderas.
    for a in db.query(CrmAcceptance).filter(CrmAcceptance.email == c.email).all() if c.email else []:
        a.name = REMOVED
        a.title = ""
        a.email = REMOVED
    db.delete(c)
    db.commit()
    return {"raderad": True}


def purge_old_events(db: Session, now: dt.datetime | None = None) -> dict:
    """Tar bort händelser och besök äldre än 24 månader. Körs av admin-endpointen eller ett schemalagt jobb."""
    now = now or _now()
    cutoff = now - dt.timedelta(days=RETENTION_MONTHS * 30)
    ev = db.query(CrmEngagementEvent).filter(CrmEngagementEvent.occurred_at < cutoff).delete(synchronize_session=False)
    ses = db.query(CrmViewSession).filter(CrmViewSession.started_at < cutoff).delete(synchronize_session=False)
    db.commit()
    return {"handelser": ev, "besok": ses}


@router.post("/retention/run")
def run_retention(db: Session = Depends(get_db), _: User = Depends(current_admin)):
    return purge_old_events(db)
