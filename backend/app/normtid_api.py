"""Normtid VVS som API: katalog, beräkning och tid på en offerts positioner.

Mängdningen ger meter och antal. Normtidslistan ger timmar. Det här är bron, och den är byggd för att
vara möjlig att försvara: varje post redovisar vilken tabell tiden kommer ur, vilka tillägg som lagts på
och vilken avvikelsebedömning som gjorts, inte bara en summa.

Två saker görs medvetet inte:

* Ingen tid hittas på. Saknar en dimension rad i tabellen får posten ingen tid alls, utan hamnar bland de
  oavgjorda. Att förlänga sista raden uppåt vore att gissa, och en gissad normtid ser ut som ett besked.
* Ingen tabell väljs tyst. Mängdningens kategorier säger vilket medium röret för (Tappvatten, Värme, ...),
  men listans tabeller skiljer på rörets roll - stam eller kopplingsledning - och det vet mängdningen inte.
  Därför lämnas ett förslag med skäl, som den som räknar får ändra.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from . import normtid
from .auth import current_user
from .crm_api import forbid_read_only
from .crm_models import CrmOfferLine, CrmOfferVersion
from .db import User, get_db

router = APIRouter(prefix="/api/normtid", tags=["normtid"])

# Rörtabellerna gäller per meter, apparattabellerna per styck. Förslaget utgår från enheten och från
# vad raden heter, och säger alltid varför.
RORTABELLER = ("stammar", "kopplingsledning")
STAMORD = ("stam", "stamledning", "stigare", "schakt")
GOLVORD = ("golvvärme", "golvvarme", "slinga")
RADIATORORD = ("radiator", "konvektor", "element")
SANITETSORD = ("wc", "tvättställ", "tvattstall", "dusch", "badkar", "blandare", "golvbrunn", "diskbänk")
FORDELARORD = ("fördelare", "fordelare", "skåp", "skap", "shunt")


def forslag(beskrivning: str, enhet: str) -> dict[str, str]:
    """Vilken tabell raden troligen hör till, och skälet. Aldrig ett tyst val."""
    t = (beskrivning or "").lower()
    e = (enhet or "").lower()

    if any(o in t for o in GOLVORD) and e in ("kvm", "m2", "m²"):
        return {"tabell": "golvvarme", "skal": "raden mäts i kvadratmeter och nämner golvvärme"}
    if any(o in t for o in RADIATORORD):
        return {"tabell": "radiatorer", "skal": "raden nämner radiator eller konvektor"}
    if any(o in t for o in SANITETSORD):
        return {"tabell": "sanitet", "skal": "raden nämner en sanitär enhet"}
    if any(o in t for o in FORDELARORD):
        return {"tabell": "fordelare", "skal": "raden nämner fördelare eller skåp"}
    if e in ("m", "meter", "lm"):
        if any(o in t for o in STAMORD):
            return {"tabell": "stammar", "skal": "raden mäts i meter och nämner stam eller stigare"}
        return {"tabell": "kopplingsledning",
                "skal": "raden mäts i meter utan att nämna stam; kontrollera om den är stamledning"}
    if e in ("st", "styck", "stycken"):
        return {"tabell": "apparater", "skal": "raden räknas i styck utan att nämna apparattyp"}
    return {"tabell": "", "skal": f"enheten {enhet or '(saknas)'} passar ingen tabell; välj tabell för hand"}


class Post(BaseModel):
    ref: str = Field(default="", max_length=64)           # radens id eller positionsnummer
    beskrivning: str = Field(default="", max_length=500)
    tabell: str = Field(default="", max_length=32)        # tomt = använd förslaget
    nyckel: float = 0.0                                   # dimension, vikt eller annat radvärde
    kolumn: int = 1
    antal: float = 0.0
    enhet: str = Field(default="", max_length=16)
    tillagg: list[str] = []


class BeraknaIn(BaseModel):
    poster: list[Post] = []
    avvikelse_pct: float = 0.0


def _rakna(poster: list[Post], avvikelse_pct: float) -> dict:
    klara, oavgjorda = [], []
    for p in poster:
        val = p.tabell or forslag(p.beskrivning, p.enhet)["tabell"]
        skal = "" if p.tabell else forslag(p.beskrivning, p.enhet)["skal"]
        if not val or val not in normtid.BY_ID:
            oavgjorda.append({"ref": p.ref, "beskrivning": p.beskrivning,
                              "varfor": skal or f"tabellen {p.tabell} finns inte i listan"})
            continue
        grund = normtid.base_time(val, p.nyckel, p.kolumn)
        if grund is None:
            oavgjorda.append({"ref": p.ref, "beskrivning": p.beskrivning,
                              "varfor": f"{normtid.BY_ID[val].title} har ingen rad för {p.nyckel}"})
            continue
        rad = normtid.hours(grund, p.antal, p.tillagg, avvikelse_pct)
        rad.update({"ref": p.ref, "beskrivning": p.beskrivning, "tabell": val,
                    "tabell_titel": normtid.BY_ID[val].title, "kalla": normtid.BY_ID[val].source,
                    "grundtid_per_enhet": grund, "antal": p.antal, "enhet": p.enhet,
                    "tillagg": list(p.tillagg), "forslag_skal": skal})
        klara.append(rad)
    return {"poster": klara, "oavgjorda": oavgjorda,
            "timmar": round(sum(r["timmar"] for r in klara), 2),
            "kalla": "Normtid VVS (Införlag)",
            "varning": ("Tabellerna är avlästa ur bilder av boken. Kontrollera mot utgåvan innan anbud "
                        "lämnas." if klara else "")}


@router.get("/katalog")
def katalog(user: User = Depends(current_user)) -> dict:
    """Tabeller, tillägg och avvikelsefaktorer, som gränssnittet behöver dem."""
    return normtid.catalogue()


@router.post("/berakna")
def berakna(body: BeraknaIn, user: User = Depends(current_user)) -> dict:
    return _rakna(body.poster, body.avvikelse_pct)


@router.get("/offers/{version_id}/forslag")
def offert_forslag(version_id: str, db: Session = Depends(get_db),
                   user: User = Depends(current_user)) -> dict:
    """Offertens positioner med föreslagen tabell per rad, att granska innan tiden räknas."""
    if not db.get(CrmOfferVersion, version_id):
        raise HTTPException(404, "Offertversionen finns inte")
    rader = db.query(CrmOfferLine).filter(CrmOfferLine.version_id == version_id).all()
    return {"poster": [{"ref": r.id, "pos": r.pos, "beskrivning": r.beskrivning, "antal": r.antal,
                        "enhet": r.enhet, **forslag(r.beskrivning, r.enhet)} for r in rader]}


class TidIn(BeraknaIn):
    spara: bool = False


@router.post("/offers/{version_id}/tid")
def offert_tid(version_id: str, body: TidIn, db: Session = Depends(get_db),
               user: User = Depends(current_user)) -> dict:
    """Räknar tiden för en offerts positioner, och skriver in den på raderna om spara är satt.

    Snapshotet rörs inte: det är frusen kundtext. Timmarna hör till vad säljaren räknar med,
    inte till vad kunden erbjöds.
    """
    if body.spara:
        forbid_read_only(user)
    v = db.get(CrmOfferVersion, version_id)
    if not v:
        raise HTTPException(404, "Offertversionen finns inte")
    res = _rakna(body.poster, body.avvikelse_pct)
    if body.spara:
        per_rad = {r["ref"]: r["timmar"] for r in res["poster"]}
        rader = db.query(CrmOfferLine).filter(CrmOfferLine.version_id == version_id).all()
        skrivna = 0
        for r in rader:
            if r.id in per_rad:
                r.timmar = per_rad[r.id]
                skrivna += 1
        db.commit()
        res["sparade_rader"] = skrivna
    return res
