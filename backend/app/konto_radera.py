"""Radera sitt eget konto: inloggningen, ens projekt med ritningar och läsningar, och det som bara är ens eget.

Det fanns inget sätt att ta bort ett konto, inte ens för en administratör, och ett provkonto eller en person som
begär att bli raderad (GDPR) blev kvar för alltid. Här tar kontot bort sig självt, bekräftat med lösenordet.

Tre sorters rader pekar på en användare:

* **Ens eget** (projekt, ritningar, CAD-blad, inställningar, utbildningens framsteg och certifikat): tas bort.
* **Bokföring och spårbarhet** (kreditreskontran, händelseloggen, vem som senast ändrade en text): raden står kvar
  men pekar inte längre på någon, så att budgeten och historiken fortfarande går ihop.
* **Arbete som andra använder** (CRM-affärer, leads, uppgifter, KAM, chatt, offerter, kundportalen): då raderas
  ingenting. En administratör får först flytta det till någon annan, annars försvinner en kollegas underlag.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from .auth import current_user, verify_password
from .db import Base, Project, User, get_db

router = APIRouter(prefix="/api/me", tags=["konto"])

# Arbete som andra i företaget använder: står det något här stoppas raderingen.
DELAT = {
    "crm_deals": "owner_id", "crm_quotas": "owner_id", "crm_leads": "owner_id", "crm_tasks": "owner_id",
    "crm_uploads": "owner_id", "crm_activities": "owner_id", "crm_notes": "author_id",
    "kam_cases": "created_by", "kam_negotiations": "created_by",
    "chat_channels": "created_by", "chat_messages": "author_id", "chat_members": "member_id",
    "offers": "created_by", "hanger_sets": "created_by", "requirements": "created_by",
    "kp_accounts": "created_by", "kp_projects": "created_by",
}
# Bokföring och spårbarhet: raden står kvar utan namn.
SLAPP = {"credit_entries": "user_id", "events": "user_id", "key_figures": "user_id",
         "content": "updated_by", "service_settings": "updated_by", "cad_revisions": "user_id"}
# Den gemensamma AI-budgeten räknas ur api_spend: raderna rörs inte (de har ingen nyckel till kontot).
ORORT = {"api_spend"}


class Radera(BaseModel):
    losenord: str


def _kolumner() -> list[tuple]:
    """Varje kolumn som pekar på användaren, barn före föräldrar."""
    out = []
    for t in reversed(Base.metadata.sorted_tables):
        if t.name in ORORT or t.name == "users":
            continue
        for c in t.columns:
            if any(fk.column.table.name == "users" for fk in c.foreign_keys) or (
                    c.name == DELAT.get(t.name) or c.name == SLAPP.get(t.name)):
                out.append((t, c))
    return out


def hinder(db: Session, user: User) -> list[str]:
    """Det som stoppar raderingen: delat arbete, eller att kontot är den sista administratören."""
    out = []
    tabeller = {t.name: t for t in Base.metadata.sorted_tables}
    for namn, kol in DELAT.items():
        t = tabeller.get(namn)
        if t is None or kol not in t.c:
            continue
        n = db.execute(select(func.count()).select_from(t).where(t.c[kol] == user.id)).scalar() or 0
        if n:
            out.append(f"{namn} ({n})")
    if user.role == "admin":
        andra = db.query(func.count(User.id)).filter(User.role == "admin", User.id != user.id).scalar() or 0
        if not andra:
            out.append("kontot är den enda administratören")
    return out


def radera(db: Session, user: User) -> dict:
    from .main import delete_project
    projekt = db.query(Project).filter(Project.owner_id == user.id).all()
    for p in projekt:
        delete_project(p.id, user=user, db=db)
    borttaget, slappt = 0, 0
    for t, c in _kolumner():
        if t.name in SLAPP and c.nullable:
            slappt += db.execute(update(t).where(c == user.id).values({c.name: None})).rowcount or 0
        elif t.name not in DELAT:
            borttaget += db.execute(delete(t).where(c == user.id)).rowcount or 0
    db.delete(user)
    db.commit()
    return {"ok": True, "projekt": len(projekt), "rader_borttagna": borttaget, "rader_utan_namn": slappt}


@router.post("/radera")
def radera_mitt_konto(body: Radera, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Radera det inloggade kontot. Lösenordet bekräftar; delat arbete måste flyttas först."""
    if not verify_password(body.losenord or "", user.password_hash):
        raise HTTPException(403, "Fel lösenord")
    h = hinder(db, user)
    if h:
        raise HTTPException(409, "Kontot kan inte raderas än: " + ", ".join(h)
                            + ". Be en administratör flytta det till någon annan först.")
    return radera(db, user)
