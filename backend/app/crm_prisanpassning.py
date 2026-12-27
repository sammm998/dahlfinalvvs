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


GRANS_NYCKEL = "crm:granser"
KASSA_NYCKEL = "crm:krigskassa"


def granser(db: Session | None = None) -> dict[str, dict[str, float | None]]:
    """07.08, 01.15: gränserna är en inställning. Koden har bara startvärdena."""
    ut = {k: dict(v) for k, v in GRANSER.items()}
    if db is not None:
        from .db import ServiceSetting
        row = db.get(ServiceSetting, GRANS_NYCKEL)
        for roll, g in ((row.value or {}).get("granser") or {}).items() if row else []:
            if roll in ut:
                ut[roll] = {"procent": g.get("procent"), "belopp_sek": g.get("belopp_sek")}
    return ut


def grans_for(user: User, db: Session | None = None) -> dict:
    gs = granser(db)
    g = gs.get(role_of(user), gs["kalkylator"])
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
            "kalkylgrupp": str(i.get("kalkylgrupp", "") or ""), "fabrikat": str(i.get("fabrikat", "") or ""),
        })
    return ut


def _summor(rader: list[dict]) -> dict:
    total = sum(r["pris_sek"] for r in rader)
    inkop = sum(r["inkop_sek"] * r["antal"] for r in rader)
    tb = total - inkop
    return {"total_sek": int(round(total)), "inkop_sek": int(round(inkop)),
            "tb_sek": int(round(tb)), "tg_procent": round(tb / total * 100, 1) if total else 0.0}


def rakna_om(rader: list[dict], procent: float = 0.0, belopp_sek: float = 0.0, kalkylgrupp: str = "") -> list[dict]:
    """Sänker priset med en andel eller ett belopp, jämnt över raderna, och äter marginalen.

    Beloppet fördelas i proportion till radens pris, så att en rad som är tio procent av offerten
    bär tio procent av rabatten. Inköpet rörs inte - det är vad varan kostar.
    """
    # 07.04, 06.12: med kalkylgrupp gäller anpassningen bara gruppens rader; övriga lämnas som de är
    berors = [r for r in rader if not kalkylgrupp or r.get("kalkylgrupp") == kalkylgrupp]
    fore = sum(r["pris_sek"] for r in berors)
    if not fore:
        return [dict(r) for r in rader]
    andel = procent / 100.0 if procent else (belopp_sek / fore if belopp_sek else 0.0)
    ut = []
    for r in rader:
        ny = dict(r)
        if kalkylgrupp and r.get("kalkylgrupp") != kalkylgrupp:
            ut.append(ny)
            continue
        nytt_pris = r["pris_sek"] * (1 - andel)
        ny["pris_sek"] = int(round(nytt_pris))
        kostnad = r["inkop_sek"] * r["antal"]
        # Marginalen är den enda skruven: pris = inköp × (1 + marginal), så marginalen följer priset.
        ny["marginal_procent"] = round((nytt_pris / kostnad - 1) * 100, 4) if kostnad else 0.0
        ut.append(ny)
    return ut


def kalkylgrupper(v: CrmOfferVersion) -> list[dict]:
    g: dict[str, int] = {}
    for r in _rader(v):
        if r.get("kalkylgrupp"):
            g[r["kalkylgrupp"]] = g.get(r["kalkylgrupp"], 0) + r["pris_sek"]
    return [{"kalkylgrupp": k, "pris_sek": p} for k, p in sorted(g.items())]


def simulera(v: CrmOfferVersion, procent: float = 0.0, belopp_sek: float = 0.0, kalkylgrupp: str = "") -> dict:
    fore = _rader(v)
    if kalkylgrupp and not any(r.get("kalkylgrupp") == kalkylgrupp for r in fore):
        raise HTTPException(422, f"Kalkylgruppen {kalkylgrupp} finns inte på offerten")
    efter = rakna_om(fore, procent, belopp_sek, kalkylgrupp)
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


def inom_gransen(user: User, sim: dict, db: Session | None = None) -> tuple[bool, str]:
    """Får personen ge det här själv? Svaret följer med skälet, så att det går att visa."""
    g = grans_for(user, db)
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
                   "inkop_sek": r["inkop_sek"], "marginal_procent": r["marginal_procent"],
                   "kalkylgrupp": r.get("kalkylgrupp", ""), "fabrikat": r.get("fabrikat", "")}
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
    nya = crm_positioner.skapa_rader(db, ny)
    _behall_alternativ(db, v, nya)
    return ny


def _behall_alternativ(db: Session, v: CrmOfferVersion, nya: list) -> None:
    """Alternativen (steg 9, prefab U2/G2) och "ej offererad" följer med till den prisanpassade versionen.

    Utan det försvann alternativen när priset anpassades, och kunden kunde inte längre kryssa dem (steg 16).
    Ett alternativ får samma procentuella ändring som sin föreskrivna position.
    """
    from .crm_models import CrmOfferLine
    gamla = db.query(CrmOfferLine).filter(CrmOfferLine.version_id == v.id).all()
    bas_gammal = {r.pos: r for r in gamla if not r.alternativ_till}
    ny_per_id = {r.pos_id: r for r in nya}
    for g in bas_gammal.values():
        n = ny_per_id.get(g.pos_id)
        if n is not None and g.ej_offererad:
            n.ej_offererad = True
    for a in (r for r in gamla if r.alternativ_till):
        bas = bas_gammal.get(a.alternativ_till)
        n = ny_per_id.get(bas.pos_id) if bas is not None else None
        if n is None:
            continue
        kvot = (n.pris_sek / bas.pris_sek) if bas.pris_sek else 1.0
        db.add(CrmOfferLine(version_id=n.version_id, pos=f"{n.pos}.{a.pos.split('.')[-1]}", pos_id=a.pos_id,
                            nyckel=a.nyckel, rsk=a.rsk, beskrivning=a.beskrivning, antal=a.antal, enhet=a.enhet,
                            pris_sek=int(round(a.pris_sek * kvot)), alternativ_till=n.pos, fabrikat=a.fabrikat,
                            alternativgrupp=a.alternativgrupp, varugrupp=a.varugrupp))


# --------------------------------------------------------------------------- API
class JusteringIn(BaseModel):
    procent: float = Field(default=0.0, ge=0, le=100)
    belopp_sek: float = Field(default=0.0, ge=0)
    kalkylgrupp: str = Field(default="", max_length=64)

    @field_validator("belopp_sek")
    @classmethod
    def _en_i_taget(cls, v, info):
        if v and info.data.get("procent"):
            raise ValueError("ange antingen procent eller belopp, inte båda")
        return v


class BegaranIn(JusteringIn):
    motiv: str = Field(default="", max_length=1000)
    ur_krigskassa: bool = False          # 07.06: äska ur projektkrigskassan


def _version(db: Session, user: User, version_id: str) -> CrmOfferVersion:
    v = db.get(CrmOfferVersion, version_id)
    if not v:
        raise HTTPException(404, "Offertversionen finns inte")
    _deal_or_404(db, user, v.deal_id)          # samma åtkomstregel som för affären
    return v


@router.get("/prisanpassning/granser")
def granser_api(db: Session = Depends(get_db), user: User = Depends(current_user)) -> dict:
    return {"din": grans_for(user, db), "alla": granser(db), "beslutande": list(BESLUTANDE)}


class GransIn(BaseModel):
    procent: float | None = Field(default=None, ge=0, le=100)
    belopp_sek: float | None = Field(default=None, ge=0)


class GranserIn(BaseModel):
    granser: dict[str, GransIn]


@router.put("/prisanpassning/granser")
def satt_granser(body: GranserIn, db: Session = Depends(get_db), user: User = Depends(current_user)) -> dict:
    """07.08: administratören ändrar beloppsgränserna utan kodändring. Varje ändring loggas med vem och när."""
    if role_of(user) != "admin":
        raise HTTPException(403, "Bara administratör ändrar beloppsgränserna")
    okanda = [r for r in body.granser if r not in GRANSER]
    if okanda:
        raise HTTPException(422, "Okända roller: " + ", ".join(okanda))
    from .db import ServiceSetting
    row = db.get(ServiceSetting, GRANS_NYCKEL)
    nu = {k: v.model_dump() for k, v in body.granser.items()}
    historik = list((row.value or {}).get("historik") or []) if row else []
    historik.append({"av": user.email, "at": dt.datetime.now(dt.timezone.utc).isoformat(), "granser": nu})
    varde = {"granser": {**((row.value or {}).get("granser") or {} if row else {}), **nu}, "historik": historik[-50:]}
    if row is None:
        db.add(ServiceSetting(key=GRANS_NYCKEL, value=varde, note="Beloppsgränser för prisanpassning per roll (07.08)"))
    else:
        row.value = varde
    db.commit()
    return {"alla": granser(db), "version": len(historik)}


@router.post("/offers/{version_id}/simulera")
def simulera_api(version_id: str, body: JusteringIn, db: Session = Depends(get_db),
                 user: User = Depends(current_user)) -> dict:
    """Räknar utan att spara. Alla som ser affären får simulera - det är själva poängen."""
    v = _version(db, user, version_id)
    sim = simulera(v, body.procent, body.belopp_sek, body.kalkylgrupp)
    ok, skal = inom_gransen(user, sim, db)
    return {**sim, "far_verkstalla": ok, "skal": skal, "grans": grans_for(user, db),
            "kalkylgrupper": kalkylgrupper(v), "krigskassa": kassa(db)}


@router.post("/offers/{version_id}/prisanpassning", status_code=201)
def begar(version_id: str, body: BegaranIn, db: Session = Depends(get_db),
          user: User = Depends(current_user)) -> dict:
    v = _version(db, user, version_id)
    if not body.procent and not body.belopp_sek:
        raise HTTPException(422, "Ingen anpassning angiven")
    sim = simulera(v, body.procent, body.belopp_sek, body.kalkylgrupp)
    ok, skal = inom_gransen(user, sim, db)
    if body.ur_krigskassa:
        # 07.06: pengar ur krigskassan äskas alltid, med belopp och motivering, och måste rymmas i kassan
        if len(body.motiv.strip()) < 3:
            raise HTTPException(422, "Skriv en motivering när du äskar ur krigskassan")
        k = kassa(db)
        if k["tilldelat_sek"] is None:
            raise HTTPException(409, "Ingen krigskassa är tilldelad")
        if sim["rabatt_sek"] > k["tillgangligt_sek"]:
            raise HTTPException(409, f"Krigskassan räcker inte: {int(k['tillgangligt_sek'])} kr kvar")
        ok, skal = False, "äskat ur projektkrigskassan"

    p = CrmPriceAdjustment(
        version_id=v.id, deal_id=v.deal_id, procent=body.procent, belopp_sek=body.belopp_sek,
        rabatt_sek=sim["rabatt_sek"], rabatt_procent=sim["rabatt_procent"],
        tb_fore_sek=sim["fore"]["tb_sek"], tb_efter_sek=sim["efter"]["tb_sek"],
        motiv=body.motiv.strip(), begard_av=user.email, begard_roll=role_of(user),
        status="verkstalld" if ok else "vantar", skal=skal,
        kalkylgrupp=body.kalkylgrupp, ur_krigskassa=body.ur_krigskassa,
    )
    db.add(p)
    db.flush()

    deal = _deal_or_404(db, user, v.deal_id)
    if ok:
        ny = _ny_version(db, v, rakna_om(_rader(v), body.procent, body.belopp_sek, body.kalkylgrupp),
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
    sim = simulera(v, p.procent, p.belopp_sek, p.kalkylgrupp)
    # Gränsen gäller även den som godkänner: en säljchef kan inte släppa igenom vad som helst.
    ok, skal = inom_gransen(user, sim, db)
    if not ok:
        raise HTTPException(403, f"Du kan inte godkänna den här: {skal}")

    ny = _ny_version(db, v, rakna_om(_rader(v), p.procent, p.belopp_sek, p.kalkylgrupp),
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
        "kalkylgrupp": p.kalkylgrupp, "ur_krigskassa": bool(p.ur_krigskassa),
        "fraga": p.fraga, "svar": p.svar,
    }
    if sim:
        d["simulering"] = sim
    return d


# --------------------------------------------------------------------------- fråga (07.09)
class FragaIn(BaseModel):
    text: str = Field(min_length=2, max_length=1000)


@router.post("/prisanpassningar/{pid}/fraga")
def fraga(pid: str, body: FragaIn, db: Session = Depends(get_db), user: User = Depends(current_user)) -> dict:
    """Godkännaren frågar i stället för att avgöra. Begäran väntar kvar, och den som bad får en uppgift."""
    p = _vantande(db, user, pid)
    p.fraga = body.text.strip()
    p.svar = ""
    deal = _deal_or_404(db, user, p.deal_id)
    from .crm_models import CrmTask
    fragad = db.query(User).filter(User.email == p.begard_av).first()
    if fragad is not None:
        db.add(CrmTask(deal_id=deal.id, owner_id=fragad.id, rule="prisanpassning_fraga",
                       title=f"Fråga om prisanpassningen på {deal.title}: {p.fraga}"[:255]))
    svc.log_event(db, deal, "event", f"Fråga om prisanpassningen från {user.email}: {p.fraga}", actor=_owner_user(db, user))
    db.commit()
    return _dict(p, None)


@router.post("/prisanpassningar/{pid}/svar")
def svara(pid: str, body: FragaIn, db: Session = Depends(get_db), user: User = Depends(current_user)) -> dict:
    p = db.get(CrmPriceAdjustment, pid)
    if p is None:
        raise HTTPException(404, "Prisanpassningen finns inte")
    deal = _deal_or_404(db, user, p.deal_id)
    if p.status != "vantar" or not p.fraga:
        raise HTTPException(409, "Det finns ingen öppen fråga att svara på")
    if user.email != p.begard_av and user.id != deal.owner_id:
        raise HTTPException(403, "Bara den som bad om anpassningen svarar")
    p.svar = body.text.strip()
    svc.log_event(db, deal, "event", f"Svar om prisanpassningen: {p.svar}", actor=_owner_user(db, user))
    db.commit()
    return _dict(p, None)


# --------------------------------------------------------------------------- krigskassan (07.06, 07.12)
def kassa(db: Session) -> dict:
    """Tilldelat, reserverat (väntande äskanden) och använt (godkända äskanden)."""
    from .db import ServiceSetting
    row = db.get(ServiceSetting, KASSA_NYCKEL)
    tilldelat = (row.value or {}).get("tilldelat_sek") if row else None
    rader = db.query(CrmPriceAdjustment).filter(CrmPriceAdjustment.ur_krigskassa.is_(True)).all()
    reserverat = sum(p.rabatt_sek for p in rader if p.status == "vantar")
    anvant = sum(p.rabatt_sek for p in rader if p.status in ("godkand", "verkstalld"))
    return {"tilldelat_sek": tilldelat, "reserverat_sek": int(reserverat), "anvant_sek": int(anvant),
            "tillgangligt_sek": int((tilldelat or 0) - reserverat - anvant),
            "period": (row.value or {}).get("period", "") if row else ""}


@router.get("/krigskassa")
def las_kassa(db: Session = Depends(get_db), user: User = Depends(current_user)) -> dict:
    return kassa(db)


class KassaIn(BaseModel):
    tilldelat_sek: int = Field(ge=0)
    period: str = Field(default="", max_length=32)


@router.put("/krigskassa")
def satt_kassa(body: KassaIn, db: Session = Depends(get_db), user: User = Depends(current_user)) -> dict:
    if role_of(user) not in BESLUTANDE:
        raise HTTPException(403, "Bara säljchef eller administratör tilldelar krigskassan")
    from .db import ServiceSetting
    row = db.get(ServiceSetting, KASSA_NYCKEL)
    varde = {"tilldelat_sek": body.tilldelat_sek, "period": body.period, "satt_av": user.email}
    if row is None:
        db.add(ServiceSetting(key=KASSA_NYCKEL, value=varde, note="Projektkrigskassan (07.06, 07.12)"))
    else:
        row.value = varde
    db.commit()
    return kassa(db)
