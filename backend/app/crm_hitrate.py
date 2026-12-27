"""Hitrate och orsaker över alla affärer (steg 22 och 23, krav 09.01–09.16).

Varje offererad position får ett utfall: såld, öppen eller förlorad. Hitraten räknas både i värde och i antal
positioner: sålt ÷ (sålt + förlorat). Öppna positioner står bredvid, eftersom de inte är avgjorda. "Kunden
fick inte projektet" räknas för sig (09.13): det är inte ett förlorat anbud mot en konkurrent, och en hitrate som
blandar in det säger mindre om vår offert än om kundens. Båda talen visas.

En affär är en affär oavsett hur många versioner offerten fått (09.07): bara den senaste versionen räknas.

Uppdelningen (09.05) går per kund, säljare, offerthandläggare, varugrupp, varumärke, distrikt och period. Det
framgår också om det var det föreskrivna eller alternativet som såldes (09.06).

Orsakslistan är utökbar (09.09). De fyra grundorsakerna går inte att ta bort, men säljchef och admin kan lägga
till fler. En orsak kan sättas på många positioner samtidigt (09.10), med konkurrent och prisskillnad (09.11).
En delvis såld position delas efter antal (09.03): den sålda delen och resten blir två poster med samma
positionsnummer, och summan av antal och belopp är densamma som förut.
"""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session

from .auth import current_user
from .crm_api import _visible_deals, forbid_read_only, role_of
from .crm_models import CrmCustomer, CrmDeal, CrmOfferLine, CrmOfferVersion
from .crm_positioner import FORLUST_ORSAKER, STATUS, _rad_dict, _version
from .db import ServiceSetting, User, get_db

router = APIRouter(prefix="/api/crm", tags=["crm-hitrate"])

KUNDEN_FICK_INTE = "kunden fick inte projektet"
ORSAK_NYCKEL = "crm:forlust_orsaker"
PER = ("kund", "saljare", "handlaggare", "varugrupp", "varumarke", "distrikt", "period")
FAR_ANDRA_ORSAKER = {"säljchef", "admin"}


# ---------------------------------------------------------------- orsakslistan
def orsaker(db: Session) -> list[str]:
    """Grundorsakerna först, sedan de som lagts till, utan dubbletter."""
    row = db.get(ServiceSetting, ORSAK_NYCKEL)
    extra = [str(x).strip().lower() for x in ((row.value or {}).get("extra") or [])] if row else []
    out: list[str] = []
    for o in list(FORLUST_ORSAKER) + extra:
        if o and o not in out:
            out.append(o)
    return out


class OrsakIn(BaseModel):
    orsak: str = Field(min_length=2, max_length=64)


@router.get("/hitrate/orsaker")
def lista_orsaker(db: Session = Depends(get_db), _: User = Depends(current_user)):
    return {"orsaker": orsaker(db), "grund": list(FORLUST_ORSAKER)}


@router.post("/hitrate/orsaker", status_code=201)
def lagg_till_orsak(body: OrsakIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if role_of(user) not in FAR_ANDRA_ORSAKER:
        raise HTTPException(status_code=403, detail="Bara säljchef eller admin kan utöka orsakslistan")
    ny = body.orsak.strip().lower()
    row = db.get(ServiceSetting, ORSAK_NYCKEL)
    if row is None:
        row = ServiceSetting(key=ORSAK_NYCKEL, value={"extra": []}, note="Förlustorsaker utöver grundlistan (09.09)")
        db.add(row)
    extra = list((row.value or {}).get("extra") or [])
    if ny not in FORLUST_ORSAKER and ny not in extra:
        extra.append(ny)
    row.value = {"extra": extra}
    db.commit()
    return {"orsaker": orsaker(db)}


@router.delete("/hitrate/orsaker/{orsak}")
def ta_bort_orsak(orsak: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if role_of(user) not in FAR_ANDRA_ORSAKER:
        raise HTTPException(status_code=403, detail="Bara säljchef eller admin kan ändra orsakslistan")
    o = orsak.strip().lower()
    if o in FORLUST_ORSAKER:
        raise HTTPException(status_code=422, detail="Grundorsakerna går inte att ta bort")
    row = db.get(ServiceSetting, ORSAK_NYCKEL)
    if row is not None:
        row.value = {"extra": [x for x in (row.value or {}).get("extra") or [] if x != o]}
        db.commit()
    return {"orsaker": orsaker(db)}


# ---------------------------------------------------------------- utfall på många positioner (09.10, 09.11)
class FleraIn(BaseModel):
    line_ids: list[str] = Field(min_length=1, max_length=2000)
    status: str
    forlust_orsak: str = ""
    konkurrent: str = Field(default="", max_length=120)
    prisskillnad_sek: int | None = None

    @field_validator("status")
    @classmethod
    def _st(cls, v: str) -> str:
        v = (v or "").strip().lower()
        if v not in STATUS:
            raise ValueError(f"Status måste vara en av: {', '.join(STATUS)}")
        return v


STATUS_TEXT = {"oppen": "öppen", "sald": "såld", "forlorad": "förlorad"}


def logga_utfall(db: Session, v: CrmOfferVersion, rader: list[CrmOfferLine], user: User) -> None:
    """Steg 22–23 skriver till CRM: utfallet och orsaken syns i affärens historik, inte bara i positionen."""
    from . import crm_service as svc
    from .crm_api import _owner_user
    deal = db.get(CrmDeal, v.deal_id)
    if deal is None or not rader:
        return
    st = rader[0].status
    pos = ", ".join(r.pos for r in rader[:10]) + (" …" if len(rader) > 10 else "")
    text = f"Pos {pos} {STATUS_TEXT.get(st, st)}"
    if st == "forlorad" and rader[0].forlust_orsak:
        text += f": {rader[0].forlust_orsak}" + (f" ({rader[0].konkurrent})" if rader[0].konkurrent else "")
    svc.log_event(db, deal, "event", text, actor=_owner_user(db, user),
                  data={"hitrate": st, "orsak": rader[0].forlust_orsak, "rader": [r.id for r in rader[:50]]})


def _satt(db: Session, rad: CrmOfferLine, status: str, orsak: str, konkurrent: str, diff: int | None) -> None:
    orsak = orsak.strip().lower()
    if status == "forlorad":
        if orsak not in orsaker(db):
            raise HTTPException(status_code=422, detail=f"Orsaken måste vara en av: {', '.join(orsaker(db))}")
        rad.konkurrent, rad.prisskillnad_sek = konkurrent.strip(), diff
    else:
        orsak, rad.konkurrent, rad.prisskillnad_sek = "", "", None
    rad.status, rad.forlust_orsak = status, orsak


@router.patch("/offers/{version_id}/lines/status")
def satt_flera(version_id: str, body: FleraIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Samma utfall och orsak på många positioner i ett svep. Antingen alla eller ingen."""
    forbid_read_only(user)
    v = _version(db, user, version_id)
    rader = (db.query(CrmOfferLine)
             .filter(CrmOfferLine.version_id == v.id, CrmOfferLine.id.in_(body.line_ids)).all())
    saknas = set(body.line_ids) - {r.id for r in rader}
    if saknas:
        raise HTTPException(status_code=404, detail=f"{len(saknas)} positioner finns inte på versionen")
    for r in rader:
        _satt(db, r, body.status, body.forlust_orsak, body.konkurrent, body.prisskillnad_sek)
    logga_utfall(db, v, rader, user)
    db.commit()
    return {"andrade": len(rader), "rader": [_rad_dict(r) for r in rader]}


# ---------------------------------------------------------------- delvis såld (09.03)
class DelaIn(BaseModel):
    sald_antal: float = Field(gt=0)
    rest_status: str = "forlorad"
    forlust_orsak: str = ""
    konkurrent: str = Field(default="", max_length=120)

    @field_validator("rest_status")
    @classmethod
    def _rs(cls, v: str) -> str:
        v = (v or "").strip().lower()
        if v not in ("oppen", "forlorad"):
            raise ValueError("Resten är antingen öppen eller förlorad")
        return v


@router.post("/offers/{version_id}/lines/{line_id}/dela")
def dela(version_id: str, line_id: str, body: DelaIn, db: Session = Depends(get_db),
         user: User = Depends(current_user)):
    forbid_read_only(user)
    v = _version(db, user, version_id)
    rad = (db.query(CrmOfferLine)
           .filter(CrmOfferLine.version_id == v.id, CrmOfferLine.id == line_id).one_or_none())
    if rad is None:
        raise HTTPException(status_code=404, detail="Positionen finns inte")
    if not rad.antal or body.sald_antal >= rad.antal:
        raise HTTPException(status_code=422, detail="Det sålda antalet måste vara mindre än positionens antal")
    andel = body.sald_antal / rad.antal
    sald_belopp = int(round(rad.pris_sek * andel))
    rest = CrmOfferLine(version_id=v.id, pos=rad.pos, pos_id=rad.pos_id, nyckel=rad.nyckel, rsk=rad.rsk, beskrivning=rad.beskrivning,
                        antal=rad.antal - body.sald_antal, enhet=rad.enhet, pris_sek=rad.pris_sek - sald_belopp,
                        timmar=round(rad.timmar * (1 - andel), 2), alternativ_till=rad.alternativ_till,
                        fabrikat=rad.fabrikat, alternativgrupp=rad.alternativgrupp, varugrupp=rad.varugrupp,
                        vald=rad.vald, vald_av=rad.vald_av, vald_at=rad.vald_at)
    _satt(db, rest, body.rest_status, body.forlust_orsak, body.konkurrent, None)
    rad.antal, rad.pris_sek, rad.timmar = body.sald_antal, sald_belopp, round(rad.timmar * andel, 2)
    rad.status, rad.forlust_orsak, rad.konkurrent, rad.prisskillnad_sek = "sald", "", "", None
    db.add(rest)
    db.commit()
    return {"sald": _rad_dict(rad), "rest": _rad_dict(rest)}


# ---------------------------------------------------------------- uträkningen
def _tom() -> dict:
    return {"poster": 0, "antal": {s: 0 for s in STATUS}, "belopp_sek": {s: 0 for s in STATUS},
            "kunden_fick_inte": {"antal": 0, "belopp_sek": 0}, "orsaker": {},
            "sald_foreskrivet_sek": 0, "sald_alternativ_sek": 0}


def _lagg(g: dict, r: CrmOfferLine) -> None:
    g["poster"] += 1
    g["antal"][r.status] += 1
    g["belopp_sek"][r.status] += r.pris_sek
    if r.status == "forlorad":
        o = g["orsaker"].setdefault(r.forlust_orsak or "utan orsak", {"antal": 0, "belopp_sek": 0})
        o["antal"] += 1
        o["belopp_sek"] += r.pris_sek
        if r.forlust_orsak == KUNDEN_FICK_INTE:
            g["kunden_fick_inte"]["antal"] += 1
            g["kunden_fick_inte"]["belopp_sek"] += r.pris_sek
    if r.status == "sald":
        g["sald_alternativ_sek" if r.alternativ_till else "sald_foreskrivet_sek"] += r.pris_sek


def _kvot(sald: float, forlorad: float) -> float | None:
    return round(100 * sald / (sald + forlorad), 1) if (sald + forlorad) else None


def _avsluta(g: dict) -> dict:
    a, b, k = g["antal"], g["belopp_sek"], g["kunden_fick_inte"]
    g["hitrate_varde_procent"] = _kvot(b["sald"], b["forlorad"])
    g["hitrate_antal_procent"] = _kvot(a["sald"], a["forlorad"])
    # utan "kunden fick inte projektet": vad vår offert vann av det kunden faktiskt köpte
    g["hitrate_varde_exkl_kunden_procent"] = _kvot(b["sald"], b["forlorad"] - k["belopp_sek"])
    g["hitrate_antal_exkl_kunden_procent"] = _kvot(a["sald"], a["forlorad"] - k["antal"])
    return g


def senaste_versioner(db: Session, deals: list[CrmDeal]) -> dict[str, CrmOfferVersion]:
    """Senaste offertversionen per affär (09.07: versioner räknas som en affär)."""
    ut: dict[str, CrmOfferVersion] = {}
    ids = [d.id for d in deals]
    if not ids:
        return ut
    for v in db.query(CrmOfferVersion).filter(CrmOfferVersion.deal_id.in_(ids)).all():
        if v.deal_id not in ut or v.number > ut[v.deal_id].number:
            ut[v.deal_id] = v
    return ut


@router.get("/hitrate")
def hitrate_rapport(per: str = "saljare", fran: dt.date | None = None, till: dt.date | None = None,
                    db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Hitrate i värde och antal, uppdelad efter `per`. Period räknas på offertversionens datum."""
    if per not in PER:
        raise HTTPException(status_code=422, detail=f"per måste vara en av: {', '.join(PER)}")
    deals = _visible_deals(db, user).all()
    versioner = senaste_versioner(db, deals)
    kunder = {c.id: c for c in db.query(CrmCustomer).all()}
    agare = {u.id: (u.name or u.email) for u in db.query(User).filter(User.id.in_({d.owner_id for d in deals})).all()} if deals else {}
    totalt, grupper = _tom(), {}
    for d in deals:
        v = versioner.get(d.id)
        if v is None:
            continue
        dag = (v.created_at or d.created_at).date()
        if (fran and dag < fran) or (till and dag > till):
            continue
        kund = kunder.get(d.customer_id) if d.customer_id else None
        for r in db.query(CrmOfferLine).filter(CrmOfferLine.version_id == v.id).all():
            nyckel = {"kund": kund.name if kund else "(utan kund)",
                      "saljare": agare.get(d.owner_id, "(okänd)"),
                      "handlaggare": v.handlaggare or "(okänd)",
                      "varugrupp": r.varugrupp or "(utan varugrupp)",
                      "varumarke": r.fabrikat or "(föreskrivet, utan fabrikat)",
                      "distrikt": (kund.distrikt if kund else "") or "(utan distrikt)",
                      "period": dag.strftime("%Y-%m")}[per]
            _lagg(totalt, r)
            _lagg(grupper.setdefault(nyckel, _tom()), r)
    rader = [dict(_avsluta(g), grupp=k) for k, g in grupper.items()]
    rader.sort(key=lambda g: (-(g["belopp_sek"]["sald"] + g["belopp_sek"]["forlorad"] + g["belopp_sek"]["oppen"]), g["grupp"]))
    return {"per": per, "fran": fran, "till": till, "totalt": _avsluta(totalt), "grupper": rader,
            "orsaker": orsaker(db),
            "berakning": "hitrate = sålt ÷ (sålt + förlorat), i värde och i antal positioner; öppna visas separat. "
                         "Senaste offertversionen per affär räknas."}


@router.get("/customers/{customer_id}/hitrate")
def kundvy(customer_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """09.14: offererat, sålt, öppet och förlorat på en kund, med orsaker och per affär."""
    kund = db.get(CrmCustomer, customer_id)
    if kund is None:
        raise HTTPException(status_code=404, detail="Kunden finns inte")
    deals = _visible_deals(db, user).filter(CrmDeal.customer_id == customer_id).all()
    versioner = senaste_versioner(db, deals)
    totalt, per_affar = _tom(), []
    for d in deals:
        v = versioner.get(d.id)
        if v is None:
            continue
        g = _tom()
        for r in db.query(CrmOfferLine).filter(CrmOfferLine.version_id == v.id).all():
            _lagg(g, r)
            _lagg(totalt, r)
        per_affar.append(dict(_avsluta(g), affar=d.title, deal_id=d.id, version=v.number))
    return {"kund": kund.name, "distrikt": kund.distrikt, "totalt": _avsluta(totalt), "affarer": per_affar}


@router.put("/customers/{customer_id}/distrikt")
def satt_distrikt(customer_id: str, body: dict, db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    kund = db.get(CrmCustomer, customer_id)
    if kund is None:
        raise HTTPException(status_code=404, detail="Kunden finns inte")
    kund.distrikt = str(body.get("distrikt", "")).strip()[:64]
    db.commit()
    return {"distrikt": kund.distrikt}
