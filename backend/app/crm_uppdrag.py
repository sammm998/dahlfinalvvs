"""Uppdraget mellan projektkontor och säljare, beställningen och leveransens kostnader.

- 06.24, 06.25, 06.27: projektkontoret tilldelar offerten en säljare. Alla positioner måste ha pris, eller vara
  märkta som ej offererade. Säljaren får besked med svarsdatum och öppna frågor, och offerten låses för mängd
  och artikel.
- 07.02: säljaren lämnar tillbaka offerten med en kommentar, och låset släpps.
- 08.04, 08.06, 08.20: beställningen skrivs till CRM med säljarens ändrade antal och avvikelser mot kundens val.
  Samma offertversion kan bara bli en beställning.
- 08.15, 08.16: lossning, inbärning och särskild tid läggs som egna rader på en leverans, och leveransen
  kan flyttas till ett nytt datum utan att beställningen görs om.
"""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from . import crm_service as svc
from .auth import current_user
from .crm_api import _deal_or_404, _owner_user, forbid_read_only, role_of
from .crm_models import (CrmAcceptance, CrmCustomer, CrmDeal, CrmDelivery, CrmDeliveryCost, CrmOfferLine, CrmOfferVersion,
                         CrmOrder, CrmTask)
from .db import User, get_db

router = APIRouter(prefix="/api/crm", tags=["crm-uppdrag"])

PROJEKTKONTOR = ("kalkylator", "säljchef", "admin")
KOSTNADSTYPER = ("lossning", "inbarning", "sarskild_tid", "ovrigt")


def _senaste(db: Session, deal: CrmDeal) -> CrmOfferVersion | None:
    return (db.query(CrmOfferVersion).filter(CrmOfferVersion.deal_id == deal.id)
            .order_by(CrmOfferVersion.number.desc()).first())


def _uid_for_email(db: Session, email: str) -> str | None:
    u = db.query(User).filter(User.email == (email or "").lower()).first() if email else None
    return u.id if u else None


# ---------------------------------------------------------------- tilldelning
class TilldelaIn(BaseModel):
    saljare_id: str = Field(min_length=1, max_length=32)
    svarsdatum: dt.date | None = None
    fragor: str = Field(default="", max_length=2000)


@router.post("/deals/{deal_id}/tilldela")
def tilldela(deal_id: str, body: TilldelaIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if role_of(user) not in PROJEKTKONTOR:
        raise HTTPException(403, "Bara projektkontoret (kalkylator), säljchef eller administratör tilldelar offerter")
    deal = _deal_or_404(db, user, deal_id)
    saljare = db.get(User, body.saljare_id)
    if saljare is None:
        raise HTTPException(404, "Säljaren finns inte")
    v = _senaste(db, deal)
    if v is None:
        raise HTTPException(409, "Affären har ingen offertversion att tilldela")
    saknar = [r.pos for r in db.query(CrmOfferLine).filter(CrmOfferLine.version_id == v.id,
                                                          CrmOfferLine.alternativ_till == "").all()
              if (r.pris_sek or 0) <= 0 and not r.ej_offererad]
    if saknar:
        raise HTTPException(409, "Positionerna " + ", ".join(saknar[:12]) + (" …" if len(saknar) > 12 else "")
                            + " saknar pris. Prissätt dem eller märk dem som ej offererade.")
    deal.owner_id = saljare.id
    deal.last_mangd = True
    deal.tilldelad_av = user.email
    if body.svarsdatum:
        deal.svarsdatum = body.svarsdatum
    sd = deal.svarsdatum.isoformat() if deal.svarsdatum else "inget satt"
    fr = body.fragor.strip()
    titel = f"Offert tilldelad: {deal.title}, svar senast {sd}" + (" (öppna frågor)" if fr else "")
    due = dt.datetime.combine(deal.svarsdatum, dt.time(9), tzinfo=dt.timezone.utc) if deal.svarsdatum else None
    db.add(CrmTask(deal_id=deal.id, owner_id=saljare.id, title=titel[:255], due_at=due, rule="tilldelning"))
    text = f"Tilldelad {saljare.name or saljare.email} av {user.email}. Svarsdatum {sd}." + (f" Öppna frågor: {fr}" if fr else "")
    svc.log_event(db, deal, "event", text, actor=_owner_user(db, user))
    if saljare.email:
        svc.email_provider().send(db, saljare.email, titel[:200], text, deal.id)
    deal.updated_at = dt.datetime.now(dt.timezone.utc)
    db.commit()
    return {"ok": True, "agare": saljare.name or saljare.email, "svarsdatum": deal.svarsdatum, "last_mangd": True}


class TillbakaIn(BaseModel):
    kommentar: str = Field(min_length=2, max_length=2000)


@router.post("/deals/{deal_id}/lamna-tillbaka")
def lamna_tillbaka(deal_id: str, body: TillbakaIn, db: Session = Depends(get_db),
                   user: User = Depends(current_user)):
    deal = _deal_or_404(db, user, deal_id)
    if user.id != deal.owner_id and role_of(user) not in ("säljchef", "admin"):
        raise HTTPException(403, "Bara affärens säljare lämnar tillbaka offerten")
    deal.last_mangd = False
    mottagare = _uid_for_email(db, deal.tilldelad_av)
    if mottagare:
        db.add(CrmTask(deal_id=deal.id, owner_id=mottagare, title=f"Tillbaka från säljaren: {deal.title}"[:255],
                       rule="aterlamnad"))
    svc.log_event(db, deal, "event", f"Offerten lämnad tillbaka till projektkontoret: {body.kommentar.strip()}",
                  actor=_owner_user(db, user))
    db.commit()
    return {"ok": True, "last_mangd": False}


class EjOffereradIn(BaseModel):
    ej_offererad: bool


def _rad(db: Session, user: User, version_id: str, line_id: str) -> tuple[CrmOfferVersion, CrmDeal, CrmOfferLine]:
    v = db.get(CrmOfferVersion, version_id)
    if v is None:
        raise HTTPException(404, "Offertversionen finns inte")
    deal = _deal_or_404(db, user, v.deal_id)
    r = db.query(CrmOfferLine).filter(CrmOfferLine.version_id == v.id, CrmOfferLine.id == line_id).one_or_none()
    if r is None:
        raise HTTPException(404, "Positionen finns inte")
    return v, deal, r


@router.patch("/offers/{version_id}/lines/{line_id}/ej-offererad")
def ej_offererad(version_id: str, line_id: str, body: EjOffereradIn, db: Session = Depends(get_db),
                 user: User = Depends(current_user)):
    v, deal, r = _rad(db, user, version_id, line_id)
    if role_of(user) not in PROJEKTKONTOR and user.id != deal.owner_id:
        raise HTTPException(403, "Bara projektkontoret eller affärens säljare märker positioner")
    r.ej_offererad = body.ej_offererad
    db.commit()
    return {"id": r.id, "ej_offererad": r.ej_offererad}


# ---------------------------------------------------------------- beställning
class AntalIn(BaseModel):
    antal: float | None = Field(default=None, ge=0)      # None = tillbaka till offererat antal


@router.patch("/offers/{version_id}/lines/{line_id}/antal")
def andra_antal(version_id: str, line_id: str, body: AntalIn, db: Session = Depends(get_db),
                user: User = Depends(current_user)):
    forbid_read_only(user)
    v, deal, r = _rad(db, user, version_id, line_id)
    if db.query(CrmOrder).filter(CrmOrder.version_id == v.id).first():
        raise HTTPException(409, "Beställningen är redan registrerad")
    r.antal_bestalld = body.antal
    db.commit()
    return {"id": r.id, "antal": r.antal, "antal_bestalld": r.antal_bestalld}


def _tillverkarens_adresser(db: Session) -> list[str]:
    """Tillverkarkontona ur Prefab Avlopp (adresser eller @domän). En domän blir de registrerade användarna i den."""
    from .avlopp_api import TILLVERKARE, _varde
    from .db import User as _U
    ut: set[str] = set()
    for k in _varde(db, TILLVERKARE).get("konton") or []:
        k = str(k).strip().lower()
        if k.startswith("@"):
            ut.update(u.email.lower() for u in db.query(_U).filter(_U.email.ilike("%" + k)).all())
        elif "@" in k:
            ut.add(k)
    return sorted(ut)


KANALER = {"m3": ("till_m3", "direkt till M3"), "webbshop": ("till_webbshop", "via webbshoppen")}


def _kanal(o: CrmOrder) -> str:
    return next((k for k, (st, _) in KANALER.items() if st == o.status), "")


def _order_dict(o: CrmOrder) -> dict:
    return {"id": o.id, "version_id": o.version_id, "deal_id": o.deal_id, "skapad_av": o.skapad_av,
            "rader": o.rader, "summa_sek": o.summa_sek, "status": o.status, "kanal": _kanal(o),
            "prefab": [r for r in (o.rader or []) if r.get("prefab")],
            "created_at": o.created_at.isoformat() if o.created_at else None}


class BestallIn(BaseModel):
    kanal: str = "m3"          # steg 21: direkt till M3 eller via webbshoppen


@router.post("/offers/{version_id}/bestallning", status_code=201)
def registrera_bestallning(version_id: str, body: BestallIn | None = None, db: Session = Depends(get_db),
                           user: User = Depends(current_user)):
    """Säljaren bekräftar beställningen. Ett andra anrop för samma version ger samma beställning, aldrig en ny.

    Steg 21: ordern går digitalt den vanliga vägen, direkt till M3 eller via webbshoppen. Säljaren knackar
    inte in den; orderfilen (GET /orders/{id}/orderfil) är det som läses in där.
    """
    kanal = (body.kanal if body else "m3").strip().lower()
    if kanal not in KANALER:
        raise HTTPException(422, "Kanalen ska vara m3 eller webbshop")
    forbid_read_only(user)
    from fastapi.responses import JSONResponse
    from .crm_positioner import bestallningsunderlag
    v = db.get(CrmOfferVersion, version_id)
    if v is None:
        raise HTTPException(404, "Offertversionen finns inte")
    deal = _deal_or_404(db, user, v.deal_id)
    finns = db.query(CrmOrder).filter(CrmOrder.version_id == v.id).first()
    if finns:
        return JSONResponse(status_code=200, content={**_order_dict(finns), "redan_registrerad": True})
    u = bestallningsunderlag(version_id, db, user)
    o = CrmOrder(version_id=v.id, deal_id=deal.id, skapad_av=user.email, rader=u["poster"], summa_sek=u["summa_sek"],
                 status=KANALER[kanal][0])
    db.add(o)
    try:
        db.flush()
    except IntegrityError:          # två samtidiga klick: den andra får den första beställningen
        db.rollback()
        finns = db.query(CrmOrder).filter(CrmOrder.version_id == v.id).first()
        return JSONResponse(status_code=200, content={**_order_dict(finns), "redan_registrerad": True})
    # 09.02: det som beställs är sålt. Positionerna får status såld direkt ur ordern, inte för hand,
    # och utfallet skrivs till affärens historik som när säljaren sätter det själv.
    from .crm_hitrate import _satt, logga_utfall
    salda = [r for r in db.query(CrmOfferLine).filter(CrmOfferLine.version_id == v.id, CrmOfferLine.vald.is_(True)).all()
             if r.status != "sald"]
    for r in salda:
        _satt(db, r, "sald", "", "", None)
    if salda:
        logga_utfall(db, v, salda, user)
    svc.log_event(db, deal, "event", f"Beställning registrerad: {len(u['poster'])} positioner, {u['summa_sek']} kr"
                  + (f", {u['avvikelser']} avvikelser mot kundens val" if u.get("avvikelser") else "")
                  + f", order {KANALER[kanal][1]}",
                  actor=_owner_user(db, user), data={"order_id": o.id, "kanal": kanal})
    # 07.25, 08.02: först nu, när säljaren bekräftat, får kunden orderbekräftelsen
    acc = (db.query(CrmAcceptance).filter(CrmAcceptance.offer_version_id == v.id)
           .order_by(CrmAcceptance.accepted_at.desc()).first())
    # U4/G4: valda prefab-positioner blir en order till tillverkaren (Knappens)
    pre = [p for p in u["poster"] if p.get("prefab")]
    if pre:
        mottagare = _tillverkarens_adresser(db)
        text = (f"Order från Dahl, {deal.title}: " + "; ".join(f"{p['antal']:g} {p['enhet']} {p['beskrivning']}" for p in pre)
                + f". Ordervärde {sum(p['pris_sek'] for p in pre)} kr.")
        for adr in mottagare:
            svc.email_provider().send(db, adr, f"Prefab-order: {deal.title}", text, deal.id)
        svc.log_event(db, deal, "event", f"Order till Knappens: {len(pre)} prefab-positioner, "
                      f"{sum(p['pris_sek'] for p in pre)} kr" + (f", skickad till {len(mottagare)} mottagare" if mottagare
                      else " – ingen tillverkaradress är registrerad, ordern skickas manuellt"),
                      actor=_owner_user(db, user), data={"order_id": o.id})
    if acc is not None and acc.email:
        svc.email_provider().send(db, acc.email, "Orderbekräftelse",
                                  f"Tack {acc.name}. Vi bekräftar beställningen: {len(u['poster'])} positioner, "
                                  f"totalt {u['summa_sek']} kr exkl. moms.", deal.id)
    db.commit()
    return {**_order_dict(o), "redan_registrerad": False}


@router.get("/deals/{deal_id}/bestallningar")
def lista_bestallningar(deal_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    deal = _deal_or_404(db, user, deal_id)
    return {"poster": [_order_dict(o) for o in db.query(CrmOrder).filter(CrmOrder.deal_id == deal.id)
                       .order_by(CrmOrder.created_at).all()]}


@router.get("/orders/{order_id}/orderfil")
def orderfil(order_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Orderraderna som fil för M3 eller webbshoppen: artikel (RSK), benämning, antal, enhet och pris per rad.

    Semikolonseparerad med en rubrikrad, så att den går att läsa in utan att någon skriver om den för hand.
    """
    from fastapi.responses import Response
    o = db.get(CrmOrder, order_id)
    if o is None:
        raise HTTPException(404, "Beställningen finns inte")
    deal = _deal_or_404(db, user, o.deal_id)
    def cell(x) -> str:
        t = str(x if x is not None else "").replace(";", ",").replace("\n", " ")
        return "'" + t if t[:1] in ("=", "+", "-", "@") else t
    # 08.18: kundnummer, projektmärkning, leveransadress och datum följer med varje rad, så att M3 eller
    # webbshoppen inte behöver få dem på annat sätt. Leveransen är den första planerade för affären.
    kund = db.get(CrmCustomer, deal.customer_id) if deal.customer_id else None
    lev = (db.query(CrmDelivery).filter(CrmDelivery.deal_id == deal.id, CrmDelivery.status != "levererad")
           .order_by(CrmDelivery.nummer).first())
    kundnr = (kund.motor_customer_id if kund else "") or ""
    markning = ((lev.markning if lev else "") or deal.title or "")
    adress = " ".join(x for x in ((lev.mottagare if lev else ""), (lev.adress if lev else "")) if x)
    datum = lev.datum.isoformat() if lev and lev.datum else ""
    rader = ["Rad;Pos;Artikel (RSK);Benämning;Antal;Enhet;Pris (kr);Kundnummer;Projektmärkning;Leveransadress;Leveransdatum"]
    for i, p in enumerate(o.rader or [], start=1):
        rader.append(";".join(cell(x) for x in (i, p.get("pos", ""), p.get("rsk", ""), p.get("beskrivning", ""),
                                                 f"{float(p.get('antal') or 0):g}", p.get("enhet", ""), p.get("pris_sek", 0),
                                                 kundnr, markning, adress, datum)))
    namn = "".join(c if c.isascii() and c.isalnum() else "_" for c in (deal.title or "order"))[:60]
    kanal = _kanal(o) or "m3"
    return Response("\r\n".join(rader) + "\r\n", media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="order_{kanal}_{namn}.csv"'})


# ---------------------------------------------------------------- leveransens kostnader och datum
def _leverans(db: Session, user: User, did: str) -> CrmDelivery:
    e = db.get(CrmDelivery, did)
    if e is None:
        raise HTTPException(404, "Leveransen finns inte")
    _deal_or_404(db, user, e.deal_id)
    return e


class KostnadIn(BaseModel):
    typ: str = "ovrigt"
    beskrivning: str = Field(default="", max_length=255)
    belopp_sek: int = Field(ge=0)


def _kostnad_dict(k: CrmDeliveryCost) -> dict:
    return {"id": k.id, "typ": k.typ, "beskrivning": k.beskrivning, "belopp_sek": k.belopp_sek}


@router.get("/leveranser/{did}/kostnader")
def kostnader(did: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    e = _leverans(db, user, did)
    rader = db.query(CrmDeliveryCost).filter(CrmDeliveryCost.delivery_id == e.id).order_by(CrmDeliveryCost.created_at).all()
    return {"poster": [_kostnad_dict(k) for k in rader], "summa_sek": sum(k.belopp_sek for k in rader)}


@router.post("/leveranser/{did}/kostnader", status_code=201)
def lagg_kostnad(did: str, body: KostnadIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    e = _leverans(db, user, did)
    if body.typ not in KOSTNADSTYPER:
        raise HTTPException(422, "Typen ska vara en av: " + ", ".join(KOSTNADSTYPER))
    k = CrmDeliveryCost(delivery_id=e.id, typ=body.typ, beskrivning=body.beskrivning.strip(), belopp_sek=body.belopp_sek)
    db.add(k)
    db.commit()
    return _kostnad_dict(k)


@router.delete("/leveranser/{did}/kostnader/{kid}", status_code=204)
def ta_bort_kostnad(did: str, kid: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    e = _leverans(db, user, did)
    k = db.get(CrmDeliveryCost, kid)
    if k is None or k.delivery_id != e.id:
        raise HTTPException(404, "Kostnaden finns inte")
    db.delete(k)
    db.commit()


class DatumIn(BaseModel):
    datum: dt.date
    orsak: str = Field(default="", max_length=500)


@router.patch("/leveranser/{did}/datum")
def flytta(did: str, body: DatumIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """08.16: ändrad byggtid flyttar en delleverans; beställningen och de andra leveranserna rörs inte."""
    forbid_read_only(user)
    e = _leverans(db, user, did)
    if e.status in ("levererad", "installd"):
        raise HTTPException(409, "Leveransen är redan levererad")
    fore = e.datum.isoformat() if e.datum else "inget datum"
    e.datum = body.datum
    deal = db.get(CrmDeal, e.deal_id)
    svc.log_event(db, deal, "event", f"Leverans {e.nummer} flyttad från {fore} till {body.datum.isoformat()}"
                  + (f": {body.orsak.strip()}" if body.orsak.strip() else ""), actor=_owner_user(db, user))
    db.commit()
    return {"id": e.id, "datum": e.datum.isoformat()}
