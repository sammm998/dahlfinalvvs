"""Simulering och projektprisanpassning med beloppsgräns (Dahls steg 11 och 14).

Att räkna på en rabatt och att ge den är två skilda saker, och det är hela poängen med modulen.

  simulera      vem som helst som ser affären får räkna. Ingenting sparas, ingenting ändras, och
                svaret visar både vad kunden skulle betala och vad det gör med täckningsbidraget.
  begära        en anpassning blir en post med vem som bad om den och varför. Ligger den inom
                personens gräns verkställs den direkt; gör den inte det blir den liggande.
  godkänna      en säljchef eller administratör avgör de som ligger - men aldrig sin egen begäran.

Rabatten äter marginal, aldrig inköpspriset: inköpet är vad varan kostar Dahl och ändras inte av
att någon vill sälja billigare. Därför räknas marginalen om per rad, och går priset under inköp
är det en förlustaffär - den säger modulen ifrån om i klartext och lämnar den till administratör.

Ett verkställande skriver inte om offerten. Snapshotet är fruset och hashat kundtext: det säger
vad som erbjöds, och det får stå. I stället skapas en ny version med de omräknade raderna, så att
både det gamla och det nya priset finns kvar och går att visa sida vid sida.
"""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session

from . import crm_service as svc
from .auth import current_user
from .crm_api import _deal_or_404, _owner_user, role_of
from .crm_models import CrmOfferVersion, CrmPriceAdjustment
from .db import User, get_db

router = APIRouter(prefix="/api/crm", tags=["crm-prisanpassning"])

# Vad varje roll får ge utan att fråga någon. Gränserna gäller båda hållen: både andelen av
# offerten och kronorna måste rymmas, för en procent på en stor offert är mycket pengar.
GRANSER: dict[str, dict[str, float | None]] = {
    "säljare":   {"procent": 5.0,  "belopp_sek": 25_000},
    "kalkylator": {"procent": 0.0, "belopp_sek": 0},      # får räkna, inte ge
    "säljchef":  {"procent": 15.0, "belopp_sek": 250_000},
    "admin":     {"procent": None, "belopp_sek": None},   # ingen gräns
}
BESLUTANDE = ("säljchef", "admin")
STATUS = ("verkstalld", "vantar", "godkand", "avslagen")


def grans_for(user: User) -> dict:
    g = GRANSER.get(role_of(user), GRANSER["kalkylator"])
    return {"roll": role_of(user), **g}


def _rader(v: CrmOfferVersion) -> list[dict]:
    """Snapshotets rader parade med sina interna tal, så att priset kan räknas om."""
    snap = (v.snapshot_json or {}).get("rader") or []
    intern = {r.get("post"): r for r in ((v.internal_json or {}).get("rader") or [])}
    ut = []
    for s in snap:
        i = intern.get(s.get("post")) or {}
        ut.append({
            "post": s.get("post"), "rsk": s.get("rsk", ""), "beskrivning": s.get("beskrivning", ""),
            "antal": float(s.get("antal", 0) or 0), "enhet": s.get("enhet", "st"),
            "key": s.get("nyckel", ""), "pris_sek": int(s.get("pris_sek", 0) or 0),
            "inkop_sek": float(i.get("inkop_sek", 0) or 0),
            "marginal_procent": float(i.get("marginal_procent", 0) or 0),
            "timmar": float(i.get("timmar", 0) or 0),
        })
    return ut


def _summor(rader: list[dict]) -> dict:
    total = sum(r["pris_sek"] for r in rader)
    inkop = sum(r["inkop_sek"] * r["antal"] for r in rader)
    tb = total - inkop
    return {"total_sek": int(round(total)), "inkop_sek": int(round(inkop)),
            "tb_sek": int(round(tb)), "tg_procent": round(tb / total * 100, 1) if total else 0.0}


def rakna_om(rader: list[dict], procent: float = 0.0, belopp_sek: float = 0.0) -> list[dict]:
    """Sänker priset med en andel eller ett belopp, jämnt över raderna, och äter marginalen.

    Beloppet fördelas i proportion till radens pris, så att en rad som är tio procent av offerten
    bär tio procent av rabatten. Inköpet rörs inte - det är vad varan kostar.
    """
    fore = sum(r["pris_sek"] for r in rader)
    if not fore:
        return [dict(r) for r in rader]
    andel = procent / 100.0 if procent else (belopp_sek / fore if belopp_sek else 0.0)
    ut = []
    for r in rader:
        ny = dict(r)
        nytt_pris = r["pris_sek"] * (1 - andel)
        ny["pris_sek"] = int(round(nytt_pris))
        kostnad = r["inkop_sek"] * r["antal"]
        # Marginalen är den enda skruven: pris = inköp × (1 + marginal), så marginalen följer priset.
        ny["marginal_procent"] = round((nytt_pris / kostnad - 1) * 100, 4) if kostnad else 0.0
        ut.append(ny)
    return ut


def simulera(v: CrmOfferVersion, procent: float = 0.0, belopp_sek: float = 0.0) -> dict:
    fore = _rader(v)
    efter = rakna_om(fore, procent, belopp_sek)
    sf, se = _summor(fore), _summor(efter)
    rabatt = sf["total_sek"] - se["total_sek"]
    forlust = [r["beskrivning"] for r in efter if r["pris_sek"] < r["inkop_sek"] * r["antal"]]
    return {
        "fore": sf, "efter": se,
        "rabatt_sek": rabatt,
        "rabatt_procent": round(rabatt / sf["total_sek"] * 100, 2) if sf["total_sek"] else 0.0,
        "tb_forandring_sek": se["tb_sek"] - sf["tb_sek"],
        "under_inkop": forlust,
        "rader": [{"post": e["post"], "beskrivning": e["beskrivning"],
                   "pris_fore_sek": f["pris_sek"], "pris_efter_sek": e["pris_sek"],
                   "marginal_fore": f["marginal_procent"], "marginal_efter": e["marginal_procent"]}
                  for f, e in zip(fore, efter)],
    }


def inom_gransen(user: User, sim: dict) -> tuple[bool, str]:
    """Får personen ge det här själv? Svaret följer med skälet, så att det går att visa."""
    g = grans_for(user)
    if sim["under_inkop"]:
        return False, ("priset hamnar under inköp på "
                       + ", ".join(sim["under_inkop"][:3])
                       + " - en förlustaffär avgörs av administratör")
    if g["procent"] is None and g["belopp_sek"] is None:
        return True, "administratör har ingen gräns"
    if g["procent"] is not None and sim["rabatt_procent"] > g["procent"]:
        return False, f"{sim['rabatt_procent']} % är mer än rollens gräns på {g['procent']} %"
    if g["belopp_sek"] is not None and sim["rabatt_sek"] > g["belopp_sek"]:
        return False, (f"{int(sim['rabatt_sek'])} kr är mer än rollens gräns på "
                       f"{int(g['belopp_sek'])} kr")
    return True, f"inom gränsen för {g['roll']}"


def _ny_version(db: Session, v: CrmOfferVersion, rader: list[dict], anteckning: str) -> CrmOfferVersion:
    snap = v.snapshot_json or {}
    payload = {
        "titel": snap.get("titel", ""), "kund": snap.get("kund", ""), "projekt": snap.get("projekt", ""),
        "giltig_till": snap.get("giltig_till", ""), "villkor": snap.get("villkor", ""),
        "internt": anteckning,
        "rader": [{"beskrivning": r["beskrivning"], "rsk": r["rsk"], "antal": r["antal"],
                   "enhet": r["enhet"], "key": r["key"], "timmar": r["timmar"],
                   "inkop_sek": r["inkop_sek"], "marginal_procent": r["marginal_procent"]}
                  for r in rader],
    }
    snapshot, internal = svc.build_snapshot_and_internal(payload)
    svc.assert_snapshot_clean(snapshot)
    ny = CrmOfferVersion(deal_id=v.deal_id, number=svc.next_version_number(db, v.deal_id),
                         status="utkast", snapshot_json=snapshot, internal_json=internal,
                         snapshot_sha256=svc.sha256_of(snapshot), handlaggare=v.handlaggare or "")
    db.add(ny)
    db.flush()
    from . import crm_positioner
    crm_positioner.skapa_rader(db, ny)
    return ny


# --------------------------------------------------------------------------- API
class JusteringIn(BaseModel):
    procent: float = Field(default=0.0, ge=0, le=100)
    belopp_sek: float = Field(default=0.0, ge=0)

    @field_validator("belopp_sek")
    @classmethod
    def _en_i_taget(cls, v, info):
        if v and info.data.get("procent"):
            raise ValueError("ange antingen procent eller belopp, inte båda")
        return v


class BegaranIn(JusteringIn):
    motiv: str = Field(default="", max_length=1000)


def _version(db: Session, user: User, version_id: str) -> CrmOfferVersion:
    v = db.get(CrmOfferVersion, version_id)
    if not v:
        raise HTTPException(404, "Offertversionen finns inte")
    _deal_or_404(db, user, v.deal_id)          # samma åtkomstregel som för affären
    return v


@router.get("/prisanpassning/granser")
def granser(user: User = Depends(current_user)) -> dict:
    return {"din": grans_for(user), "alla": GRANSER, "beslutande": list(BESLUTANDE)}


@router.post("/offers/{version_id}/simulera")
def simulera_api(version_id: str, body: JusteringIn, db: Session = Depends(get_db),
                 user: User = Depends(current_user)) -> dict:
    """Räknar utan att spara. Alla som ser affären får simulera - det är själva poängen."""
    v = _version(db, user, version_id)
    sim = simulera(v, body.procent, body.belopp_sek)
    ok, skal = inom_gransen(user, sim)
    return {**sim, "far_verkstalla": ok, "skal": skal, "grans": grans_for(user)}


@router.post("/offers/{version_id}/prisanpassning", status_code=201)
def begar(version_id: str, body: BegaranIn, db: Session = Depends(get_db),
          user: User = Depends(current_user)) -> dict:
    v = _version(db, user, version_id)
    if not body.procent and not body.belopp_sek:
        raise HTTPException(422, "Ingen anpassning angiven")
    sim = simulera(v, body.procent, body.belopp_sek)
    ok, skal = inom_gransen(user, sim)

    p = CrmPriceAdjustment(
        version_id=v.id, deal_id=v.deal_id, procent=body.procent, belopp_sek=body.belopp_sek,
        rabatt_sek=sim["rabatt_sek"], rabatt_procent=sim["rabatt_procent"],
        tb_fore_sek=sim["fore"]["tb_sek"], tb_efter_sek=sim["efter"]["tb_sek"],
        motiv=body.motiv.strip(), begard_av=user.email, begard_roll=role_of(user),
        status="verkstalld" if ok else "vantar", skal=skal,
    )
    db.add(p)
    db.flush()

    deal = _deal_or_404(db, user, v.deal_id)
    if ok:
        ny = _ny_version(db, v, rakna_om(_rader(v), body.procent, body.belopp_sek),
                         f"Prisanpassning {sim['rabatt_procent']} % av {user.email}: {body.motiv.strip()}")
        p.ny_version_id = ny.id
        svc.log_event(db, deal, "event",
                      f"Prisanpassning verkställd: {int(sim['rabatt_sek'])} kr, version {ny.number}",
                      actor=_owner_user(db, user))
    else:
        svc.log_event(db, deal, "event",
                      f"Prisanpassning begärd: {int(sim['rabatt_sek'])} kr - {skal}",
                      actor=_owner_user(db, user))
    db.commit()
    return _dict(p, sim)


class BeslutIn(BaseModel):
    kommentar: str = Field(default="", max_length=1000)


@router.post("/prisanpassningar/{pid}/godkann")
def godkann(pid: str, body: BeslutIn | None = None, db: Session = Depends(get_db),
            user: User = Depends(current_user)) -> dict:
    p = _vantande(db, user, pid)
    v = db.get(CrmOfferVersion, p.version_id)
    sim = simulera(v, p.procent, p.belopp_sek)
    # Gränsen gäller även den som godkänner: en säljchef kan inte släppa igenom vad som helst.
    ok, skal = inom_gransen(user, sim)
    if not ok:
        raise HTTPException(403, f"Du kan inte godkänna den här: {skal}")

    ny = _ny_version(db, v, rakna_om(_rader(v), p.procent, p.belopp_sek),
                     f"Prisanpassning godkänd av {user.email}: {(body.kommentar if body else '').strip()}")
    p.status = "godkand"
    p.ny_version_id = ny.id
    p.beslutad_av = user.email
    p.beslutad_at = dt.datetime.now(dt.timezone.utc)
    p.kommentar = (body.kommentar if body else "").strip()
    svc.log_event(db, _deal_or_404(db, user, p.deal_id), "event",
                  f"Prisanpassning godkänd av {user.email}: version {ny.number}",
                  actor=_owner_user(db, user))
    db.commit()
    return _dict(p, sim)


@router.post("/prisanpassningar/{pid}/avsla")
def avsla(pid: str, body: BeslutIn | None = None, db: Session = Depends(get_db),
          user: User = Depends(current_user)) -> dict:
    p = _vantande(db, user, pid)
    p.status = "avslagen"
    p.beslutad_av = user.email
    p.beslutad_at = dt.datetime.now(dt.timezone.utc)
    p.kommentar = (body.kommentar if body else "").strip()
    svc.log_event(db, _deal_or_404(db, user, p.deal_id), "event",
                  f"Prisanpassning avslagen av {user.email}", actor=_owner_user(db, user))
    db.commit()
    return _dict(p, None)


def _vantande(db: Session, user: User, pid: str) -> CrmPriceAdjustment:
    p = db.get(CrmPriceAdjustment, pid)
    if not p:
        raise HTTPException(404, "Prisanpassningen finns inte")
    _deal_or_404(db, user, p.deal_id)
    if role_of(user) not in BESLUTANDE:
        raise HTTPException(403, "Bara säljchef eller administratör avgör en prisanpassning")
    # Fyra ögon: den som bad om rabatten avgör den inte själv, oavsett roll.
    if p.begard_av == user.email:
        raise HTTPException(403, "Du kan inte avgöra din egen begäran")
    if p.status != "vantar":
        raise HTTPException(409, f"Prisanpassningen är redan {p.status}")
    return p


@router.get("/offers/{version_id}/prisanpassningar")
def lista(version_id: str, db: Session = Depends(get_db),
          user: User = Depends(current_user)) -> dict:
    v = _version(db, user, version_id)
    rader = (db.query(CrmPriceAdjustment)
             .filter(CrmPriceAdjustment.version_id == v.id)
             .order_by(CrmPriceAdjustment.created_at.desc()).all())
    return {"poster": [_dict(p, None) for p in rader],
            "vantar": sum(1 for p in rader if p.status == "vantar")}


@router.get("/prisanpassningar")
def kon(db: Session = Depends(get_db), user: User = Depends(current_user)) -> dict:
    """De som ligger och väntar på beslut - säljchefens kö."""
    if role_of(user) not in BESLUTANDE:
        raise HTTPException(403, "Bara säljchef eller administratör ser kön")
    rader = (db.query(CrmPriceAdjustment).filter(CrmPriceAdjustment.status == "vantar")
             .order_by(CrmPriceAdjustment.created_at.desc()).all())
    # Egna begäranden syns i kön men går inte att avgöra, så det märks ut i stället för att döljas.
    return {"poster": [{**_dict(p, None), "min_egen": p.begard_av == user.email} for p in rader],
            "antal": len(rader),
            "att_avgora": sum(1 for p in rader if p.begard_av != user.email)}


def _dict(p: CrmPriceAdjustment, sim: dict | None) -> dict:
    d = {
        "id": p.id, "version_id": p.version_id, "deal_id": p.deal_id,
        "procent": p.procent, "belopp_sek": p.belopp_sek,
        "rabatt_sek": p.rabatt_sek, "rabatt_procent": p.rabatt_procent,
        "tb_fore_sek": p.tb_fore_sek, "tb_efter_sek": p.tb_efter_sek,
        "motiv": p.motiv, "status": p.status, "skal": p.skal,
        "begard_av": p.begard_av, "begard_roll": p.begard_roll,
        "beslutad_av": p.beslutad_av, "kommentar": p.kommentar,
        "ny_version_id": p.ny_version_id,
    }
    if sim:
        d["simulering"] = sim
    return d
