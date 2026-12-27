"""Offertens positioner: alternativ, kryssande, beställningsunderlag och hitrate.

Dahls flöde (steg 9, 10, 16, 17, 18, 22, 23, 24) vilar på att varje position på offerten är
en egen sak som kan väljas, säljas eller förloras för sig. Versionens snapshot är frusen och
hashad kundtext och ska inte ändras i efterhand, så det som händer med en position ligger i
crm_offer_lines bredvid.

Alternativ: en rad med alternativ_till pekar på den föreskrivna position den ersätter. Kunden
och säljaren väljer antingen den föreskrivna eller ett av dess alternativ, aldrig båda.
"""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session

from .auth import current_user
from .crm_api import _deal_or_404, forbid_read_only
from .crm_models import CrmDeal, CrmOfferLine, CrmOfferVersion
from .db import User, _now, get_db

router = APIRouter(prefix="/api/crm", tags=["crm"])

# Dahls egna orsaker ur flödesschemat, steg 23. Fasta, så att förlustrapporten går att summera.
FORLUST_ORSAKER = ("pris", "konkurrent", "leveranstid", "kunden fick inte projektet")
STATUS = ("oppen", "sald", "forlorad")
GRUPPER = ("global", "prioriterad", "ovrig", "prefab")   # prefab: pris från Knappens (flödesbild U2/G2)


# ---------------------------------------------------------------- scheman
class ValIn(BaseModel):
    vald: bool


class StatusIn(BaseModel):
    status: str
    forlust_orsak: str = ""
    konkurrent: str = Field(default="", max_length=120)
    prisskillnad_sek: int | None = None

    @field_validator("status")
    @classmethod
    def _st(cls, v: str) -> str:
        v = v.strip().lower()
        if v not in STATUS:
            raise ValueError(f"Statusen måste vara en av: {', '.join(STATUS)}")
        return v


class AlternativIn(BaseModel):
    alternativ_till: str = Field(min_length=1, max_length=32)
    rsk: str = Field(default="", max_length=32)
    beskrivning: str = Field(min_length=1, max_length=500)
    fabrikat: str = Field(default="", max_length=120)
    grupp: str = "ovrig"
    antal: float | None = None
    enhet: str = ""
    pris_sek: int = Field(ge=0)

    @field_validator("grupp")
    @classmethod
    def _gr(cls, v: str) -> str:
        v = (v or "ovrig").strip().lower()
        if v not in GRUPPER:
            raise ValueError(f"Gruppen måste vara en av: {', '.join(GRUPPER)}")
        return v


# ---------------------------------------------------------------- hjälpare
def skapa_rader(db: Session, version: CrmOfferVersion) -> list[CrmOfferLine]:
    """Speglar snapshotets rader till egna poster. Körs när versionen skapas."""
    rader = []
    intern = {str(r.get("post")): r for r in (version.internal_json or {}).get("rader") or []}
    fore = _tidigare_pos_id(db, version)
    tagna: set[str] = set()
    for i, rad in enumerate((version.snapshot_json or {}).get("rader") or [], start=1):
        ir = intern.get(str(rad.get("post") or i)) or {}
        pid = ""
        for k in _id_nycklar(str(rad.get("nyckel") or ""), str(rad.get("rsk") or ""),
                             str(rad.get("beskrivning") or ""), str(rad.get("post") or i)):
            if k in fore and fore[k] not in tagna:
                pid = fore[k]
                break
        pid = pid or uuid.uuid4().hex
        tagna.add(pid)
        rader.append(CrmOfferLine(
            pos_id=pid,
            varugrupp=str(ir.get("kalkylgrupp") or "")[:64],
            fabrikat=str(ir.get("fabrikat") or "")[:120],
            version_id=version.id,
            pos=str(rad.get("post") or i),
            nyckel=str(rad.get("nyckel") or ""),
            rsk=str(rad.get("rsk") or ""),
            beskrivning=str(rad.get("beskrivning") or "")[:500],
            antal=float(rad.get("antal") or 0),
            enhet=str(rad.get("enhet") or ""),
            pris_sek=int(rad.get("pris_sek") or 0),
        ))
    db.add_all(rader)
    return rader


def _id_nycklar(nyckel: str, rsk: str, beskrivning: str, pos: str) -> list[str]:
    """I vilken ordning en rad känns igen i förra versionen: mängdningens nyckel, artikel och text, sist positionen."""
    ut = []
    if nyckel:
        ut.append("n:" + nyckel)
    if rsk or beskrivning:
        ut.append("a:" + rsk + "|" + beskrivning.strip().lower())
    ut.append("p:" + pos)
    return ut


def _tidigare_pos_id(db: Session, version: CrmOfferVersion) -> dict[str, str]:
    """06.13: positions-ID:n i närmast föregående version av samma affär, så att samma position behåller sitt ID."""
    fg = (db.query(CrmOfferVersion)
          .filter(CrmOfferVersion.deal_id == version.deal_id, CrmOfferVersion.number < (version.number or 0))
          .order_by(CrmOfferVersion.number.desc()).first())
    if fg is None:
        return {}
    ut: dict[str, str] = {}
    for r in db.query(CrmOfferLine).filter(CrmOfferLine.version_id == fg.id, CrmOfferLine.alternativ_till == "").all():
        if not r.pos_id:
            continue
        for k in _id_nycklar(r.nyckel, r.rsk, r.beskrivning, r.pos):
            ut.setdefault(k, r.pos_id)
    return ut


def _version(db: Session, user: User, version_id: str) -> CrmOfferVersion:
    v = db.get(CrmOfferVersion, version_id)
    if v is None:
        raise HTTPException(status_code=404, detail="Offertversionen finns inte")
    _deal_or_404(db, user, v.deal_id)       # samma synlighet som affären
    return v


def _rad_dict(r: CrmOfferLine) -> dict:
    return {"id": r.id, "pos": r.pos, "rsk": r.rsk, "beskrivning": r.beskrivning,
            "antal": r.antal, "enhet": r.enhet, "pris_sek": r.pris_sek,
            "alternativ_till": r.alternativ_till, "fabrikat": r.fabrikat,
            "grupp": r.alternativgrupp, "vald": r.vald, "vald_av": r.vald_av,
            "status": r.status, "forlust_orsak": r.forlust_orsak, "varugrupp": r.varugrupp,
            "pos_id": r.pos_id, "ej_offererad": bool(r.ej_offererad), "antal_bestalld": r.antal_bestalld,
            "konkurrent": r.konkurrent, "prisskillnad_sek": r.prisskillnad_sek}


def _trad(rader: list[CrmOfferLine]) -> list[dict]:
    """Föreskrivna positioner med sina alternativ under sig."""
    bas = [r for r in rader if not r.alternativ_till]
    alt: dict[str, list[CrmOfferLine]] = {}
    for r in rader:
        if r.alternativ_till:
            alt.setdefault(r.alternativ_till, []).append(r)
    ut = []
    for b in sorted(bas, key=lambda x: _possort(x.pos)):
        d = _rad_dict(b)
        d["alternativ"] = [_rad_dict(a) for a in sorted(alt.get(b.pos, []), key=lambda x: x.pris_sek)]
        ut.append(d)
    return ut


def _possort(p: str):
    # "10" före "9" ser fel ut; sortera numeriskt där det går.
    try:
        return (0, float(p))
    except ValueError:
        return (1, p)


def valj(db: Session, rader: list[CrmOfferLine], rad: CrmOfferLine, vald: bool, av: str) -> None:
    """Väljer en position. Den föreskrivna och dess alternativ utesluter varandra."""
    rad.vald = vald
    rad.vald_av = av if vald else ""
    rad.vald_at = _now() if vald else None
    if not vald:
        return
    familj = rad.alternativ_till or rad.pos
    for r in rader:
        if r.id == rad.id:
            continue
        if (r.alternativ_till or r.pos) == familj:
            r.vald = False
            r.vald_av = ""
            r.vald_at = None


# ---------------------------------------------------------------- positioner
@router.get("/offers/{version_id}/lines")
def lista(version_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    v = _version(db, user, version_id)
    rader = db.query(CrmOfferLine).filter(CrmOfferLine.version_id == v.id).all()
    if not rader and (v.snapshot_json or {}).get("rader"):
        rader = skapa_rader(db, v)          # äldre version: spegla raderna nu
        db.commit()
    valda = [r for r in rader if r.vald]
    return {"version": v.number, "status": v.status, "poster": _trad(rader),
            "valt_belopp_sek": sum(r.pris_sek for r in valda), "antal_valda": len(valda)}


@router.patch("/offers/{version_id}/lines/{line_id}/val")
def satt_val(version_id: str, line_id: str, body: ValIn,
             db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Steg 16B: säljaren kryssar åt kunden som mejlat eller ringt."""
    forbid_read_only(user)
    v = _version(db, user, version_id)
    rader = db.query(CrmOfferLine).filter(CrmOfferLine.version_id == v.id).all()
    rad = next((r for r in rader if r.id == line_id), None)
    if rad is None:
        raise HTTPException(status_code=404, detail="Positionen finns inte")
    valj(db, rader, rad, body.vald, "saljare")
    db.commit()
    return _trad(rader)


@router.patch("/offers/{version_id}/lines/{line_id}/status")
def satt_status(version_id: str, line_id: str, body: StatusIn,
                db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Steg 22 och 23: hitrate per position, med orsak när den förlorats."""
    forbid_read_only(user)
    v = _version(db, user, version_id)
    rad = (db.query(CrmOfferLine)
           .filter(CrmOfferLine.version_id == v.id, CrmOfferLine.id == line_id).one_or_none())
    if rad is None:
        raise HTTPException(status_code=404, detail="Positionen finns inte")
    from .crm_hitrate import _satt, logga_utfall   # samma regler som för många positioner, med den utökbara listan
    fore = rad.status
    _satt(db, rad, body.status, body.forlust_orsak, body.konkurrent, body.prisskillnad_sek)
    if rad.status != fore or rad.status == "forlorad":
        logga_utfall(db, v, [rad], user)
    db.commit()
    return _rad_dict(rad)


# ---------------------------------------------------------------- alternativ (steg 9)
@router.post("/offers/{version_id}/alternativ", status_code=201)
def lagg_alternativ(version_id: str, body: AlternativIn,
                    db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    v = _version(db, user, version_id)
    from .crm_api import spärr_last_mangd
    spärr_last_mangd(db.get(CrmDeal, v.deal_id), user)
    if v.status != "utkast":   # 07.14: en skickad version är låst; kunden ska se exakt det som skickades
        raise HTTPException(status_code=409, detail="Versionen är skickad och låst. Skapa en ny version för att lägga till alternativ.")
    rader = db.query(CrmOfferLine).filter(CrmOfferLine.version_id == v.id).all()
    bas = next((r for r in rader if r.pos == body.alternativ_till and not r.alternativ_till), None)
    if bas is None:
        raise HTTPException(status_code=404, detail=f"Position {body.alternativ_till} finns inte")
    # Alternativet ärver mängd och enhet från det föreskrivna om inget annat anges: samma behov,
    # annan vara. Avviker mängden är det inget alternativ utan en annan position.
    nr = sum(1 for r in rader if r.alternativ_till == bas.pos) + 1
    rad = CrmOfferLine(version_id=v.id, pos=f"{bas.pos}.{nr}", pos_id=uuid.uuid4().hex, nyckel=bas.nyckel,
                       rsk=body.rsk.strip(), beskrivning=body.beskrivning.strip(),
                       antal=body.antal if body.antal is not None else bas.antal,
                       enhet=body.enhet.strip() or bas.enhet, pris_sek=body.pris_sek,
                       alternativ_till=bas.pos, fabrikat=body.fabrikat.strip(),
                       alternativgrupp=body.grupp)
    db.add(rad)
    db.commit()
    return _rad_dict(rad)


@router.delete("/offers/{version_id}/alternativ/{line_id}", status_code=204)
def ta_bort_alternativ(version_id: str, line_id: str,
                       db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    v = _version(db, user, version_id)
    if v.status != "utkast":
        raise HTTPException(status_code=409, detail="Versionen är skickad och låst. Skapa en ny version för att ta bort alternativ.")
    rad = (db.query(CrmOfferLine)
           .filter(CrmOfferLine.version_id == v.id, CrmOfferLine.id == line_id).one_or_none())
    if rad is None or not rad.alternativ_till:
        raise HTTPException(status_code=404, detail="Alternativet finns inte")
    db.delete(rad)
    db.commit()


# ---------------------------------------------------------------- jämför (steg 10)
@router.get("/offers/{version_id}/jamfor")
def jamfor(version_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Vad händer om vi köper alternativen i stället för det föreskrivna?"""
    v = _version(db, user, version_id)
    rader = db.query(CrmOfferLine).filter(CrmOfferLine.version_id == v.id).all()
    bas = [r for r in rader if not r.alternativ_till]
    foreskrivet = sum(r.pris_sek for r in bas)

    billigast, per_grupp = 0, {g: 0 for g in GRUPPER}
    rader_ut = []
    for b in bas:
        alt = [r for r in rader if r.alternativ_till == b.pos]
        val = min(alt, key=lambda x: x.pris_sek) if alt else None
        billigast += min(b.pris_sek, val.pris_sek) if val else b.pris_sek
        for g in GRUPPER:
            i_gruppen = [a for a in alt if a.alternativgrupp == g]
            per_grupp[g] += min(i_gruppen, key=lambda x: x.pris_sek).pris_sek if i_gruppen else b.pris_sek
        if val is not None:
            rader_ut.append({"pos": b.pos, "beskrivning": b.beskrivning,
                             "foreskrivet_sek": b.pris_sek,
                             "alternativ": val.beskrivning, "fabrikat": val.fabrikat,
                             "grupp": val.alternativgrupp, "alternativ_sek": val.pris_sek,
                             "skillnad_sek": val.pris_sek - b.pris_sek})
    return {"foreskrivet_sek": foreskrivet, "billigaste_vagen_sek": billigast,
            "skillnad_sek": billigast - foreskrivet,
            "per_grupp_sek": per_grupp,
            "poster_med_alternativ": len(rader_ut), "poster_totalt": len(bas),
            "rader": sorted(rader_ut, key=lambda r: r["skillnad_sek"])}


# ---------------------------------------------------------------- beställningsunderlag (steg 17)
@router.get("/offers/{version_id}/bestallningsunderlag")
def bestallningsunderlag(version_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Steg 17: genereras med ett klick ur det som kryssats, och går alltid till säljaren.

    Även när kunden kryssat själv. Säljaren ser över innan något går vidare (steg 18).
    """
    v = _version(db, user, version_id)
    deal = db.get(CrmDeal, v.deal_id)
    rader = (db.query(CrmOfferLine)
             .filter(CrmOfferLine.version_id == v.id, CrmOfferLine.vald.is_(True)).all())
    if not rader:
        raise HTTPException(status_code=409,
                            detail="Ingen position är vald. Kryssa i det kunden vill ha först.")
    poster = [_bestalld_post(r) for r in sorted(rader, key=lambda x: _possort(x.pos))]
    av_kund = [p for p in poster if p["valt_av"] == "kund"]
    return {"affar": deal.title if deal else "", "version": v.number,
            "poster": poster, "antal_poster": len(poster),
            "summa_sek": sum(p["pris_sek"] for p in poster),
            "valt_av_kunden": len(av_kund),
            "avvikelser": sum(1 for p in poster if p["avviker"]),
            "granskas_av_saljare": True}


def _bestalld_post(r: CrmOfferLine) -> dict:
    """En beställd position. 08.06: säljarens ändrade antal räknas om i pris, och avvikelser mot kunden märks."""
    antal = r.antal if r.antal_bestalld is None else r.antal_bestalld
    pris = r.pris_sek if r.antal_bestalld is None or not r.antal else int(round(r.pris_sek * antal / r.antal))
    avvikelse = []
    if r.antal_bestalld is not None and r.antal_bestalld != r.antal:
        avvikelse.append(f"antal ändrat av säljaren från {r.antal:g} till {antal:g}")
    if r.vald_av == "saljare":
        avvikelse.append("vald av säljaren, inte av kunden")
    return {"pos": r.pos, "pos_id": r.pos_id, "rsk": r.rsk, "beskrivning": r.beskrivning, "antal": antal,
            "antal_offererat": r.antal, "enhet": r.enhet, "pris_sek": pris, "fabrikat": r.fabrikat,
            "ersatter_foreskrivet": r.alternativ_till or None, "valt_av": r.vald_av, "prefab": r.alternativgrupp == "prefab",
            "avviker": bool(avvikelse), "avvikelse": avvikelse}


# ---------------------------------------------------------------- hitrate (steg 22)
@router.get("/deals/{deal_id}/hitrate")
def hitrate(deal_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Varje position på affärens senaste offert får en status, och orsaken till det förlorade."""
    deal = _deal_or_404(db, user, deal_id)
    v = (db.query(CrmOfferVersion).filter(CrmOfferVersion.deal_id == deal.id)
         .order_by(CrmOfferVersion.number.desc()).first())
    if v is None:
        return {"affar": deal.title, "version": None, "poster": 0,
                "sald_sek": 0, "oppen_sek": 0, "forlorad_sek": 0, "hitrate_procent": None,
                "orsaker": {}}
    rader = db.query(CrmOfferLine).filter(CrmOfferLine.version_id == v.id).all()
    from .crm_hitrate import _avsluta, _lagg, _tom
    g = _tom()
    for r in rader:
        _lagg(g, r)
    g = _avsluta(g)
    belopp = {s: sum(r.pris_sek for r in rader if r.status == s) for s in STATUS}
    avgjort = belopp["sald"] + belopp["forlorad"]
    orsaker: dict[str, dict] = {}
    for r in rader:
        if r.status == "forlorad" and r.forlust_orsak:
            o = orsaker.setdefault(r.forlust_orsak, {"antal": 0, "belopp_sek": 0})
            o["antal"] += 1
            o["belopp_sek"] += r.pris_sek
    return {"affar": deal.title, "version": v.number, "poster": len(rader),
            "sald_sek": belopp["sald"], "oppen_sek": belopp["oppen"],
            "forlorad_sek": belopp["forlorad"],
            "hitrate_procent": round(100 * belopp["sald"] / avgjort, 1) if avgjort else None,
            "hitrate_antal_procent": g["hitrate_antal_procent"],
            "hitrate_exkl_kunden_procent": g["hitrate_varde_exkl_kunden_procent"],
            "antal": g["antal"], "kunden_fick_inte": g["kunden_fick_inte"],
            "sald_foreskrivet_sek": g["sald_foreskrivet_sek"], "sald_alternativ_sek": g["sald_alternativ_sek"],
            "orsaker": orsaker}
