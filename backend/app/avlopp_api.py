"""Prefab Avlopp: tillverkarens kalkylparametrar (krav 11.16, 11.17 och 11.19).

Påslag, svetspris, timkostnad och TG är tillverkarens egna siffror och syns bara för tillverkaren (11.19). De
ligger därför på servern och inte i portalens kod eller datapaket, som alla inloggade kan läsa. Övriga användare
får priset per groda räknat här, men aldrig parametrarna det räknades med.

Vem som är tillverkare sätter en administratör: en lista med e-postadresser, där en post som börjar med @
gäller en hel e-postdomän. En administratör räknas alltid som tillverkare.

Kalkylen (11.16, 11.17): tillverkningskostnad = material × (1 + påslag) + svetsar × svetspris, och
pris = tillverkningskostnad ÷ (1 − TG), avrundat uppåt till hel krona.
"""
from __future__ import annotations

import math

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from .auth import current_user
from .db import ServiceSetting, User, get_db

router = APIRouter(prefix="/api/avlopp", tags=["prefab-avlopp"])

TILLVERKARE = "avlopp:tillverkare"
PARAMETRAR = "avlopp:parametrar"
NYCKLAR = ("paslag", "svetspris", "timkostnad", "tg")


def _varde(db: Session, key: str) -> dict:
    row = db.get(ServiceSetting, key)
    return dict(row.value or {}) if row else {}


def _spara(db: Session, key: str, value: dict, note: str) -> None:
    row = db.get(ServiceSetting, key)
    if row is None:
        db.add(ServiceSetting(key=key, value=value, note=note))
    else:
        row.value = value
    db.commit()


def ar_tillverkare(db: Session, user: User) -> bool:
    if (user.role or "") == "admin":
        return True
    epost = (user.email or "").strip().lower()
    for k in _varde(db, TILLVERKARE).get("konton") or []:
        k = str(k).strip().lower()
        if k and (epost == k or (k.startswith("@") and epost.endswith(k))):
            return True
    return False


def _krav_tillverkare(db: Session, user: User) -> None:
    if not ar_tillverkare(db, user):
        raise HTTPException(status_code=403, detail="Kalkylparametrarna syns bara för tillverkaren")


def parametrar(db: Session) -> dict | None:
    p = _varde(db, PARAMETRAR)
    return {k: float(p[k]) for k in NYCKLAR} if all(k in p for k in NYCKLAR) else None


@router.get("/behorighet")
def behorighet(db: Session = Depends(get_db), user: User = Depends(current_user)):
    return {"tillverkare": ar_tillverkare(db, user), "admin": (user.role or "") == "admin",
            "parametrar_satta": parametrar(db) is not None}


class KontonIn(BaseModel):
    konton: list[str] = Field(default_factory=list, max_length=200)


@router.get("/tillverkare")
def lista_tillverkare(db: Session = Depends(get_db), user: User = Depends(current_user)):
    if (user.role or "") != "admin":
        raise HTTPException(status_code=403, detail="Bara en administratör ser vilka konton som är tillverkare")
    return {"konton": _varde(db, TILLVERKARE).get("konton") or []}


@router.put("/tillverkare")
def satt_tillverkare(body: KontonIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if (user.role or "") != "admin":
        raise HTTPException(status_code=403, detail="Bara en administratör kan ändra vilka konton som är tillverkare")
    konton = sorted({k.strip().lower() for k in body.konton if k.strip() and ("@" in k)})
    _spara(db, TILLVERKARE, {"konton": konton}, "Konton som ser tillverkarens kalkylparametrar (11.19)")
    return {"konton": konton}


class ParametrarIn(BaseModel):
    paslag: float = Field(ge=0, le=500)
    svetspris: float = Field(ge=0, le=100000)
    timkostnad: float = Field(gt=0, le=100000)
    tg: float = Field(ge=0, lt=100)


@router.get("/parametrar")
def las_parametrar(db: Session = Depends(get_db), user: User = Depends(current_user)):
    _krav_tillverkare(db, user)
    return {"parametrar": parametrar(db)}


@router.put("/parametrar")
def satt_parametrar(body: ParametrarIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    _krav_tillverkare(db, user)
    _spara(db, PARAMETRAR, body.model_dump(), "Tillverkarens påslag, svetspris, timkostnad och TG (11.19)")
    return {"parametrar": parametrar(db)}


def pris_per_groda(p: dict, material: float, svetsar: float) -> int:
    # samma räkneordning som portalens kalkyl, så att priset blir detsamma på kronan
    tillv = material + material * p["paslag"] / 100 + svetsar * p["svetspris"]
    return math.ceil(tillv / (1 - p["tg"] / 100))


class PrisRad(BaseModel):
    nyckel: str = Field(max_length=120)
    material: float = Field(ge=0)
    svetsar: float = Field(ge=0)


class PrisIn(BaseModel):
    rader: list[PrisRad] = Field(min_length=1, max_length=200)


@router.post("/pris")
def pris(body: PrisIn, db: Session = Depends(get_db), _: User = Depends(current_user)):
    """Priset per groda för den som inte är tillverkare: bara priset, inte parametrarna."""
    p = parametrar(db)
    if p is None:
        raise HTTPException(status_code=409, detail="Tillverkaren har inte lagt in sina kalkylparametrar än")
    return {"priser": {r.nyckel: pris_per_groda(p, r.material, r.svetsar) for r in body.rader}}


# --------------------------------------------------------------------------- startvärden från driftmiljön
def seed_fran_miljon() -> None:
    """Fyller i tillverkarkonton och kalkylparametrar från driftmiljöns variabler när databasen saknar dem.

    VVS_AVLOPP_TILLVERKARE: kommaseparerad lista, t.ex. "@tillverkaren.se".
    VVS_AVLOPP_PARAMETRAR: "paslag=…,svetspris=…,timkostnad=…,tg=…".
    Det som redan står i databasen vinner alltid: ändringar i portalen skrivs aldrig över vid omstart. Värdena
    ligger i driftmiljön, inte i det publika repot.
    """
    import os

    from .db import SessionLocal

    konton = [k.strip().lower() for k in os.environ.get("VVS_AVLOPP_TILLVERKARE", "").split(",") if k.strip()]
    par: dict[str, float] = {}
    for del_ in os.environ.get("VVS_AVLOPP_PARAMETRAR", "").split(","):
        if "=" in del_:
            k, v = (x.strip() for x in del_.split("=", 1))
            try:
                if k in NYCKLAR:
                    par[k] = float(v.replace(" ", ""))
            except ValueError:
                print(f"[avlopp] ogiltigt värde för {k} i VVS_AVLOPP_PARAMETRAR, hoppar över")
    if not konton and not par:
        return
    with SessionLocal() as db:
        if konton and not _varde(db, TILLVERKARE).get("konton"):
            _spara(db, TILLVERKARE, {"konton": konton}, "Konton som är tillverkare (Prefab Avlopp)")
            print(f"[avlopp] {len(konton)} tillverkarkonton ifyllda från driftmiljön")
        if par and parametrar(db) is None:
            if all(k in par for k in NYCKLAR):
                _spara(db, PARAMETRAR, par, "Tillverkarens kalkylparametrar (Prefab Avlopp)")
                print("[avlopp] kalkylparametrarna ifyllda från driftmiljön")
            else:
                print("[avlopp] VVS_AVLOPP_PARAMETRAR saknar någon av " + ", ".join(NYCKLAR))
