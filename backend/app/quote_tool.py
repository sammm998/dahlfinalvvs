"""Offertverktyget: en radbaserad arbetsvy för offerten.

Ersätter arbetet i Excel och Prixel. En offert får ett offert-ID när den startas, och ID:t följer den hela vägen: genom
importen ur projektets analys (beskrivning, ritningar, radiatorer), genom handläggarens rader, versioner och
godkännande, ut till kunden (PDF, Excel, webblänk via CRM:et) och in i CRM:ets affär.

Två vägar in:
    ur projektet   POST /api/offert {project_id}    raderna importeras ur projektets analys, allt eller valda delar
    direkt         POST /api/offert {titel}          D1-D4: starta, välj kund, bygg raderna för hand, simulera rabatter

    GET    /api/offert                              offerterna jag ser
    POST   /api/offert                              starta (D1)
    GET    /api/offert/kunder?q=                    kunderna att välja bland (D2), med om rabattmatris finns
    GET    /api/offert/regler                       reglerna för rör utan känt material (system -> material)
    PUT    /api/offert/regler                       ändra reglerna (admin, säljchef)
    GET    /api/offert/{id}                          offerten räknad, med steg och nästa steg
    PATCH  /api/offert/{id}                          huvudet: kund, försättsblad, gruppering, extra rabatt, valgrupper
    PUT    /api/offert/{id}/rader                    raderna som de står i arbetsvyn (D3)
    POST   /api/offert/{id}/berakna                  räkna utan att spara (D4, simulera)
    POST   /api/offert/{id}/kontrollera              markera rader som kontrollerade
    POST   /api/offert/{id}/godkann                  godkänn när alla rader är kontrollerade
    GET    /api/offert/{id}/kallor                   vad i projektet som går att importera
    POST   /api/offert/{id}/import                   importera ur projektet (en ny import blir en ny version)
    GET    /api/offert/{id}/versioner                versionerna
    POST   /api/offert/{id}/versioner                spara en version
    GET    /api/offert/{id}/jamfor?a=&b=             vad som ändrats mellan två versioner (b=nu: offerten nu)
    POST   /api/offert/{id}/crm                      lägg offerten som offertversion på CRM-affären (kundens version)
    GET    /api/offert/{id}/export.{xlsx|pdf}        kundens version med försättsblad; intern=1 ger Excel med allt
"""
from __future__ import annotations

import datetime as dt
import html as _html
import io
import json
import math
import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from . import offers as O
from . import quote_calc as Q
from . import quote_match as QM
from .auth import current_user
from .db import Drawing, Offer, OfferVersion, Project, ServiceSetting, TechSpec, User, get_db

router = APIRouter(prefix="/api/offert", tags=["offertverktyg"])
SER_ALLA = {"admin", "säljchef", "kalkylator"}
REGEL_NYCKEL = "offert:regler"
NUMMER_NYCKEL = "offert:nummer"

# Kunder med rabattmatris i motorns data (samma kunder som motorns Kalkyl visar): testkundens matris, och två
# simulerade kunder som är testkundens matris med en avvikelse i procentenheter. Matrisen ligger i motorns privata
# datakatalog (rabatter.json), aldrig i koden.
MOTOR_KUNDER = [("261120", "Testkund – Prisfil 261120", 0.0), ("100245", "Rörfirma Syd AB (simulerad)", -3.0),
                ("100877", "VVS-Bolaget Mälardalen (simulerad)", 2.0)]

# Regler för rör vars material inte står i underlaget: systemet avgör materialet. Ett förslag, aldrig ett beslut -
# raden flaggas så att handläggaren ser att artikeln kom ur en regel.
STANDARDREGLER = [
    {"system": r"^(S|SP|SV|SPI|SL|SR)\d*", "klass": "pp", "benamning": "Spillvattenrör", "utesluta": r"TRYCK|MARK"},
    {"system": r"^(D|DV|DR|DRÄN)\d*", "klass": "pp", "benamning": "Dagvattenrör", "utesluta": r"TRYCK"},
    {"system": r"^(KV|VV|VVC|TKV|TVV)\d*", "klass": "koppar", "benamning": "Tappvattenrör"},
    {"system": r"^(VS|VP|VÅ|KB|KM|VK)\d*", "klass": "stal", "benamning": "Värme- och kylrör"},
]


# ---------------------------------------------------------------- data: priser, kunder, regler
_MOTOR_ART: dict[str, dict[str, Any]] | None = None


def _motor_fil(namn: str):
    from .motor_proxy import _resolve_app_file
    p = _resolve_app_file(f"data/{namn}")
    return p if p is not None and p.is_file() else None


def motor_artiklar() -> dict[str, dict[str, Any]]:
    """Motorns artikelregister (artnr, benämning, rabattgrupp, enhet, bruttopris), läst en gång."""
    global _MOTOR_ART
    if _MOTOR_ART is None:
        out: dict[str, dict[str, Any]] = {}
        p = _motor_fil("artiklar.json")
        if p is not None:
            try:
                for a in json.loads(p.read_text(encoding="utf-8")):
                    if a and a[0] and str(a[0]) not in out:
                        out[str(a[0])] = {"a": str(a[0]), "n": a[1] if len(a) > 1 else "", "k": a[2] if len(a) > 2 else "",
                                          "e": (a[3] if len(a) > 3 else "st") or "st", "p": a[4] if len(a) > 4 else None}
            except Exception:                                  # noqa: BLE001 - utan registret används prislistan
                out = {}
        _MOTOR_ART = out
    return _MOTOR_ART


def _motor_matris() -> dict[str, float]:
    p = _motor_fil("rabatter.json")
    if p is None:
        return {}
    try:
        return {r[0]: float(r[2]) for r in json.loads(p.read_text(encoding="utf-8")) if r and r[0] and r[2] is not None}
    except Exception:                                          # noqa: BLE001
        return {}


def villkor(kundnr: str) -> dict[str, Any] | None:
    """Kundens rabattmatris: kundregistret ur prisfilen först, sedan motorns kunder, annars prisfilens grundrabatter."""
    t = O.customer_terms(kundnr) if kundnr else None
    if t is not None:
        return {**t, "kalla": "kundregistret (prisfilen)"}
    for nr, namn, adj in MOTOR_KUNDER:
        if nr == kundnr:
            m = _motor_matris()
            if m:
                return {"kundnr": nr, "namn": namn, "rabatter": {g: max(0.0, min(90.0, p + adj)) for g, p in m.items()},
                        "netto": {}, "grundrabatter": O.base_discounts(), "bonus": None,
                        "kalla": "motorns rabattmatris" + (f" {adj:+g} %-enheter" if adj else "")}
    if O.base_discounts():
        return {"kundnr": kundnr, "namn": "", "rabatter": {}, "netto": {}, "grundrabatter": O.base_discounts(),
                "kalla": "prisfilens grundrabatter"}
    return None


def _inkop() -> dict[str, float]:
    return {r["rsk"]: r["pris"] for r in O.data("inkopspriser") if r.get("pris") is not None}


def prisfunktion(kundnr: str):
    """pris(rsk) -> brutto, rabatt, netto, inköp och benämning, med kundens villkor. Prislistan går före motorns
    artikelregister; en artikel som bara finns i registret prissätts ur registrets bruttopris."""
    from vvs_engine.offer import customer_price
    from vvs_engine.tb.rsk import normalize as rsk_norm
    bok = O._book()
    motor = motor_artiklar()
    t = villkor(kundnr)
    ink = _inkop()

    def pris(rsk: str) -> dict[str, Any]:
        k = rsk_norm(rsk) or rsk
        r = bok.get(k) or bok.get(rsk)
        if (r is None or r.get("p") is None) and (motor.get(rsk) or motor.get(k)):
            m = motor.get(rsk) or motor.get(k)
            r = {**(r or {}), "a": m["a"], "n": (r or {}).get("n") or m["n"], "p": m["p"], "k": (r or {}).get("k") or m["k"],
                 "e": (r or {}).get("e") or m["e"]}
        if r is None:
            return {}
        p = customer_price(k, {k: r}, t)
        return {**p, "inkop": ink.get(k), "namn": r.get("n") or "", "enhet": r.get("e") or ""}
    return pris


def regler(db: Session) -> list[dict[str, str]]:
    row = db.get(ServiceSetting, REGEL_NYCKEL)
    v = ((row.value or {}).get("v") if row else None) or STANDARDREGLER
    return [{**r, "utesluta": r.get("utesluta") or next((x.get("utesluta") for x in STANDARDREGLER
                                                           if x["system"] == r.get("system")), None)}
            for r in v if isinstance(r, dict) and r.get("system") and r.get("klass")]


def regelartikel(system: str, dn: int | None, regellista: list[dict[str, str]]) -> dict[str, Any] | None:
    """Ett rör ur katalogen enligt systemets regel, i rätt dimension. None när ingen regel passar eller inget rör finns."""
    from . import calc as C
    for rg in regellista:
        try:
            if not re.match(rg["system"], system or "", re.I):
                continue
        except re.error:
            continue
        klass = rg["klass"] if rg["klass"] in C._CLASS else None
        if klass is None:
            return None
        hits = C._find_articles([klass], dn, klass=klass, limit=1, utesluta=rg.get("utesluta") or None) if dn else []
        return {"regel": rg, "artikel": hits[0] if hits else None}
    return None


# ---------------------------------------------------------------- åtkomst och numrering
def _roll(u: User) -> str:
    r = u.role or "member"
    return "säljare" if r == "member" else r


def _offert(db: Session, user: User, oid: str) -> tuple[Offer, Project]:
    o = db.get(Offer, oid)
    if o is None or not (o.settings or {}).get("verktyg"):
        raise HTTPException(404, "Offerten finns inte")
    p = db.get(Project, o.project_id)
    if p is None or (p.owner_id != user.id and _roll(user) not in SER_ALLA):
        raise HTTPException(404, "Offerten finns inte")
    return o, p


def nytt_nummer(db: Session) -> str:
    """Löpnummer per år: 27-00001. Versionen läggs till när offerten lämnas (27-00001-02)."""
    yy = dt.date.today().strftime("%y")
    row = db.get(ServiceSetting, NUMMER_NYCKEL)
    v = dict((row.value or {}).get("v") or {}) if row else {}
    n = int(v.get(yy) or 0) + 1
    v[yy] = n
    if row is None:
        db.add(ServiceSetting(key=NUMMER_NYCKEL, value={"v": v}, note="Offertverktygets löpnummer per år"))
    else:
        row.value = {"v": v}
        flag_modified(row, "value")
    return f"{yy}-{n:05d}"


HUVUD = ("kund_namn", "kund_adress", "kund_referens", "kund_epost", "projekt", "projekt_ort", "underlag_typ",
         "underlag_datum", "underlag_upprattat_av", "giltig_till", "leveransbestammelse", "betalningsvillkor",
         "leveranstid", "handlaggare", "saljare", "filial", "egen_text")
UNDERLAG_TEXT = {
    "förfrågningsunderlag": "Offerten bygger på förfrågningsunderlaget. Mängder och artiklar är lästa ur underlaget och "
                            "behöver stämmas av mot de slutliga handlingarna innan beställning.",
    "bygghandling": "Offerten bygger på bygghandlingen med angivet datum. Ändringar i handlingarna efter det datumet "
                    "ingår inte och offereras separat.",
    "granskningshandling": "Offerten bygger på en granskningshandling, som kan komma att ändras. Priser och mängder "
                           "gäller den version som anges här.",
}
REKOMMENDATION = ("Gå gärna igenom alternativen och tillvalen innan beställning - de är prissatta var för sig så att "
                  "det går att välja det som passar projektet bäst.")


def _standardhuvud(user: User) -> dict[str, str]:
    d = dt.date.today()
    return {"underlag_typ": "förfrågningsunderlag", "giltig_till": (d + dt.timedelta(days=30)).isoformat(),
            "leveransbestammelse": "Fritt levererat enligt överenskommelse", "betalningsvillkor": "30 dagar netto",
            "handlaggare": user.name or user.email or "", "saljare": "", "leveranstid": "Enligt överenskommelse"}


def _berakna(o: Offer, rows: list[dict[str, Any]] | None = None, st: dict[str, Any] | None = None) -> dict[str, Any]:
    st = st if st is not None else (o.settings or {})
    return Q.berakna(rows if rows is not None else (o.rows or []), st, prisfunktion(o.customer_no))


def _crm_deal(db: Session, o: Offer):
    from .crm_models import CrmDeal
    did = (o.settings or {}).get("crm_deal_id")
    return db.get(CrmDeal, did) if did else None


def _crm_kund(db: Session, kundnr: str, namn: str):
    from .crm_models import CrmCustomer
    if not kundnr and not namn:
        return None
    c = db.query(CrmCustomer).filter(CrmCustomer.motor_customer_id == kundnr).first() if kundnr else None
    if c is None and namn:
        c = db.query(CrmCustomer).filter(CrmCustomer.name == namn).first()
    if c is None and kundnr:
        c = CrmCustomer(name=namn or f"Kund {kundnr}", motor_customer_id=kundnr)
        db.add(c)
        db.flush()
    return c


def _registrera_crm(db: Session, o: Offer, user: User, total: float | None = None) -> None:
    """Offerten finns som affär i CRM:et från start (steget Kalkyl pågår), med offert-ID:t i titeln."""
    from . import crm_service as svc
    from .crm_models import CrmDeal
    st = dict(o.settings or {})
    deal = _crm_deal(db, o)
    kund = _crm_kund(db, o.customer_no, o.customer_name)
    titel = f"{o.number} {o.title}".strip()[:255]
    if deal is None:
        deal = CrmDeal(owner_id=user.id, customer_id=kund.id if kund else None, title=titel, scope="VVS",
                       stage="Kalkyl pågår", probability=dict(svc.STAGES).get("Kalkyl pågår", 20))
        db.add(deal)
        db.flush()
        svc.log_event(db, deal, "event", f"Offert {o.number} startad i offertverktyget", actor=user.email or "")
        st["crm_deal_id"] = deal.id
        o.settings = st
        flag_modified(o, "settings")
    else:
        deal.title = titel
        if kund is not None:
            deal.customer_id = kund.id
    if total is not None:
        deal.value_sek = int(round(total))
    deal.updated_at = dt.datetime.now(dt.timezone.utc)
    from . import salesforce
    salesforce.koa(db, deal, o.number or "")


STEG = [("start", "Starta offerten"), ("kund", "Välj kund"), ("rader", "Lägg in raderna (importera eller för hand)"),
        ("priser", "Alla rader som räknas har pris"), ("kontroll", "Kontrollera raderna"), ("godkand", "Godkänn offerten"),
        ("crm", "Lämna offerten via CRM (PDF, Excel, webblänk)")]


def _steg(o: Offer, t: dict[str, Any]) -> tuple[list[dict[str, Any]], str]:
    st = o.settings or {}
    a = t.get("antal") or {}
    klart = {"start": True, "kund": bool(o.customer_no or o.customer_name), "rader": a.get("rader", 0) > 0,
             "priser": a.get("rader", 0) > 0 and a.get("utan_pris", 0) == 0, "kontroll": bool(t.get("klar_for_godkannande")),
             "godkand": bool(st.get("godkand")), "crm": bool(st.get("crm_version_id"))}
    steg = [{"id": k, "text": txt, "klart": klart[k]} for k, txt in STEG]
    nasta = next((s["text"] for s in steg if not s["klart"]), "Klar")
    return steg, nasta


def _ut(db: Session, o: Offer, p: Project, intern: bool = True, calc: dict[str, Any] | None = None) -> dict[str, Any]:
    c = calc or _berakna(o)
    rows, t = (c["rows"], c["totals"]) if intern else Q.for_kund(c["rows"], c["totals"])
    steg, nasta = _steg(o, c["totals"])
    st = dict(o.settings or {})
    vers = db.query(OfferVersion).filter(OfferVersion.offer_id == o.id).order_by(OfferVersion.version).all()
    tv = villkor(o.customer_no) if o.customer_no else None
    return {"id": o.id, "nummer": o.number, "titel": o.title, "kind": o.kind, "project_id": o.project_id,
            "projekt": p.name, "kundnr": o.customer_no, "kundnamn": o.customer_name,
            "villkor": None if tv is None else {"kalla": tv.get("kalla"), "rabattgrupper": len(tv.get("rabatter") or {}),
                                                "nettopriser": len(tv.get("netto") or {})},
            "settings": st, "rows": rows, "totals": t, "steg": steg, "nasta_steg": nasta,
            "versioner": [{"id": v.id, "version": v.version, "note": v.note, "created_at": v.created_at,
                           "created_by": v.created_by, "total": (v.totals or {}).get("ordinarie", {}).get("total")} for v in vers],
            "updated_at": o.updated_at}


# ---------------------------------------------------------------- start, lista, kunder, regler
class StartIn(BaseModel):
    titel: str = Field(default="", max_length=255)
    project_id: str = ""
    kundnr: str = Field(default="", max_length=64)
    kundnamn: str = Field(default="", max_length=255)
    kind: str = "materialoffert"
    importera: bool = True


@router.get("")
def lista(user: User = Depends(current_user), db: Session = Depends(get_db)):
    q = db.query(Offer, Project).join(Project, Offer.project_id == Project.id)
    if _roll(user) not in SER_ALLA:
        q = q.filter(Project.owner_id == user.id)
    out = []
    for o, p in q.order_by(Offer.updated_at.desc()).limit(500).all():
        st = o.settings or {}
        if not st.get("verktyg"):
            continue
        out.append({"id": o.id, "nummer": o.number, "titel": o.title, "kundnamn": o.customer_name, "kundnr": o.customer_no,
                    "projekt": p.name, "project_id": p.id, "kind": o.kind, "total": st.get("senaste_total"),
                    "godkand": bool(st.get("godkand")), "i_crm": bool(st.get("crm_version_id")), "updated_at": o.updated_at,
                    "antal": st.get("senaste_antal") or {}})
    return {"offerter": out}


@router.post("", status_code=201)
def starta(body: StartIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if body.project_id:
        p = db.get(Project, body.project_id)
        if p is None or (p.owner_id != user.id and _roll(user) not in SER_ALLA):
            raise HTTPException(404, "Projektet finns inte")
    else:
        if not body.titel.strip():
            raise HTTPException(422, "Ge offerten ett namn")
        p = Project(owner_id=user.id, name=body.titel.strip()[:255], description="Direkt offert ur offertverktyget")
        db.add(p)
        db.flush()
    kind = body.kind if body.kind in ("materialoffert", "kalkyloffert") else "materialoffert"
    st = {"verktyg": True, "gruppering": "system", "extra": {}, "valgrupper": {}, "normtider": kind == "kalkyloffert",
          "timpris": 0, "huvud": {**_standardhuvud(user), "projekt": p.name}}
    o = Offer(project_id=p.id, number=nytt_nummer(db), kind=kind, title=(body.titel.strip() or p.name)[:255],
              customer_no=body.kundnr.strip(), customer_name=body.kundnamn.strip(), sources=[], settings=st, rows=[],
              created_by=user.email or "")
    t = villkor(o.customer_no) if o.customer_no else None
    if t and t.get("namn") and not o.customer_name:
        o.customer_name = t["namn"]
    db.add(o)
    db.flush()
    if body.project_id and body.importera and _har_underlag(db, p.id):
        _importera(db, o, p, ImportIn(), user)
    _registrera_crm(db, o, user, _berakna(o)["totals"]["ordinarie"]["total"])
    db.commit()
    return _ut(db, o, p)


class ForslagIn(BaseModel):
    text: str = Field(default="", max_length=8000)
    name: str = Field(default="", max_length=500)
    code: str = Field(default="", max_length=64)
    manufacturer: str = Field(default="", max_length=120)


@router.post("/forslag")
def forslag(body: ForslagIn, user: User = Depends(current_user)):
    """Artikelförslag för en position, ur regelmatchningen (varan, dimensionen, fabrikatet och typen ur texten).
    Det är vad "AI-förslag" i mängdningen faller tillbaka på där ingen AI-modell är ansluten: ett förslag med skäl,
    alltid märkt som förslag och aldrig som förskrivet."""
    item = {"text": body.text, "name": body.name or body.text[:200], "code": body.code, "manufacturer": body.manufacturer}
    f = QM.foresla(item)
    return {"forslag": [f] if f else [], "kalla": "regelmatchning",
            "kommentar": "" if f else "Reglerna känner inte igen varan i texten. Välj artikel för hand."}


@router.get("/kunder")
def kunder(q: str = "", user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Kunderna att välja bland: CRM:et, M3-kunderna och prisfilens kundregister (som orderverktyget), motorns kunder
    med rabattmatris, och kunderna i KAM:s förhandlingar. Varje kund visar om en rabattmatris finns."""
    from . import order_tool
    from .db import KamNegotiation
    ql = q.strip().lower()
    ut: dict[str, dict[str, Any]] = {}
    for nr, namn, _ in MOTOR_KUNDER:
        if not ql or ql in nr or ql in namn.lower():
            ut[nr] = {"kundnr": nr, "namn": namn, "kalla": "motorn"}
    for k in order_tool.kunder(q=q, user=user, db=db)["kunder"]:
        key = k.get("kundnr") or ("crm:" + str(k.get("customer_id")))
        ut.setdefault(key, {"kundnr": k.get("kundnr") or "", "namn": k.get("namn") or "",
                            "kalla": "M3" if k.get("m3") else ("CRM" if k.get("customer_id") else "prisfilen"),
                            "sparr": k.get("sparr")})
    for n in db.query(KamNegotiation).limit(500).all():
        if n.kundnr and n.kundnr not in ut and (not ql or ql in n.kundnr.lower() or ql in (n.customer or "").lower()):
            ut[n.kundnr] = {"kundnr": n.kundnr, "namn": n.customer or "", "kalla": "KAM"}
    lista = list(ut.values())[:80]
    for k in lista:
        t = villkor(k["kundnr"]) if k["kundnr"] else None
        k["rabattmatris"] = bool(t and (t.get("rabatter") or t.get("netto")))
        k["villkor_kalla"] = (t or {}).get("kalla", "")
    lista.sort(key=lambda k: (not k["rabattmatris"], (k["namn"] or "").lower()))
    return {"kunder": lista}


class ReglerIn(BaseModel):
    regler: list[dict[str, str]]


@router.get("/regler")
def regler_las(user: User = Depends(current_user), db: Session = Depends(get_db)):
    return {"regler": regler(db), "standard": STANDARDREGLER}


@router.put("/regler")
def regler_spara(body: ReglerIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    from . import calc as C
    if _roll(user) not in ("admin", "säljchef"):
        raise HTTPException(403, "Reglerna ändras av administratören eller säljchefen")
    rens = []
    for r in body.regler[:40]:
        try:
            re.compile(r.get("system") or "")
        except re.error as exc:
            raise HTTPException(422, f"Mönstret {r.get('system')!r} går inte att läsa: {exc}") from exc
        if r.get("klass") not in C._CLASS:
            raise HTTPException(422, f"Materialet {r.get('klass')!r} finns inte. Välj bland: {', '.join(C._CLASS)}")
        rens.append({"system": str(r["system"])[:80], "klass": r["klass"], "benamning": str(r.get("benamning") or "")[:80]})
    row = db.get(ServiceSetting, REGEL_NYCKEL)
    if row is None:
        db.add(ServiceSetting(key=REGEL_NYCKEL, value={"v": rens}, note="Offertverktygets regler: system -> material",
                              updated_by=user.id))
    else:
        row.value, row.updated_by = {"v": rens}, user.id
        flag_modified(row, "value")
    db.commit()
    return {"regler": rens}


# ---------------------------------------------------------------- en offert
@router.get("/{oid}")
def hamta(oid: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    o, p = _offert(db, user, oid)
    return _ut(db, o, p)


class HuvudIn(BaseModel):
    titel: str | None = Field(default=None, max_length=255)
    kundnr: str | None = Field(default=None, max_length=64)
    kundnamn: str | None = Field(default=None, max_length=255)
    kind: str | None = None
    huvud: dict[str, str] | None = None
    gruppering: str | None = None
    extra: dict[str, Any] | None = None
    valgrupper: dict[str, str] | None = None
    normtider: bool | None = None
    timpris: float | None = None


def _spara(db: Session, o: Offer, user: User, calc: dict[str, Any]) -> None:
    st = dict(o.settings or {})
    st["senaste_total"] = calc["totals"]["ordinarie"]["total"]
    a = calc["totals"].get("antal") or {}
    # det projektets arbetslista visar: hur många rader, hur många kontrollerade, hur många som saknar pris
    st["senaste_antal"] = {k: a.get(k) for k in ("rader", "kontrollerade", "utan_pris", "flaggade") if k in a}
    o.settings = st
    flag_modified(o, "settings")
    o.rows = calc["rows"]
    flag_modified(o, "rows")
    o.updated_at = dt.datetime.now(dt.timezone.utc)
    _registrera_crm(db, o, user, st["senaste_total"])


@router.patch("/{oid}")
def andra_huvud(oid: str, body: HuvudIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    o, p = _offert(db, user, oid)
    st = dict(o.settings or {})
    if body.titel is not None:
        o.title = body.titel.strip()[:255]
    if body.kundnr is not None and body.kundnr.strip() != o.customer_no:
        o.customer_no = body.kundnr.strip()
        t = villkor(o.customer_no) if o.customer_no else None
        o.customer_name = (body.kundnamn or (t or {}).get("namn") or "").strip()
        st.pop("godkand", None)
    elif body.kundnamn is not None:
        o.customer_name = body.kundnamn.strip()
    if body.kind in ("materialoffert", "kalkyloffert"):
        o.kind = body.kind
    if body.huvud is not None:
        st["huvud"] = {**(st.get("huvud") or {}), **{k: str(v)[:1000] for k, v in body.huvud.items() if k in HUVUD}}
    if body.gruppering in Q.GRUPPERING:
        st["gruppering"] = body.gruppering
    if body.extra is not None:
        st["extra"] = _rensa_extra(body.extra)
    if body.valgrupper is not None:
        st["valgrupper"] = {str(k)[:80]: str(v)[:80] for k, v in body.valgrupper.items()}
    if body.normtider is not None:
        st["normtider"] = bool(body.normtider)
    if body.timpris is not None:
        st["timpris"] = max(0.0, float(body.timpris))
    o.settings = st
    flag_modified(o, "settings")
    calc = _berakna(o, st=st)
    _spara(db, o, user, calc)
    db.commit()
    return _ut(db, o, p, calc=calc)


def _rensa_extra(e: dict[str, Any]) -> dict[str, Any]:
    def pct(v):
        f = Q._f(v)
        if f is None:
            return None
        if not -100 <= f <= 100:
            raise HTTPException(422, "Extra rabatt ska vara mellan -100 och 100 %")
        return f
    out: dict[str, Any] = {}
    if pct(e.get("offert")) is not None:
        out["offert"] = pct(e.get("offert"))
    for k in ("grupper", "kalkylgrupper"):
        d = {str(a)[:80]: pct(b) for a, b in (e.get(k) or {}).items() if pct(b) is not None}
        if d:
            out[k] = d
    return out


class RaderIn(BaseModel):
    rows: list[dict[str, Any]]


def _markera(fore: list[dict[str, Any]], efter: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Status och låsta fält ur skillnaden mot det sparade: en extraherad rad som ändrats blir 'ändrad', ett pris som
    skrivits in för hand står kvar, och en ny artikel prissätts om."""
    gamla = {r.get("id"): r for r in fore}
    out = []
    for r in efter:
        r = dict(r)
        g = gamla.get(r.get("id"))
        man = set(r.get("manuellt") or [])
        if g is None:
            r["status"] = r.get("status") if r.get("status") in ("kontrollerad",) else "ny"
            for f in ("brutto", "rabatt_pct", "netto", "inkop"):
                if Q._f(r.get(f)) is not None:
                    man.add(f)
        else:
            andrat = [f for f in Q.REDIGERBARA if f != "status" and _skiljer(g.get(f), r.get(f))]
            if andrat and g.get("status") in ("extraherad", "kontrollerad") and r.get("status") == g.get("status"):
                r["status"] = "ändrad"
            for f in ("brutto", "rabatt_pct", "netto", "inkop"):
                if f in andrat:
                    if Q._f(r.get(f)) is None:
                        man.discard(f)
                    else:
                        man.add(f)
            if "rsk" in andrat and not {"netto", "brutto", "rabatt_pct"} & set(andrat):
                man -= {"netto", "brutto", "rabatt_pct"}
                r["netto"] = r["brutto"] = r["rabatt_pct"] = None
                r["rabattgrupp"] = r["kalkylgrupp"] = ""
                r["artikel"] = "" if "artikel" not in andrat else r.get("artikel")
                r["val"] = "valt för hand"
        r["manuellt"] = sorted(man)
        out.append(r)
    return out


def _skiljer(a: Any, b: Any) -> bool:
    if isinstance(a, (int, float)) or isinstance(b, (int, float)):
        return Q._f(a) != Q._f(b)
    return (a or "") != (b or "") if not isinstance(a, dict) else a != b


@router.put("/{oid}/rader")
def spara_rader(oid: str, body: RaderIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    o, p = _offert(db, user, oid)
    if len(body.rows) > 5000:
        raise HTTPException(422, "Högst 5 000 rader i en offert")
    rows = _markera(o.rows or [], body.rows)
    st = dict(o.settings or {})
    if st.pop("godkand", None):
        o.settings = st
    calc = _berakna(o, rows=rows, st=st)
    _spara(db, o, user, calc)
    db.commit()
    return _ut(db, o, p, calc=calc)


class SimuleraIn(BaseModel):
    rows: list[dict[str, Any]] | None = None
    extra: dict[str, Any] | None = None
    valgrupper: dict[str, str] | None = None


@router.post("/{oid}/berakna")
def simulera(oid: str, body: SimuleraIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Räkna med andra rabatter eller val utan att spara (D4)."""
    o, _ = _offert(db, user, oid)
    st = dict(o.settings or {})
    if body.extra is not None:
        st["extra"] = _rensa_extra(body.extra)
    if body.valgrupper is not None:
        st["valgrupper"] = body.valgrupper
    rows = _markera(o.rows or [], body.rows) if body.rows is not None else None
    c = _berakna(o, rows=rows, st=st)
    return {"totals": c["totals"], "rows": c["rows"]}


class KontrollIn(BaseModel):
    ids: list[str] = []
    alla: bool = False
    status: str = "kontrollerad"


@router.post("/{oid}/kontrollera")
def kontrollera(oid: str, body: KontrollIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    o, p = _offert(db, user, oid)
    if body.status not in Q.STATUSAR:
        raise HTTPException(422, "Okänd status")
    ids = set(body.ids)
    rows = []
    for r in o.rows or []:
        r = dict(r)
        if body.alla or r.get("id") in ids:
            r["status"] = body.status
        rows.append(r)
    calc = _berakna(o, rows=rows)
    _spara(db, o, user, calc)
    db.commit()
    return _ut(db, o, p, calc=calc)


@router.post("/{oid}/godkann")
def godkann(oid: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    o, p = _offert(db, user, oid)
    c = _berakna(o)
    a = c["totals"]["antal"]
    if a["kontrollerade"] < a["rader"] or not a["rader"]:
        raise HTTPException(409, f"{a['rader'] - a['kontrollerade']} av {a['rader']} rader är inte kontrollerade")
    if a["utan_pris"]:
        raise HTTPException(409, f"{a['utan_pris']} rader som räknas saknar pris")
    st = dict(o.settings or {})
    v = _ny_version(db, o, user, "Godkänd", c)
    st["godkand"] = {"av": user.email or "", "tid": dt.datetime.now(dt.timezone.utc).isoformat(), "version": v.version}
    o.settings = st
    _spara(db, o, user, c)
    db.commit()
    return _ut(db, o, p, calc=c)


# ---------------------------------------------------------------- versioner
def _ny_version(db: Session, o: Offer, user: User, note: str, calc: dict[str, Any] | None = None) -> OfferVersion:
    c = calc or _berakna(o)
    n = (max((v[0] for v in db.query(OfferVersion.version).filter(OfferVersion.offer_id == o.id).all()), default=0)) + 1
    v = OfferVersion(offer_id=o.id, version=n, note=note[:500], rows=c["rows"], settings=dict(o.settings or {}),
                     totals=c["totals"], created_by=user.email or "")
    db.add(v)
    db.flush()
    return v


class VersionIn(BaseModel):
    note: str = Field(default="", max_length=500)


@router.get("/{oid}/versioner")
def versioner(oid: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    o, p = _offert(db, user, oid)
    return {"versioner": _ut(db, o, p)["versioner"]}


@router.post("/{oid}/versioner", status_code=201)
def spara_version(oid: str, body: VersionIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    o, _ = _offert(db, user, oid)
    v = _ny_version(db, o, user, body.note or "Sparad version")
    db.commit()
    return {"id": v.id, "version": v.version, "nummer": f"{o.number}-{v.version:02d}"}


@router.get("/{oid}/jamfor")
def jamfor(oid: str, a: str, b: str = "nu", user: User = Depends(current_user), db: Session = Depends(get_db)):
    o, _ = _offert(db, user, oid)

    def rader(vid: str) -> list[dict[str, Any]]:
        if vid == "nu":
            return _berakna(o)["rows"]
        v = db.get(OfferVersion, vid)
        if v is None or v.offer_id != o.id:
            raise HTTPException(404, "Versionen finns inte")
        return v.rows or []
    return Q.jamfor(rader(a), rader(b))


# ---------------------------------------------------------------- import ur projektet
class ImportIn(BaseModel):
    spec_ids: list[str] | None = None          # None: alla beskrivningar i projektet
    delar: list[str] = ["beskrivning", "ritningar", "radiatorer"]
    per_plan: bool = True
    per_rum: bool = False      # rörmetrarna fördelade på närmaste rumsetikett på bladet


def _har_underlag(db: Session, pid: str) -> bool:
    from .db import AnalysisJob
    if db.query(TechSpec).filter(TechSpec.project_id == pid, TechSpec.status == "COMPLETED").first():
        return True
    return bool(db.query(AnalysisJob).join(Drawing, AnalysisJob.drawing_id == Drawing.id)
                .filter(Drawing.project_id == pid, AnalysisJob.status == "COMPLETED").first())


@router.get("/{oid}/kallor")
def kallor(oid: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    from .db import AnalysisJob
    o, p = _offert(db, user, oid)
    specs = db.query(TechSpec).filter(TechSpec.project_id == p.id).all()
    drs = db.query(Drawing).filter(Drawing.project_id == p.id).all()
    done = {j.drawing_id for j in db.query(AnalysisJob).filter(AnalysisJob.drawing_id.in_([d.id for d in drs] or [""]),
                                                              AnalysisJob.status == "COMPLETED").all()}
    return {"beskrivningar": [{"id": s.id, "filnamn": s.filename, "poster": len(s.items or []), "status": s.status} for s in specs],
            "ritningar": [{"id": d.id, "filnamn": d.filename, "analyserad": d.id in done, "plan": Q.plan_ur(d.filename)} for d in drs],
            "importerat": (o.settings or {}).get("import") or {}}


def _rader_ur_beskrivning(db: Session, o: Offer, p: Project, spec_ids: list[str] | None, regellista) -> list[dict[str, Any]]:
    from vvs_engine import offer as OF
    from .tech_spec import matched_items
    specs = db.query(TechSpec).filter(TechSpec.project_id == p.id, TechSpec.status == "COMPLETED").all()
    if spec_ids is not None:
        specs = [s for s in specs if s.id in set(spec_ids)]
    t = villkor(o.customer_no)
    out: list[dict[str, Any]] = []
    for s in specs:
        items = matched_items(s)
        by_id = {it.get("id"): it for it in items}

        ur_regel: set[str] = set()

        def finder(item, dn, _rg=regellista, _ur=ur_regel):
            hit = O._pipe_finder(item, dn)
            if hit:
                return hit
            r = regelartikel(Q.system_ur(item.get("code") or ""), dn, _rg)
            if r and r.get("artikel"):
                _ur.add(f"{item.get('id')}-dn{dn}")
            return (r or {}).get("artikel")
        rows = OF.build_rows(items, O._book(), t, _inkop(), kind=o.kind, pipe_finder=finder, crossref=O.data("korsreferens"))
        rubrik_ama = None
        for r in rows:
            base = str(r.get("id") or "").split("-dn")[0]
            it = by_id.get(r.get("id")) or by_id.get(base) or {}
            ama = it.get("ama_code") or ""
            if ama and ama != rubrik_ama:
                rubrik_ama = ama
                out.append({"id": f"tb:{s.id}:rubrik:{ama}", "typ": "rubrik", "ama": ama, "sida": str(it.get("page") or ""),
                            "text": f"{ama} {it.get('section') or it.get('category') or ''}".strip(), "status": "extraherad", "kalla": s.filename})
            parent = by_id.get(it.get("parent")) if it.get("parent") else None
            namn = (it.get("name") or r.get("text") or "")
            ansl = it.get("kind") == "post" and re.match(r"\s*ansl", namn, re.I)
            typ = "artikel"
            if ansl:
                typ = "kalkylpost" if o.kind == "kalkyloffert" else "rubrik"
            flaggor = list(r.get("flaggor") or [])
            val = r.get("val") or ""
            if r.get("id") in ur_regel:
                val = "regel: " + val.replace("katalogen: ", "systemets ")
                flaggor.append("artikel ur systemregel - kontrollera material")
            rsk, artikel = r.get("rsk") or "", r.get("artikel") or ""
            sakert = (r.get("val") or "") in ("förskrivet", "AI-val") or "-dn" in str(r.get("id"))
            if typ == "artikel" and not sakert:
                f = QM.foresla(it)
                # regeln går före ett osäkert val när den bär mer än varan själv, eller när valet inte ens är varan
                if f and (not rsk or not QM.rimlig(it, artikel) or len(f["skal"]) >= 3):
                    rsk, artikel = f["rsk"], f["namn"]
                    val = "regel: " + ", ".join(f["skal"])
                    flaggor = [x for x in flaggor if "manuell hantering" not in x and "pris saknas" not in x]
                    flaggor.append("artikel ur regelmatchningen - kontrollera")
            dn = QM.dimension_ur_kod(it) if typ == "artikel" else None
            if dn and not re.search(rf"\b(?:DN\s?)?{dn}\b", r.get("text") or namn):
                namn_dn = f"{r.get('text') or namn} DN{dn}"
            else:
                namn_dn = r.get("text") or namn
            antal = r.get("antal")
            if antal is None and parent and (parent.get("total_quantity") or parent.get("quantity")) and typ == "artikel":
                antal = parent.get("total_quantity") or parent.get("quantity")      # ett tillbehör per post
                flaggor = [x for x in flaggor if x != "antal saknas"] + ["antal från posten - kontrollera"]
            out.append({
                "id": f"tb:{r.get('id')}", "typ": typ, "pos": (parent or {}).get("code") or r.get("pos") or "",
                "ama": ama, "sida": str(it.get("page") or ""),
                "text": (f"{namn} ({r.get('antal'):g} st)" if ansl and typ == "rubrik" and r.get("antal") else namn_dn),
                "foreskrift": r.get("foreskrift") or "", "rsk": "" if typ != "artikel" else rsk,
                "artikel": "" if typ != "artikel" else artikel, "antal": antal, "enhet": r.get("enhet") or "st",
                "brutto": r.get("brutto") if rsk == r.get("rsk") else None, "rabattgrupp": r.get("rabattgrupp") or "" if rsk == r.get("rsk") else "",
                "rabatt_pct": r.get("rabatt_pct") if rsk == r.get("rsk") else None,
                "netto": r.get("netto") if typ == "artikel" and rsk == r.get("rsk") else None, "inkop": r.get("inkop"), "pris_enligt": r.get("pris_enligt") or "",
                "roll": "tillval" if r.get("option") else "ordinarie", "vald": False,
                "grupp": {"system": Q.system_ur(it.get("code") or (parent or {}).get("code") or ""), "plan": "", "rum": ""},
                "fabrikat": it.get("manufacturer") or "", "tim_per_enhet": r.get("tim_per_enhet"), "tim_kalla": r.get("tim_kalla") or "",
                "status": "extraherad", "kalla": f"beskrivning {s.filename}", "val": val,
                "flaggor": flaggor if typ == "artikel" else [f for f in flaggor if "antal" in f],
            })
    return out


def _rumsetiketter(d: Drawing, sida: int) -> list[dict[str, Any]]:
    """Rumsetiketterna på ritningens blad, lästa med motorns rumsläsare. Ett blad utan etiketter ger en tom lista."""
    from .storage import storage
    try:
        import pymupdf
        from vvs_engine.abt.rooms import read_rooms
        with pymupdf.open(storage.path(d.storage_key)) as doc:
            if not 0 <= sida < len(doc):
                return []
            return [r.as_dict() for r in read_rooms(doc[sida], sida)]
    except Exception:
        import logging
        logging.getLogger("vvs").warning("rumsetiketterna gick inte att läsa på %s", d.filename, exc_info=True)
        return []


def _rader_ur_ritningar(db: Session, o: Offer, p: Project, per_plan: bool, skip_system: set[str], regellista,
                        per_rum: bool = False) -> list[dict[str, Any]]:
    """Rörmetrarna ur projektets analyserade ritningar, per ritning (plan), beteckning och dimension. Materialet ur
    förklaringen när den finns, annars ur systemets regel. Med per_rum delas varje rad dessutom på rummen: rörens
    ritade längd fördelas på närmaste rumsetikett på bladet."""
    import os
    from . import calc as C
    from .db import AnalysisJob
    from .storage import storage
    jobs = (db.query(AnalysisJob, Drawing).join(Drawing, AnalysisJob.drawing_id == Drawing.id)
            .filter(Drawing.project_id == p.id, AnalysisJob.status == "COMPLETED")
            .order_by(AnalysisJob.created_at.desc()).all())
    latest: dict[str, tuple] = {}
    for j, d in jobs:
        if d.id not in latest and j.result_key:
            latest[d.id] = (j, d)
    acc: dict[tuple, dict[str, Any]] = {}
    for j, d in latest.values():
        root = storage.path(j.result_key)
        dq = None
        for name in ("document-quantities.json", "quantities.json"):
            f = os.path.join(root, name)
            if os.path.isfile(f):
                with open(f, encoding="utf-8") as fh:
                    dq = json.load(fh)
                break
        if not dq:
            continue
        legend = dq.get("legend") or []
        plan = Q.plan_ur(d.filename) if per_plan else ""
        ror: dict[str, dict] = {}
        punkter: list = []
        if per_rum and os.path.isfile(os.path.join(root, "physical-pipes.json")):
            with open(os.path.join(root, "physical-pipes.json"), encoding="utf-8") as fh:
                ror = {x["physical_pipe_id"]: x for x in json.load(fh).get("physical_pipes") or []}
            sida = next((int(x.get("page") or 0) for x in ror.values()), 0)
            punkter = Q.rumsnamn(_rumsetiketter(d, sida))
        for row in dq.get("rows") or []:
            des = str(row.get("designation") or "")
            if not des or des.startswith("Onämnt"):
                continue
            m = float(row.get("confirmed_total_m") or 0.0)
            if m <= 0:
                continue
            system = Q.system_ur(des)
            if Q.system_nyckel(system) in skip_system:
                continue
            dn = row.get("dn")
            andelar = {"": 1.0}
            if punkter:
                geo = [g for pid in row.get("pipe_ids") or [] for g in (ror.get(pid) or {}).get("geometry") or []]
                andelar = Q.per_rum(geo, punkter) or {"": 1.0}
            rev = float(row.get("review_m") or 0) + float(row.get("ambiguous_m") or 0)
            for rum, andel in andelar.items():
                key = (row.get("base") or des, dn, plan, rum)
                a = acc.setdefault(key, {"m": 0.0, "review": 0.0, "des": row.get("base") or des, "dn": dn, "plan": plan,
                                         "rum": rum, "system": system, "ritningar": set(), "legend": legend})
                a["m"] += m * andel
                a["review"] += rev * andel
                a["ritningar"].add(d.filename)
    out = []
    for (des, dn, plan, rum), a in sorted(acc.items(), key=lambda kv: (kv[0][2], kv[0][3], str(kv[0][0]), kv[0][1] or 0)):
        _, mcode = C._split(des)
        words = C._material_words(mcode, a["legend"])
        klass = words[0] if words and words[0] in C._CLASS else None
        art, val, flaggor = None, "", []
        if klass and dn:
            hits = C._find_articles(words, dn, klass=klass, limit=1)
            art = hits[0] if hits else None
            val = f"förklaringen: {klass}, DN{dn}"
        if art is None:
            rg = regelartikel(a["system"], dn, regellista)
            if rg and rg.get("artikel"):
                art = rg["artikel"]
                val = f"regel: {rg['regel'].get('benamning') or rg['regel']['klass']} ({rg['regel']['klass']}), DN{dn}"
                flaggor.append("artikel ur systemregel - kontrollera material")
        if art is None:
            flaggor.append("ingen artikel - manuell hantering" if dn else "dimension saknas - manuell hantering")
        if a["review"] > 0:
            flaggor.append(f"{a['review']:.1f} m att granska på ritningen")
        if rum:
            flaggor.append("rummet är närmaste rumsetikett på bladet - kontrollera brytpunkten mellan rummen")
        antal, enhet = round(a["m"], 1), "m"
        if antal <= 0:
            continue
        out.append({"id": f"ritn:{des}:{dn}:{plan}" + (f":{rum}" if rum else ""), "typ": "artikel", "pos": des, "dn": dn,
                    "text": f"{des} DN{dn}" if dn else des,
                    "rsk": (art or {}).get("a") or "", "artikel": (art or {}).get("n") or "", "antal": antal,
                    "enhet": enhet, "grupp": {"system": a["system"], "plan": plan, "rum": rum}, "status": "extraherad",
                    "kalla": "ritning " + ", ".join(sorted(a["ritningar"]))[:100], "val": val, "flaggor": flaggor})
    return out


def _dn_nyckel(dn) -> str:
    try:
        return f"{float(dn):g}"
    except (TypeError, ValueError):
        return str(dn or "")


def _beskrivningen_per_rum(rader: list[dict[str, Any]], ritn: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Beskrivningens rörposter som fått meter ur ritningarna (id:t slutar på -dn<DN>) delas på rummen med samma
    andelar som ritningarnas rör i samma system och dimension. Annars räknas rummen bara för de rör beskrivningen
    inte tar upp."""
    andelar: dict[tuple, dict[str, float]] = {}
    for r in ritn:
        rum = (r.get("grupp") or {}).get("rum") or ""
        if rum:
            k = (Q.system_nyckel((r.get("grupp") or {}).get("system")), _dn_nyckel(r.get("dn")))
            andelar.setdefault(k, {})
            andelar[k][rum] = andelar[k].get(rum, 0.0) + float(r.get("antal") or 0)
    ut: list[dict[str, Any]] = []
    for r in rader:
        m = re.search(r"-dn(\d+(?:\.\d+)?)$", str(r.get("id") or ""))
        delar = andelar.get((Q.system_nyckel((r.get("grupp") or {}).get("system")), _dn_nyckel(m.group(1)))) if m else None
        antal = float(r.get("antal") or 0)
        if not delar or r.get("typ") != "artikel" or antal <= 0 or (r.get("enhet") or "").lower() != "m":
            ut.append(r)
            continue
        tot = sum(delar.values())
        for rum, mm in sorted(delar.items()):
            a = round(antal * mm / tot, 1)
            if a > 0:
                ut.append({**r, "id": f"{r['id']}:{rum}", "antal": a, "grupp": {**(r.get("grupp") or {}), "rum": rum},
                           "flaggor": list(r.get("flaggor") or []) + ["rummets andel ur ritningen: närmaste rumsetikett - "
                                                                      "kontrollera brytpunkten mellan rummen"]})
    return ut


def _rader_ur_radiatorer(db: Session, o: Offer) -> list[dict[str, Any]]:
    out = []
    for r in O._radiator_rows(db, o, villkor(o.customer_no), _inkop(), 0.0):
        out.append({"id": f"rad:{r['id']}", "typ": "artikel", "pos": r.get("pos") or "", "text": r.get("text") or "",
                    "foreskrift": r.get("foreskrift") or "", "rsk": r.get("rsk") or "", "artikel": r.get("artikel") or "",
                    "antal": r.get("antal"), "enhet": "st", "grupp": {"system": "Radiatorer", "plan": "", "rum": ""},
                    "status": "extraherad", "kalla": r.get("kalla") or "", "val": r.get("val") or "",
                    "flaggor": r.get("flaggor") or []})
    return out


def _i_langder(r: dict[str, Any]) -> dict[str, Any]:
    """Ett rör i meter vars artikel säljs per styck i en längd (artikelregistrets "RÖR 110 ... 3M"): antalet blir
    hela längder, så att priset per styck inte räknas per meter."""
    from . import calc as C
    if r.get("typ") != "artikel" or (r.get("enhet") or "").lower() != "m" or not r.get("rsk"):
        return r
    hit = next((x for x in C._register_pipes() if x["a"] == r["rsk"] and x.get("langd_m")), None)
    if hit is None:
        return r
    m = float(r.get("antal") or 0)
    L = float(hit["langd_m"])
    if (r.get("grupp") or {}).get("rum"):
        # ett rum är en bit av en sträcka: hela längder per rum skulle räkna samma kapade rör flera gånger
        n = round(m / L, 2)
        return {**r, "antal": n, "enhet": "st", "flaggor": list(r.get("flaggor") or [])
                + [f"{m:.1f} m = {n:g} längder à {L:g} m (rummets andel; avrunda till hela längder för hela sträckan)"]}
    n = float(math.ceil(m / L - 1e-9)) if m > 0 else 0.0
    return {**r, "antal": n, "enhet": "st", "flaggor": list(r.get("flaggor") or []) + [f"{m:.1f} m ger {n:g} längder à {L:g} m"]}


def _importera(db: Session, o: Offer, p: Project, body: ImportIn, user: User) -> dict[str, Any]:
    regellista = regler(db)
    fore = list(o.rows or [])
    nya: list[dict[str, Any]] = []
    delar = set(body.delar or [])
    if "beskrivning" in delar:
        nya += _rader_ur_beskrivning(db, o, p, body.spec_ids, regellista)
    if "ritningar" in delar:
        # rör som beskrivningen redan fått meter till ur ritningarna räknas inte två gånger
        tackt = {Q.system_nyckel(r["grupp"]["system"]) for r in nya if "-dn" in r["id"] and r.get("grupp", {}).get("system")}
        ritn = _rader_ur_ritningar(db, o, p, body.per_plan, set(), regellista, per_rum=body.per_rum)
        nya += [r for r in ritn if Q.system_nyckel((r.get("grupp") or {}).get("system")) not in tackt]
        if body.per_rum and tackt:
            nya = _beskrivningen_per_rum(nya, ritn)
    if "radiatorer" in delar:
        nya += _rader_ur_radiatorer(db, o)
    nya = [_i_langder(r) for r in nya]
    if fore:
        _ny_version(db, o, user, "Före import")
    behall = {r["id"]: r for r in fore if r.get("status") in ("ändrad", "kontrollerad")}
    rows = [behall.get(r["id"], r) for r in nya]
    have = {r["id"] for r in rows}
    rows += [r for r in fore if r.get("status") == "ny" and r["id"] not in have]
    rows += [r for r in behall.values() if r["id"] not in have and not str(r["id"]).startswith(("tb:", "ritn:", "rad:"))]
    db.refresh(o, attribute_names=["settings"])     # importen tar tid: det som sparats under tiden (CRM-länken) ska stå kvar
    st = dict(o.settings or {})
    st["import"] = {"tid": dt.datetime.now(dt.timezone.utc).isoformat(), "delar": sorted(delar), "rader": len(nya),
                    "per_plan": body.per_plan, "per_rum": body.per_rum}
    st.pop("godkand", None)
    o.settings = st
    o.sources = sorted({s.id for s in db.query(TechSpec).filter(TechSpec.project_id == p.id).all()})
    calc = _berakna(o, rows=rows, st=st)
    _spara(db, o, user, calc)
    return Q.jamfor(fore, calc["rows"]) if fore else {"tillagda": [{"id": r["id"]} for r in calc["rows"]],
                                                      "borttagna": [], "andrade": [], "antal": len(calc["rows"])}


@router.post("/{oid}/import")
def importera(oid: str, body: ImportIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    o, p = _offert(db, user, oid)
    diff = _importera(db, o, p, body, user)
    db.commit()
    return {"andringar": diff, "offert": _ut(db, o, p)}


# ---------------------------------------------------------------- CRM
@router.post("/{oid}/crm")
def till_crm(oid: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Kundens version som offertversion på affären: samma rader och summor som kunden får i PDF:en. Därifrån skickas
    den som webblänk (och syns i kundportalen); affärens värde följer offertens summa."""
    from . import crm_positioner
    from . import crm_service as svc
    from .crm_models import CrmOfferVersion
    o, p = _offert(db, user, oid)
    c = _berakna(o)
    _registrera_crm(db, o, user, c["totals"]["ordinarie"]["total"])
    deal = _crm_deal(db, o)
    st = o.settings or {}
    h = st.get("huvud") or {}
    rader = [r for r in c["rows"] if r.get("raknas") and r["typ"] not in ("rubrik", "notering")]
    payload = {"titel": f"Offert {o.number} {o.title}".strip(), "kund": o.customer_name or o.customer_no,
               "projekt": p.name, "giltig_till": h.get("giltig_till") or "",
               "villkor": "; ".join(x for x in (h.get("leveransbestammelse"), h.get("betalningsvillkor")) if x),
               "rader": [{"rsk": r.get("rsk") or "", "beskrivning": (r.get("artikel") or r.get("text") or "")[:255],
                          "antal": r.get("antal") or 0, "enhet": r.get("enhet") or "st",
                          "inkop_sek": (r.get("summa") or 0) / (r.get("antal") or 1) if r.get("antal") else (r.get("summa") or 0),
                          "marginal_procent": 0, "key": r["id"], "kalkylgrupp": r.get("kalkylgrupp") or "",
                          "fabrikat": r.get("fabrikat") or ""} for r in rader],
               "optioner": [{"id": a["id"], "namn": a.get("text") or "", "pris_sek": a.get("summa") or 0}
                            for a in c["totals"]["alternativ"] + [t for t in c["totals"]["tillval"] if not t.get("vald")]]}
    snap, internal = svc.build_snapshot_and_internal(payload)
    # det interna underlaget får de riktiga inköpen, inte kundens pris
    for line, r in zip(internal["rader"], rader):
        line["inkop_sek"] = float(r.get("inkop") or 0)
        line["marginal_procent"] = r.get("marginal_pct") or 0
    internal["tb_sek"] = int(round((c["totals"]["ordinarie"].get("marginal_kr") or 0)))
    internal["offertverktyget"] = {"offert_id": o.id, "nummer": o.number}
    svc.assert_snapshot_clean(snap)
    v = CrmOfferVersion(deal_id=deal.id, number=svc.next_version_number(db, deal.id), status="utkast", snapshot_json=snap,
                        internal_json=internal, snapshot_sha256=svc.sha256_of(snap), handlaggare=user.email or "")
    db.add(v)
    db.flush()
    crm_positioner.skapa_rader(db, v)
    svc.log_event(db, deal, "event", f"Offertversion {v.number} skapad ur offertverktyget ({o.number})", actor=user.email or "")
    st = dict(o.settings or {})
    st["crm_version_id"] = v.id
    o.settings = st
    flag_modified(o, "settings")
    db.commit()
    return {"deal_id": deal.id, "version_id": v.id, "version": v.number, "total_sek": snap.get("total_sek")}


# ---------------------------------------------------------------- export
def _kr(v) -> str:
    return "" if v is None else f"{v:,.2f}".replace(",", " ").replace(".", ",")


def _antal(v) -> str:
    return "" if v is None else (f"{v:g}".replace(".", ","))


def _forsattsblad(o: Offer, p: Project) -> list[tuple[str, str]]:
    h = (o.settings or {}).get("huvud") or {}
    return [("Offert", f"{o.number}"), ("Datum", dt.date.today().isoformat()), ("Giltig till", h.get("giltig_till") or ""),
            ("Kund", " ".join(x for x in (o.customer_no, o.customer_name or h.get("kund_namn")) if x)),
            ("Adress", h.get("kund_adress") or ""), ("Er referens", h.get("kund_referens") or ""),
            ("Projekt", h.get("projekt") or p.name), ("Ort", h.get("projekt_ort") or ""),
            ("Underlag", " ".join(x for x in (h.get("underlag_typ"), h.get("underlag_datum")) if x)),
            ("Upprättat av", h.get("underlag_upprattat_av") or ""),
            ("Leveransbestämmelse", h.get("leveransbestammelse") or ""), ("Betalningsvillkor", h.get("betalningsvillkor") or ""),
            ("Leveranstid", h.get("leveranstid") or ""), ("Handläggare", h.get("handlaggare") or ""),
            ("Säljare", h.get("saljare") or ""), ("Filial", h.get("filial") or "")]


def _texter(o: Offer) -> list[str]:
    h = (o.settings or {}).get("huvud") or {}
    out = [UNDERLAG_TEXT.get((h.get("underlag_typ") or "").lower(), "")]
    if h.get("egen_text"):
        out.append(h["egen_text"])
    out.append(REKOMMENDATION)
    return [t for t in out if t]


def _xlsx(o: Offer, p: Project, rows: list[dict[str, Any]], t: dict[str, Any], intern: bool) -> bytes:
    import openpyxl
    from openpyxl.styles import Alignment, Font, PatternFill
    wb = openpyxl.Workbook()
    fs = wb.active
    fs.title = "Försättsblad"
    fs.append([("Kalkyloffert" if o.kind == "kalkyloffert" else "Offert") + f" {o.number}"])
    fs["A1"].font = Font(bold=True, size=16, color="004976")
    fs.append([o.title])
    fs.append([])
    for k, v in _forsattsblad(o, p):
        if v:
            fs.append([k, v])
            fs.cell(fs.max_row, 1).font = Font(bold=True)
    fs.append([])
    for txt in _texter(o):
        fs.append([txt])
        fs.cell(fs.max_row, 1).alignment = Alignment(wrap_text=True)
        fs.merge_cells(start_row=fs.max_row, start_column=1, end_row=fs.max_row, end_column=4)
        fs.row_dimensions[fs.max_row].height = 45
    fs.append([])
    fs.append(["Summa ordinarie exkl. moms", t["ordinarie"]["total"]])
    if t.get("alternativ"):
        fs.append(["Summa inklusive alternativ", t["inkl_alternativ"]["total"]])
    fs.column_dimensions["A"].width = 28
    fs.column_dimensions["B"].width = 60
    ws = wb.create_sheet("Offert")
    head = ["Pos", "AMA", "Benämning", "Föreskrift", "RSK", "Artikel", "Antal", "Enhet", "Brutto", "Rabatt %", "À-pris", "Summa",
            "Roll", "Valgrupp", "Variant"]
    if o.kind == "kalkyloffert" and (o.settings or {}).get("normtider"):
        head += ["Timmar"]
    if intern:
        head += ["Kalkylgrupp", "Extra %", "Inköp", "Inköp summa", "Marginal kr", "Marginal %", "LK", "Status", "Artikelval",
                 "Källa", "Flaggor", "Räknas"]
    ws.append(head)
    for c in ws[1]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor="004976")
    for r in rows:
        if r["typ"] == "rubrik":
            ws.append([r.get("pos"), r.get("ama"), r.get("text")])
            ws.cell(ws.max_row, 3).font = Font(bold=True)
            continue
        if r["typ"] == "notering":
            ws.append([r.get("pos"), r.get("ama"), r.get("text")])
            ws.cell(ws.max_row, 3).font = Font(italic=True)
            continue
        roll = {"alternativ": "Alternativ", "tillval": "Tillval" + (" (valt)" if r.get("vald") else "")}.get(r["roll"], "")
        if r["typ"] == "komponent":
            roll = "Ingår i paket"
        line = [r.get("pos"), r.get("ama"), r.get("text"), r.get("foreskrift"), r.get("rsk"), r.get("artikel"), r.get("antal"),
                r.get("enhet"), r.get("brutto"), r.get("rabatt_pct"), r.get("pris"), r.get("summa"), roll, r.get("valgrupp"),
                r.get("variant")]
        if o.kind == "kalkyloffert" and (o.settings or {}).get("normtider"):
            line += [r.get("timmar")]
        if intern:
            line += [r.get("kalkylgrupp"), r.get("extra_tillampad"), r.get("inkop"), r.get("inkop_summa"), r.get("marginal_kr"),
                     r.get("marginal_pct"), r.get("lk"), r.get("status"), r.get("val"), r.get("kalla"),
                     "; ".join(r.get("flaggor") or []), "ja" if r.get("raknas") else (r.get("varfor") or "nej")]
        ws.append(line)
    ws.append([])
    ws.append(["", "", "Summa ordinarie", "", "", "", "", "", "", "", "", t["ordinarie"]["total"]])
    if t.get("alternativ"):
        ws.append(["", "", "Summa inklusive alternativ", "", "", "", "", "", "", "", "", t["inkl_alternativ"]["total"]])
        ws.append(["", "", "Skillnad", "", "", "", "", "", "", "", "", t["skillnad"]])
    for w, col in zip((8, 9, 40, 28, 11, 36, 8, 6, 10, 8, 10, 12), "ABCDEFGHIJKL"):
        ws.column_dimensions[col].width = w
    ws.freeze_panes = "A2"
    if intern:
        an = wb.create_sheet("Analys")
        an.append(["Produktområde", "Summa", "Inköp", "Marginal kr", "Marginal %"])
        for k, v in t.get("per_produktomrade", {}).items():
            an.append([k, v["summa"], v["inkop"], v["marginal_kr"], v["marginal_pct"]])
        an.append([])
        an.append(["Kalkylgrupp", "Summa", "Inköp", "Marginal kr", "Marginal %"])
        for k, v in t.get("per_kalkylgrupp", {}).items():
            an.append([k, v["summa"], v["inkop"], v["marginal_kr"], v["marginal_pct"]])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _html_kund(o: Offer, p: Project, rows: list[dict[str, Any]], t: dict[str, Any]) -> str:
    e = _html.escape
    fb = "".join(f"<tr><th>{e(k)}</th><td>{e(v)}</td></tr>" for k, v in _forsattsblad(o, p) if v)
    texter = "".join(f"<p>{e(x)}</p>" for x in _texter(o))
    body = []
    for r in rows:
        if r["typ"] == "rubrik":
            body.append(f"<tr class=rub><td colspan=6>{e(r.get('text') or '')}</td></tr>")
            continue
        if r["typ"] == "notering":
            body.append(f"<tr><td></td><td colspan=5><i>{e(r.get('text') or '')}</i></td></tr>")
            continue
        if not r.get("raknas") and r["roll"] == "ordinarie" and r["typ"] != "komponent" and not r.get("valgrupp"):
            continue
        tag = ""
        if r["typ"] == "komponent":
            tag = "ingår i paketet"
        elif r["roll"] == "alternativ":
            tag = "alternativ"
        elif r["roll"] == "tillval":
            tag = "tillval" + (", valt" if r.get("vald") else "")
        elif r.get("valgrupp"):
            tag = f"{r['valgrupp']}: {r.get('variant')}" + ("" if r.get("raknas") else " (ej valt)")
        sub = " · ".join(x for x in (r.get("artikel"), tag) if x)
        body.append(f"<tr><td>{e(r.get('pos') or '')}</td><td>{e(r.get('text') or '')}<br><small>{e(sub)}</small></td>"
                    f"<td>{e(r.get('rsk') or '')}</td><td class=n>{e(_antal(r.get('antal')))} {e(r.get('enhet') or '')}</td>"
                    f"<td class=n>{'' if r['typ'] == 'komponent' else _kr(r.get('pris'))}</td>"
                    f"<td class=n>{'' if r['typ'] == 'komponent' else _kr(r.get('summa'))}</td></tr>")
    alt = ""
    if t.get("alternativ"):
        alt = (f"<tr><th colspan=5>Summa inklusive alternativ</th><th class=n>{_kr(t['inkl_alternativ']['total'])}</th></tr>"
               f"<tr><td colspan=5>Skillnad mot ordinarie</td><td class=n>{_kr(t['skillnad'])}</td></tr>")
    arb = ""
    if t["ordinarie"].get("arbete"):
        arb = f"<tr><td colspan=5>Arbete, {t['ordinarie']['timmar']} h</td><td class=n>{_kr(t['ordinarie']['arbete'])}</td></tr>"
    titel = ("Kalkyloffert" if o.kind == "kalkyloffert" else "Offert") + f" {o.number}"
    return (f"<html><head><meta charset='utf-8'><style>body{{font-family:Arial,sans-serif;font-size:9.5pt;color:#1d2a33}}"
            f"h1{{color:#004976;font-size:18pt;margin:0 0 4px}}h2{{color:#004976;font-size:12pt}}table{{border-collapse:collapse;width:100%}}"
            f"td,th{{border-bottom:1px solid #dde3e8;padding:3px 5px;text-align:left;vertical-align:top}}th{{color:#004976}}"
            f".n{{text-align:right}}.rub td{{font-weight:bold;background:#eef3f7;color:#004976}}.fb th{{width:32%}}"
            f"</style></head><body><h1>{e(titel)}</h1><p><b>{e(o.title)}</b></p><table class=fb>{fb}</table>{texter}"
            f"<p><b>Summa exkl. moms: {_kr(t['ordinarie']['total'])} kr</b></p>"
            f"<h2 style='page-break-before:always'>Offertens rader</h2><table><tr><th>Pos</th><th>Benämning</th><th>RSK</th>"
            f"<th class=n>Antal</th><th class=n>À-pris</th><th class=n>Summa</th></tr>{''.join(body)}{arb}"
            f"<tr><th colspan=5>Summa ordinarie exkl. moms</th><th class=n>{_kr(t['ordinarie']['total'])}</th></tr>{alt}"
            f"</table><p><small>Priser i SEK exkl. moms. Alternativ och tillval ingår inte i ordinarie summa.</small></p>"
            f"</body></html>")


@router.get("/{oid}/export.{fmt}")
def exportera(oid: str, fmt: str, intern: bool = False, user: User = Depends(current_user), db: Session = Depends(get_db)):
    from .tech_spec import _disposition
    o, p = _offert(db, user, oid)
    c = _berakna(o)
    rows, t = (c["rows"], c["totals"]) if intern else Q.for_kund(c["rows"], c["totals"])
    base = f"Offert-{o.number}" + ("-internt" if intern else "")
    if fmt == "xlsx":
        return Response(_xlsx(o, p, rows, t, intern), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        headers={"Content-Disposition": _disposition(base + ".xlsx")})
    if fmt == "pdf":
        if intern:
            raise HTTPException(422, "Det interna underlaget finns som Excel")
        from .calc import _body_pdf
        return Response(_body_pdf(_html_kund(o, p, rows, t)), media_type="application/pdf",
                        headers={"Content-Disposition": _disposition(base + ".pdf")})
    raise HTTPException(404, "Formatet finns inte")
