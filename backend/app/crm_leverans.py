"""Kundanpassad logistik och leveransuppdelning (Dahls steg 19 och 20).

En order går sällan ut i ett stycke. Rören ska fram när schaktet är rivet, grodorna när plattan
gjuts, och radiatorerna först när huset är tätt. Det här är modulen som delar upp offerten i
etapper och håller reda på vad som är planerat och vad som inte är det.

Två saker bär funktionen:

* **Kundens stående önskemål.** Vart leveransen går, när den får komma, hur den lossas och märks,
  och hur lång varseltid som behövs. En etapp ärver det och kan avvika - men då syns avvikelsen,
  i stället för att varje leverans börjar från ingenting och någon glömmer bakgavellyften.

* **Det som inte är planerat.** Summan av etapperna jämförs alltid med vad som är sålt, och
  skillnaden redovisas. En leveransplan som ser komplett ut men saknar en tredjedel av materialet
  är farligare än ingen plan alls, så orestat räknas ut och visas, aldrig antas vara noll.

Bara positioner som är valda får planeras. Det som kunden inte köpt ska inte heller levereras,
och beställningsunderlaget byggs av samma urval.
"""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session

from . import crm_service as svc
from .auth import current_user
from .crm_api import _deal_or_404, _owner_user, forbid_read_only
from .crm_models import (CrmCustomer, CrmDeal, CrmDelivery, CrmDeliveryCost, CrmDeliveryLine, CrmLogistics,
                         CrmOfferLine, CrmOfferVersion)
from .db import User, get_db

router = APIRouter(prefix="/api/crm", tags=["crm-leverans"])

LOSSNING = ("bakgavellyft", "truck", "kran", "lossas av mottagaren")
MARKNING = ("ingen", "per våning", "per zon", "per lägenhet", "per position")
STATUS = ("planerad", "bekraftad", "levererad", "installd")
VECKODAGAR = ("måndag", "tisdag", "onsdag", "torsdag", "fredag", "lördag", "söndag")


# --------------------------------------------------------------- kundens önskemål
class LogistikIn(BaseModel):
    adress: str = Field(default="", max_length=500)
    mottagare: str = Field(default="", max_length=255)
    telefon: str = Field(default="", max_length=64)
    veckodagar: list[int] = []
    tid_fran: str = Field(default="", max_length=5)
    tid_till: str = Field(default="", max_length=5)
    varseltid_dagar: int = Field(default=0, ge=0, le=365)
    lossning: list[str] = []
    markning: str = Field(default="", max_length=32)
    anvisning: str = Field(default="", max_length=2000)

    @field_validator("veckodagar")
    @classmethod
    def _dagar(cls, v):
        if any(d < 0 or d > 6 for d in v):
            raise ValueError("veckodagar anges som 0 för måndag till 6 för söndag")
        return sorted(set(v))

    @field_validator("lossning")
    @classmethod
    def _lossning(cls, v):
        okand = [x for x in v if x not in LOSSNING]
        if okand:
            raise ValueError(f"okänd lossning: {', '.join(okand)}")
        return v

    @field_validator("markning")
    @classmethod
    def _markning(cls, v):
        if v and v not in MARKNING:
            raise ValueError(f"märkningen ska vara en av: {', '.join(MARKNING)}")
        return v


def _logistik_dict(lg: CrmLogistics | None) -> dict:
    if not lg:
        return {}
    return {"adress": lg.adress, "mottagare": lg.mottagare, "telefon": lg.telefon,
            "veckodagar": lg.veckodagar or [], "tid_fran": lg.tid_fran, "tid_till": lg.tid_till,
            "varseltid_dagar": lg.varseltid_dagar, "lossning": lg.lossning or [],
            "markning": lg.markning, "anvisning": lg.anvisning}


@router.get("/customers/{customer_id}/logistik")
def las_logistik(customer_id: str, db: Session = Depends(get_db),
                 user: User = Depends(current_user)) -> dict:
    if not db.get(CrmCustomer, customer_id):
        raise HTTPException(404, "Kunden finns inte")
    lg = db.query(CrmLogistics).filter(CrmLogistics.customer_id == customer_id).first()
    return {"logistik": _logistik_dict(lg), "satt": bool(lg),
            "val": {"lossning": list(LOSSNING), "markning": list(MARKNING),
                    "veckodagar": list(VECKODAGAR)}}


@router.put("/customers/{customer_id}/logistik")
def spara_logistik(customer_id: str, body: LogistikIn, db: Session = Depends(get_db),
                   user: User = Depends(current_user)) -> dict:
    forbid_read_only(user)
    if not db.get(CrmCustomer, customer_id):
        raise HTTPException(404, "Kunden finns inte")
    lg = db.query(CrmLogistics).filter(CrmLogistics.customer_id == customer_id).first()
    if not lg:
        lg = CrmLogistics(customer_id=customer_id)
        db.add(lg)
    for k, v in body.model_dump().items():
        setattr(lg, k, v)
    lg.uppdaterad_at = dt.datetime.now(dt.timezone.utc)
    db.commit()
    return {"logistik": _logistik_dict(lg), "satt": True}


def _kundlogistik(db: Session, deal: CrmDeal) -> CrmLogistics | None:
    if not deal.customer_id:
        return None
    return db.query(CrmLogistics).filter(CrmLogistics.customer_id == deal.customer_id).first()


# --------------------------------------------------------------- uppdelningen
def _salda(db: Session, version_id: str) -> list[CrmOfferLine]:
    """Positionerna som faktiskt ska levereras: de valda, och inte de förlorade."""
    return [r for r in db.query(CrmOfferLine).filter(CrmOfferLine.version_id == version_id).all()
            if r.vald and r.status != "forlorad"]


def _planerat(db: Session, version_id: str) -> dict[str, float]:
    """Hur mycket av varje position som redan ligger i en etapp."""
    etapper = db.query(CrmDelivery).filter(CrmDelivery.version_id == version_id).all()
    ids = [e.id for e in etapper if e.status != "installd"]
    if not ids:
        return {}
    ut: dict[str, float] = {}
    for rad in db.query(CrmDeliveryLine).filter(CrmDeliveryLine.delivery_id.in_(ids)).all():
        ut[rad.line_id] = ut.get(rad.line_id, 0.0) + rad.antal
    return ut


def _avvikelser(lg: CrmLogistics | None, datum: dt.date | None, idag: dt.date | None = None) -> list[str]:
    """Vad som skaver mot kundens stående önskemål. Varningar, inte hinder - en kund kan säga ja
    till en avvikelse, men då ska den ha sagts högt."""
    if not lg or not datum:
        return []
    idag = idag or dt.date.today()
    ut = []
    if lg.veckodagar and datum.weekday() not in lg.veckodagar:
        tillatna = ", ".join(VECKODAGAR[d] for d in lg.veckodagar)
        ut.append(f"{VECKODAGAR[datum.weekday()]} är inte en av kundens mottagningsdagar ({tillatna})")
    if lg.varseltid_dagar:
        dagar = (datum - idag).days
        if dagar < lg.varseltid_dagar:
            ut.append(f"{dagar} dagars varsel, kunden vill ha {lg.varseltid_dagar}")
    return ut


def _ant(r: CrmOfferLine) -> float:
    """Beställt antal: säljarens ändring (08.06) om den finns, annars det offererade."""
    return r.antal if r.antal_bestalld is None else r.antal_bestalld


class RadIn(BaseModel):
    line_id: str = Field(max_length=32)
    antal: float = Field(gt=0)


class LeveransIn(BaseModel):
    namn: str = Field(default="", max_length=255)
    datum: dt.date | None = None
    adress: str = Field(default="", max_length=500)
    mottagare: str = Field(default="", max_length=255)
    markning: str = Field(default="", max_length=32)
    anvisning: str = Field(default="", max_length=2000)
    rader: list[RadIn] = []

    @field_validator("markning")
    @classmethod
    def _m(cls, v):
        if v and v not in MARKNING:
            raise ValueError(f"märkningen ska vara en av: {', '.join(MARKNING)}")
        return v


def _version(db: Session, user: User, version_id: str) -> tuple[CrmOfferVersion, CrmDeal]:
    v = db.get(CrmOfferVersion, version_id)
    if not v:
        raise HTTPException(404, "Offertversionen finns inte")
    return v, _deal_or_404(db, user, v.deal_id)


@router.get("/offers/{version_id}/leveranser")
def lista(version_id: str, db: Session = Depends(get_db),
          user: User = Depends(current_user)) -> dict:
    v, deal = _version(db, user, version_id)
    lg = _kundlogistik(db, deal)
    salda = {r.id: r for r in _salda(db, v.id)}
    planerat = _planerat(db, v.id)

    etapper = (db.query(CrmDelivery).filter(CrmDelivery.version_id == v.id)
               .order_by(CrmDelivery.nummer).all())
    ut = []
    for e in etapper:
        rader = db.query(CrmDeliveryLine).filter(CrmDeliveryLine.delivery_id == e.id).all()
        ed = _dict(e, rader, salda, lg)
        kost = db.query(CrmDeliveryCost).filter(CrmDeliveryCost.delivery_id == e.id).all()
        ed["kostnader"] = [{"id": k.id, "typ": k.typ, "beskrivning": k.beskrivning, "belopp_sek": k.belopp_sek}
                           for k in kost]
        ut.append(ed)

    orestat = []
    for r in salda.values():
        kvar = round(_ant(r) - planerat.get(r.id, 0.0), 4)
        if kvar > 0:
            orestat.append({"line_id": r.id, "pos": r.pos, "beskrivning": r.beskrivning,
                            "kvar": kvar, "enhet": r.enhet, "av": _ant(r)})
    return {
        "leveranser": ut,
        "logistik": _logistik_dict(lg),
        "orestat": orestat,
        "allt_planerat": not orestat and bool(salda),
        "sålda_poster": len(salda),
    }


@router.post("/offers/{version_id}/leveranser", status_code=201)
def skapa(version_id: str, body: LeveransIn, db: Session = Depends(get_db),
          user: User = Depends(current_user)) -> dict:
    forbid_read_only(user)
    v, deal = _version(db, user, version_id)
    salda = {r.id: r for r in _salda(db, v.id)}
    if not salda:
        raise HTTPException(409, "Inga valda positioner att leverera - kryssa i dem först")

    planerat = _planerat(db, v.id)
    for r in body.rader:
        pos = salda.get(r.line_id)
        if not pos:
            raise HTTPException(422, f"Positionen {r.line_id} är inte vald på den här offerten")
        kvar = round(_ant(pos) - planerat.get(r.line_id, 0.0), 4)
        if r.antal > kvar + 1e-9:
            raise HTTPException(422, f"Position {pos.pos}: {r.antal} {pos.enhet} går inte att "
                                     f"planera, bara {kvar} {pos.enhet} är kvar av {_ant(pos)}")

    nummer = (db.query(CrmDelivery).filter(CrmDelivery.version_id == v.id).count()) + 1
    e = CrmDelivery(version_id=v.id, deal_id=v.deal_id, nummer=nummer,
                    namn=body.namn.strip() or f"Leverans {nummer}", datum=body.datum,
                    adress=body.adress.strip(), mottagare=body.mottagare.strip(),
                    markning=body.markning, anvisning=body.anvisning.strip())
    db.add(e)
    db.flush()
    for r in body.rader:
        db.add(CrmDeliveryLine(delivery_id=e.id, line_id=r.line_id, antal=r.antal))
    svc.log_event(db, deal, "event", f"Leverans {nummer} planerad ({len(body.rader)} poster)",
                  actor=_owner_user(db, user))
    db.commit()

    rader = db.query(CrmDeliveryLine).filter(CrmDeliveryLine.delivery_id == e.id).all()
    return _dict(e, rader, salda, _kundlogistik(db, deal))


class StatusIn(BaseModel):
    status: str

    @field_validator("status")
    @classmethod
    def _s(cls, v):
        if v not in STATUS:
            raise ValueError(f"statusen ska vara en av: {', '.join(STATUS)}")
        return v


@router.patch("/leveranser/{did}/status")
def satt_status(did: str, body: StatusIn, db: Session = Depends(get_db),
                user: User = Depends(current_user)) -> dict:
    forbid_read_only(user)
    e = db.get(CrmDelivery, did)
    if not e:
        raise HTTPException(404, "Leveransen finns inte")
    deal = _deal_or_404(db, user, e.deal_id)
    if e.status == "levererad" and body.status != "levererad":
        raise HTTPException(409, "En levererad etapp går inte att ändra tillbaka")
    e.status = body.status
    svc.log_event(db, deal, "event", f"Leverans {e.nummer}: {body.status}",
                  actor=_owner_user(db, user))
    db.commit()
    salda = {r.id: r for r in _salda(db, e.version_id)}
    rader = db.query(CrmDeliveryLine).filter(CrmDeliveryLine.delivery_id == e.id).all()
    return _dict(e, rader, salda, _kundlogistik(db, deal))


@router.delete("/leveranser/{did}", status_code=204)
def ta_bort(did: str, db: Session = Depends(get_db), user: User = Depends(current_user)) -> None:
    forbid_read_only(user)
    e = db.get(CrmDelivery, did)
    if not e:
        raise HTTPException(404, "Leveransen finns inte")
    _deal_or_404(db, user, e.deal_id)
    if e.status == "levererad":
        raise HTTPException(409, "En levererad etapp går inte att ta bort")
    db.query(CrmDeliveryLine).filter(CrmDeliveryLine.delivery_id == e.id).delete()
    db.delete(e)
    db.commit()


@router.get("/leveranser/{did}/foljesedel")
def foljesedel(did: str, db: Session = Depends(get_db),
               user: User = Depends(current_user)) -> dict:
    """Vad som ska med, vart, när och hur - underlaget till lagret."""
    e = db.get(CrmDelivery, did)
    if not e:
        raise HTTPException(404, "Leveransen finns inte")
    deal = _deal_or_404(db, user, e.deal_id)
    lg = _kundlogistik(db, deal)
    salda = {r.id: r for r in _salda(db, e.version_id)}
    rader = db.query(CrmDeliveryLine).filter(CrmDeliveryLine.delivery_id == e.id).all()
    d = _dict(e, rader, salda, lg)
    kund = db.get(CrmCustomer, deal.customer_id) if deal.customer_id else None
    return {
        **d,
        "kund": kund.name if kund else "",
        "projekt": deal.title or "",
        "lossning": (lg.lossning if lg else []) or [],
        "telefon": (lg.telefon if lg else "") or "",
        "tid": f"{lg.tid_fran}–{lg.tid_till}" if lg and lg.tid_fran and lg.tid_till else "",
        "kundanvisning": (lg.anvisning if lg else "") or "",
    }


def _dict(e: CrmDelivery, rader: list[CrmDeliveryLine], salda: dict, lg: CrmLogistics | None) -> dict:
    """Etappen som den ska visas.

    Ett tomt fält på etappen betyder "som kundens stående önskemål", så det löses upp här - men
    varifrån värdet kom står kvar i `fran_kund`, för den som ska ringa en adress behöver veta om
    det är projektets egen eller kundens vanliga.
    """
    def ar(falt: str) -> tuple[str, bool]:
        eget = getattr(e, falt, "") or ""
        if eget:
            return eget, False
        return (getattr(lg, falt, "") or "") if lg else "", True

    adress, adress_fran_kund = ar("adress")
    mottagare, mottagare_fran_kund = ar("mottagare")
    markning, markning_fran_kund = ar("markning")

    poster = []
    for r in rader:
        p = salda.get(r.line_id)
        poster.append({
            "line_id": r.line_id, "antal": r.antal,
            "pos": p.pos if p else "", "rsk": p.rsk if p else "",
            "beskrivning": p.beskrivning if p else "(positionen är inte längre vald)",
            "enhet": p.enhet if p else "", "av_antal": _ant(p) if p else 0.0,
            "delleverans": bool(p and r.antal < _ant(p)),
            "kvarvarande": bool(not p),
        })

    return {
        "id": e.id, "version_id": e.version_id, "deal_id": e.deal_id,
        "nummer": e.nummer, "namn": e.namn,
        "datum": e.datum.isoformat() if e.datum else None,
        "status": e.status, "anvisning": e.anvisning,
        "adress": adress, "mottagare": mottagare, "markning": markning,
        "fran_kund": {"adress": adress_fran_kund, "mottagare": mottagare_fran_kund,
                      "markning": markning_fran_kund},
        "poster": poster,
        "antal_poster": len(poster),
        "avvikelser": _avvikelser(lg, e.datum),
    }
