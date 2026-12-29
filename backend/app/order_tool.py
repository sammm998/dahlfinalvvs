"""Orderläggning för vanliga order: kund, artiklar med kundens pris, smarta förslag, kreditkoll mot M3 och en orderfil.

Den som tar en order i telefon eller disk ska inte behöva en kalkyl eller en affär. Hon väljer kunden, söker fram
artiklarna i Dahls katalog och ser kundens pris direkt (samma prisregel som offerten: nettopris, kundens rabatt för
rabattgruppen, annars prisfilens grundrabatt). Medan ordern växer föreslår verktyget det som brukar höra till:

* tillbehör - det en artikel behöver för att gå att montera (rör: kopplingar och klammer i samma dimension;
  radiator: termostatventil och konsoler; WC: sits och anslutning; tvättställ: blandare, vattenlås, bottenventil;
  golvbrunn: klämring och vattenlås; kulventil: kopplingar; avloppsrör: böj, grenrör och muff ...),
* alternativ - Dahls motsvarighet ur korsreferensen och eget märke (Altech, Alterna) i samma grupp och dimension,
* köps ofta tillsammans - det som stått på samma order som artikeln i tidigare order,
* kunden brukar köpa - det kunden själv beställt förut och som inte finns på ordern nu.

Varje förslag säger varför, så att den som tar ordern kan säga det till kunden.

När ordern läggs prövas den mot det M3 skickat i natt: helt spärrad kund stoppar, delvis spärrad, en order över
kreditlimiten eller förfallet över limit 3 går till kreditprövning hos säljchefen. Ordern blir en semikolonfil i samma
form som CRM:ets orderfil, och en rad i kundens historik.
"""
from __future__ import annotations

import csv
import datetime as dt
import io
import re
from collections import Counter
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import JSON, Date, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, Session, mapped_column

from .auth import current_user
from .crm_models import CrmActivity, CrmCustomer, CrmDeal, CrmOrder
from .db import Base, User, _now, _uuid, get_db

router = APIRouter(prefix="/api/order", tags=["orderlaggning"])

GODKANNER = {"säljchef", "admin"}
SER_ALLA = {"säljchef", "admin", "kalkylator"}
STATUS = ("utkast", "kreditprovning", "lagd", "skickad", "makulerad")


class OrderDraft(Base):
    """En vanlig order: kund, rader med kundens pris, leverans och var i flödet den står."""
    __tablename__ = "order_drafts"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    nummer: Mapped[str] = mapped_column(String(24), unique=True, index=True)
    kundnr: Mapped[str] = mapped_column(String(32), default="", index=True)
    kundnamn: Mapped[str] = mapped_column(String(255), default="")
    customer_id: Mapped[str | None] = mapped_column(ForeignKey("crm_customers.id"), nullable=True, index=True)
    deal_id: Mapped[str | None] = mapped_column(ForeignKey("crm_deals.id"), nullable=True)
    rader: Mapped[list] = mapped_column(JSON, default=list)
    summa: Mapped[float] = mapped_column(default=0.0)
    status: Mapped[str] = mapped_column(String(16), default="utkast", index=True)
    leverans: Mapped[dict] = mapped_column(JSON, default=dict)
    kredit: Mapped[dict] = mapped_column(JSON, default=dict)
    meddelande: Mapped[str] = mapped_column(Text, default="")
    skapad_av: Mapped[str] = mapped_column(String(32), default="", index=True)
    skapad_av_namn: Mapped[str] = mapped_column(String(255), default="")
    godkand_av: Mapped[str] = mapped_column(String(255), default="")
    lagd_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    leveransdatum: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now, index=True)
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    antal_rader: Mapped[int] = mapped_column(Integer, default=0)


# ------------------------------------------------------------------------------------------------ katalog och pris
# Tre ingångar som testerna byter ut: katalogens rader, artikelboken med priser och kundens villkor.

def katalog_rader() -> list[dict[str, Any]]:
    from .main import _material_book
    return _material_book().get("rows") or []


def artikelbok() -> dict[str, dict[str, Any]]:
    from .offers import _book
    return _book()


def villkor(kundnr: str) -> dict[str, Any] | None:
    from .offers import base_discounts, customer_terms
    t = customer_terms(kundnr) if kundnr else None
    if t is None and base_discounts():
        t = {"rabatter": {}, "netto": {}, "grundrabatter": base_discounts()}
    return t


def korsreferens() -> list[dict[str, Any]]:
    from .offers import data
    return data("korsreferens")


_HAY: dict[int, list[str]] = {}


def _hay(rows: list[dict[str, Any]]) -> list[str]:
    k = id(rows)
    if k not in _HAY:
        _HAY.clear()
        _HAY[k] = [f'{r.get("n") or ""} {r.get("gr") or ""}'.lower() for r in rows]
    return _HAY[k]


def _nr(r: dict[str, Any]) -> str:
    return str(r.get("rsk") or r.get("dahl") or r.get("a") or "")


def pris(art: str, bok: dict[str, dict[str, Any]], t: dict[str, Any] | None) -> dict[str, Any]:
    from vvs_engine.offer import customer_price
    return customer_price(art, bok, t)


EGET = re.compile(r"\b(altech|alterna)\b", re.I)
_DIMS = {10, 12, 15, 16, 18, 20, 22, 25, 28, 32, 35, 40, 42, 50, 54, 56, 63, 64, 75, 76, 90, 108, 110, 125, 160, 200,
         225, 250, 315, 400}


def dimension(text: str) -> str | None:
    """Rörets eller kopplingens dimension ur benämningen: DN20, 22 mm, 110x3,2 eller ett fristående standardmått."""
    t = (text or "").lower()
    m = re.search(r"\bdn\s?(\d{2,3})\b", t)
    if m:
        return "dn" + m.group(1)
    m = re.search(r"\b(\d{2,3})\s?(?:x\s?\d+(?:[.,]\d+)?|mm)\b", t)
    if m and int(m.group(1)) in _DIMS:
        return m.group(1)
    for n in re.findall(r"(?<![\d.,x-])(\d{2,3})(?![\d.,]|\s?°)", t):
        if int(n) in _DIMS:
            return n
    return None


def _har_dim(text: str, d: str | None) -> bool:
    if not d:
        return True
    t = text.lower()
    if d.startswith("dn"):
        return bool(re.search(rf"\bdn\s?{d[2:]}\b", t))
    return bool(re.search(rf"(?<![\d.,]){d}(?![\d])", t))


def _rad_ut(r: dict[str, Any], bok: dict[str, dict[str, Any]], t: dict[str, Any] | None) -> dict[str, Any]:
    nr = _nr(r)
    p = pris(nr, bok, t)
    return {"artikel": nr, "dahl": r.get("dahl") or r.get("a") or "", "rsk": r.get("rsk") or "", "namn": r.get("n") or "",
            "enhet": r.get("e") or "st", "grupp": r.get("gr") or "", "eget_marke": bool(EGET.search(f'{r.get("n")} {r.get("gr")}')),
            "brutto": p["brutto"], "netto": p["netto"], "rabatt_pct": p["rabatt_pct"], "pris_enligt": p["pris_enligt"],
            "sida": r.get("page")}


def _hitta(rows: list[dict[str, Any]], art: str) -> dict[str, Any] | None:
    for r in rows:
        if art and art in (str(r.get("rsk") or ""), str(r.get("dahl") or ""), str(r.get("a") or "")):
            return r
    return None


def sok(q: str, rows: list[dict[str, Any]], limit: int = 40) -> list[dict[str, Any]]:
    """Varje ord i frågan ska finnas i benämningen, gruppen eller artikelnumret.

    Katalogens benämningar är tagna ur katalogsidorna och bär ofta grannartiklarnas text, så träffen rankas: exakt
    artikelnummer först, sedan ord som står i produktgruppen, i början av benämningen och som ett helt ord, med pris."""
    words = [w for w in (q or "").lower().split() if w]
    if not words:
        return []
    hay = _hay(rows)
    ut = []
    for r, h in zip(rows, hay):
        nr = f'{r.get("a") or ""} {r.get("dahl") or ""} {r.get("rsk") or ""}'
        if not all(w in h or w in nr for w in words):
            continue
        namn, grupp = (r.get("n") or "").lower(), (r.get("gr") or "").lower()
        p = 0.0
        if q.strip() in (str(r.get("a")), str(r.get("rsk")), str(r.get("dahl"))):
            p += 100
        for w in words:
            ord_re = rf"(?<![\wåäö]){re.escape(w)}(?![\wåäö])"
            if w in grupp:
                p += 4
            if namn.startswith(w):
                p += 6
            elif namn[:40].find(w) >= 0:
                p += 3
            if re.search(ord_re, namn):
                p += 2
        p += 1 if r.get("p") is not None else 0
        ut.append((p, r))
    # bland de bästa: själva produkten (det en tillbehörsregel gäller) före tillbehören till den
    ut.sort(key=lambda x: -x[0])
    topp = [(p + (3 if regel_for(r) is not None else 0) - min(len(r.get("n") or ""), 300) / 150, r) for p, r in ut[:300]]
    topp.sort(key=lambda x: -x[0])
    return [r for _, r in topp[:limit]]


# ------------------------------------------------------------------------------------------------ tillbehören
# En regel: vilka artiklar som utlöser den och vad som föreslås. Katalogens produktgrupper är rena medan benämningarna
# bär grannartiklarnas text, så regeln går i första hand på gruppen: `huvud` är huvudgruppen, `sub` undergruppen,
# `namn` början av benämningen och `inte` det som gör att en träff är ett tillbehör och inte artikeln själv.
# Ett tips söker i gruppen (`grupp`) och benämningen (`namn`), med samma dimension om `dim`.

def _t(rubrik: str, varfor: str, grupp: str = "", namn: str = "", dim: bool = False) -> dict[str, Any]:
    return {"rubrik": rubrik, "varfor": varfor, "grupp": re.compile(grupp) if grupp else None,
            "namn": re.compile(namn) if namn else None, "dim": dim}


REGLER: list[dict[str, Any]] = [
    {"namn": "kopparrör", "sub": r"kopparrör", "huvud": r"kopparrör", "inte": r"koppling|rördel|press|klämring|backar|lod|böj|muff",
     "tips": [_t("Kopplingar i samma dimension", "Ett rör behöver kopplingar i samma dimension.", grupp=r"presskopplingar koppar|klämringskopplingar", dim=True),
              _t("Rörklammer", "Rören ska fästas med klammer i samma dimension.", grupp=r"klammer|rörklam", dim=True),
              _t("Rörisolering", "Varmt och kallt vatten isoleras mot kondens och värmeförlust.", grupp=r"isolering", dim=True)]},
    {"namn": "plaströr", "sub": r"pex|presspex|universalrör|tappvattenrör|kompositrör|golvvärmerör", "namn_re": r"rör",
     "inte": r"koppling|backar|verktyg|fördelare",
     "tips": [_t("Kopplingar i samma dimension", "PEX- och kompositrör kopplas med presskopplingar i samma dimension.",
                 grupp=r"presspex|presskoppl|plaströrskoppl|tappvattendelar|q&e", dim=True),
              _t("Rörklammer", "Rören ska fästas.", grupp=r"klammer|rörklam", dim=True),
              _t("Skyddsrör", "Rör i rör (vattenskadesäkert) kräver skyddsrör.", namn=r"skyddsrör|vp-rör|vprör", dim=True)]},
    {"namn": "avloppsrör", "huvud": r"pvcrör|tryckrör avlopp|övriga plaströr|stålrör", "namn_re": r"avloppsrör|markavloppsrör|markrör",
     "inte": r"böj|grenrör|muff|manschett|lucka|rensrör|tillbehör|klammer",
     "tips": [_t("Böjar", "Ledningen byter riktning med böjar i samma dimension.", grupp=r"avlopp", namn=r"\bböj", dim=True),
              _t("Grenrör", "Anslutningar till ledningen kräver grenrör.", grupp=r"avlopp", namn=r"grenrör", dim=True),
              _t("Muffar", "Rören skarvas med muffar.", grupp=r"avlopp", namn=r"muff", dim=True),
              _t("Rörklammer", "Avloppsrör ska fästas.", grupp=r"klammer|rörklam", dim=True)]},
    {"namn": "radiator", "huvud": r"^radiatorer", "sub": r"radiatorer altech|panelradiatorer thermopanel$|sektionsradiatorer|^radiatorer purmo",
     "inte": r"tbh|tillbehör",
     "tips": [_t("Termostat- eller radiatorventil", "En radiator behöver en ventil och oftast ett termostathuvud.", grupp=r"termostatv|radiatorventil"),
              _t("Konsoler", "Radiatorer hängs på konsoler; vägg och höjd avgör vilken.",
                 grupp=r"radiatortillbehör|radiatorer tbh|panelradiatorer|radiatorer altech", namn=r"konsol"),
              _t("Avluftare", "En avluftningsnippel om radiatorn saknar en.", grupp=r"avluft")]},
    {"namn": "wc", "huvud": r"^wcstolar", "sub": r"^wc-stolar|^wcskålar|^wc-skålar|wcstolar laufen|övriga toaletter",
     "inte": r"sits|reservdel|armstöd|fixtur|cistern",
     "tips": [_t("WC-sits", "WC-stolen levereras ofta utan sits.", grupp=r"sitsar"),
              _t("WC-anslutning", "Stolen ansluts till avloppet med en WC-anslutning.", grupp=r"wc-anslutning"),
              _t("Avstängningsventil", "Vattnet till cisternen ska kunna stängas av.", namn=r"wc-ventil|avstängningsventil")]},
    {"namn": "tvättställ", "huvud": r"^tvättställ", "sub": r"^tvättställ(?!skonsol|sfixtur)|tvättställspaket",
     "inte": r"konsol|blandare|reservdel|fixtur",
     "tips": [_t("Tvättställsblandare", "Tvättstället behöver en blandare.", grupp=r"tvättställsblandare"),
              _t("Vattenlås", "Avloppet går via ett vattenlås.", grupp=r"vattenlås"),
              _t("Bottenventil", "En bottenventil om blandaren saknar en.", namn=r"bottenventil"),
              _t("Konsoler", "Väggmonterat tvättställ hängs på konsoler.", grupp=r"tvättställskonsol")]},
    {"namn": "golvbrunn", "huvud": r"^betäckningar", "namn_re": r"golvbrunn", "sub": r"golvbrunn",
     "inte": r"vattenlås|klämring|\bsil\b|galler|ram|förhöjning|tätsats|insats|filter",
     "tips": [_t("Klämring eller tätsats", "Tätskiktet i våtrum kläms fast i brunnen.", grupp=r"golvbrunn", namn=r"klämring|tätsats"),
              _t("Golvbrunnsvattenlås", "Brunnen behöver ett vattenlås.", grupp=r"golvbrunn", namn=r"vattenlås"),
              _t("Sil eller galler", "Silen syns och väljs ofta av kunden.", grupp=r"golvbrunn", namn=r"\bsil|galler")]},
    {"namn": "kulventil", "namn_re": r"kulventil", "sub": r"kulventil", "inte": r"tillbehör|spindel|förlängare",
     "tips": [_t("Kopplingar i samma dimension", "Ventilen kopplas in på röret med kopplingar i samma dimension.",
                 grupp=r"klämringskoppl|presskoppl", dim=True),
              _t("Spindelförlängare", "Isolerade ledningar kräver spindelförlängare.", namn=r"spindelförlängare")]},
    {"namn": "köksblandare", "sub": r"köksblandare|köksbl", "inte": r"reservdel|pip",
     "tips": [_t("Diskmaskinsavstängning", "Diskmaskinen ansluts med en avstängning.", grupp=r"diskmaskinsavst"),
              _t("Anslutningsslangar", "Blandaren ansluts med slangar.", grupp=r"slang|blandare", namn=r"anslutningsslang|kopplingsslang|flexslang")]},
    {"namn": "duschblandare", "sub": r"duschblandare", "inte": r"reservdel",
     "tips": [_t("Duschset", "Blandaren säljs oftast utan duschset.", grupp=r"dusch", namn=r"duschset|duschgarnityr|handdusch")]},
    {"namn": "pump", "huvud": r"^pumpar", "namn_re": r"pump", "inte": r"reservdel|tillbehör",
     "tips": [_t("Backventil", "En backventil hindrar att vattnet går tillbaka.", grupp=r"backventil", dim=True),
              _t("Avstängning", "Pumpen ska kunna bytas utan att anläggningen töms.", grupp=r"kulventil", dim=True)]},
    {"namn": "varmvattenberedare", "huvud": r"vattenvärmare", "namn_re": r"beredare", "inte": r"reservdel|elpatron|tillbehör",
     "tips": [_t("Säkerhetsventil", "En beredare ska ha en säkerhetsventil.", namn=r"säkerhetsventil"),
              _t("Blandningsventil", "Blandningsventil mot skållning.", namn=r"blandningsventil")]},
]
for _r in REGLER:
    for _k in ("huvud", "sub", "namn_re", "inte"):
        _r["_" + _k] = re.compile(_r[_k]) if _r.get(_k) else None


def _delar(r: dict[str, Any]) -> tuple[str, str, str]:
    gr = (r.get("gr") or "").lower()
    huvud, _, sub = gr.partition(" – ")
    return huvud, sub, (r.get("n") or "").lower()[:70]


def regel_for(r: dict[str, Any]) -> dict[str, Any] | None:
    huvud, sub, namn = _delar(r)
    for x in REGLER:
        if x["_huvud"] is not None and not x["_huvud"].search(huvud):
            continue
        if x["_sub"] is not None and not x["_sub"].search(sub) and not (x["_namn_re"] and x["_namn_re"].search(namn)):
            continue
        if x["_namn_re"] is not None and x["_sub"] is None and not x["_namn_re"].search(namn):
            continue
        if x["_inte"] is not None and x["_inte"].search(namn[:45]):
            continue
        return x
    return None


def _ranka(kand: list[tuple[int, dict[str, Any]]], eget_forst: bool) -> list[dict[str, Any]]:
    def nyckel(x):
        i, r = x
        eget = bool(EGET.search(f'{r.get("n")} {r.get("gr")}'))
        return (0 if (eget and eget_forst) else 1, 0 if r.get("p") is not None else 1, len(r.get("n") or "") // 40, i)
    return [r for _, r in sorted(kand, key=nyckel)]


def tillbehor(r: dict[str, Any], rows: list[dict[str, Any]], i_korgen: set[str], per_regel: int = 2,
              eget_forst: bool = True) -> list[dict[str, Any]]:
    """Det artikeln brukar behöva, efter regeln för dess slag. Inget som redan ligger på ordern."""
    x = regel_for(r)
    if x is None:
        return []
    d = dimension(r.get("n") or "")
    ut = []
    for tip in x["tips"]:
        kand = []
        for i, row in enumerate(rows):
            if row is r or _nr(row) in i_korgen:
                continue
            if tip["grupp"] is not None and not tip["grupp"].search((row.get("gr") or "").lower()):
                continue
            namn = (row.get("n") or "").lower()
            if tip["namn"] is not None and not tip["namn"].search(namn):
                continue
            if tip["dim"] and d and not _har_dim(namn[:60], d):
                continue
            kand.append((i, row))
            if len(kand) >= 400:
                break
        for row in _ranka(kand, eget_forst)[:per_regel]:
            ut.append({"typ": "tillbehor", "rubrik": tip["rubrik"], "varfor": tip["varfor"] + (f" (dimension {d})" if tip["dim"] and d else ""),
                       "for": _nr(r), "rad": row})
    return ut


_SYNONYM = {"wcskålar": "wcstolar", "wc-skålar": "wcstolar", "wc-stolar": "wcstolar", "panelradiatorer": "radiatorer",
            "tvättställspaket": "tvättställ", "plastgolvbrunnar": "golvbrunnar", "designgolvbrunnar": "golvbrunnar"}


def _slag(sub: str) -> set[str]:
    """Vad undergruppen säljer, utan fabrikat: "WC-stolar IFÖ / WCskålar Alterna" -> {"wcstolar"}."""
    ut = set()
    for del_ in sub.split(" / "):
        w = (del_.strip().split(" ") or [""])[0].lower()
        if len(w) > 3:
            ut.add(_SYNONYM.get(w, w).replace("-", ""))
    return ut


def alternativ(r: dict[str, Any], rows: list[dict[str, Any]], bok: dict[str, dict[str, Any]], t: dict[str, Any] | None,
               kors: list[dict[str, Any]], i_korgen: set[str], n: int = 3) -> list[dict[str, Any]]:
    """Dahls motsvarighet ur korsreferensen, eget märke i samma grupp och dimension, och billigare i samma grupp."""
    nr = _nr(r)
    ut: list[dict[str, Any]] = []
    sedda = {nr} | i_korgen
    # korsreferensen: samma material och dimension, en annan rad (Dahls egen artikel)
    egen = [k for k in kors if k.get("rsk") and k.get("rsk") == nr]
    for k in egen[:1]:
        for o in kors:
            if o is k or o.get("rsk") in sedda or not o.get("rsk"):
                continue
            if (o.get("material"), str(o.get("dimension"))) == (k.get("material"), str(k.get("dimension"))):
                row = _hitta(rows, str(o["rsk"]))
                if row is not None:
                    sedda.add(o["rsk"])
                    ut.append({"typ": "alternativ", "rubrik": "Dahls motsvarighet",
                               "varfor": f"Korsreferensen: samma material och dimension ({k.get('material')} {k.get('dimension')}), "
                                         f"{o.get('fabrikat') or 'Dahls sortiment'}.", "for": nr, "rad": row})
    grupp, d = r.get("gr") or "", dimension(r.get("n") or "")
    var = pris(nr, bok, t).get("netto")
    if not grupp:
        return ut[:n]
    samma = [x for x in rows if x.get("gr") == grupp and _nr(x) not in sedda and _har_dim((x.get("n") or "")[:60], d)]
    # eget märke: samma slag i samma huvudgrupp (WC-stolar Gustavsberg -> WC-skålar Alterna), i samma dimension
    huvud, sub, _ = _delar(r)
    slag = _slag(sub)
    eget = [x for x in samma if EGET.search(f'{x.get("n")} {x.get("gr")}')]
    if not eget and slag:
        for x in rows:
            h2, s2, _n2 = _delar(x)
            if h2 == huvud and _nr(x) not in sedda and EGET.search(s2) and slag & _slag(s2) \
                    and _har_dim((x.get("n") or "")[:60], d) and regel_for(x) is regel_for(r):
                eget.append(x)
                if len(eget) >= 20:
                    break
    if not EGET.search(f'{r.get("n")} {r.get("gr")}'):
        for x in eget[:1]:
            sedda.add(_nr(x))
            ut.append({"typ": "alternativ", "rubrik": "Eget märke", "varfor": "Altech/Alterna i samma grupp" +
                       (f" och dimension {d}" if d else "") + ": Dahls eget sortiment, ofta bättre marginal och i lager.",
                       "for": nr, "rad": x})
    if var is not None:
        billigare = []
        for x in samma:
            if _nr(x) in sedda:
                continue
            p = pris(_nr(x), bok, t).get("netto")
            if p is not None and p < var * 0.97:
                billigare.append((p, x))
        billigare.sort(key=lambda y: y[0])
        for p, x in billigare[:1]:
            ut.append({"typ": "alternativ", "rubrik": "Billigare i samma grupp",
                       "varfor": f"{round((1 - p / var) * 100)} % lägre kundpris i samma grupp" + (f" och dimension {d}" if d else "") + ".",
                       "for": nr, "rad": x})
    return ut[:n]


def _orderhistorik(db: Session) -> list[tuple[str, str, dt.datetime | None, list[str]]]:
    """(kundnr, customer_id, när, artiklar) för varje lagd order, ur orderverktyget och CRM:ets beställningar."""
    ut = []
    for o in db.query(OrderDraft).filter(OrderDraft.status.in_(("lagd", "skickad"))).all():
        ut.append((o.kundnr, o.customer_id or "", o.lagd_at or o.created_at, [str(x.get("artikel")) for x in o.rader or [] if x.get("artikel")]))
    for o in db.query(CrmOrder).all():
        deal = db.get(CrmDeal, o.deal_id)
        cid = (deal.customer_id if deal else "") or ""
        kund = db.get(CrmCustomer, cid) if cid else None
        ut.append(((kund.motor_customer_id if kund else "") or "", cid, o.created_at,
                   [str(x.get("rsk")) for x in o.rader or [] if x.get("rsk")]))
    return ut


def tillsammans(arts: list[str], hist, i_korgen: set[str], n: int = 4) -> list[tuple[str, str, int, int]]:
    """(artikel, för, gånger, order med 'för') - det som oftast stått på samma order som en artikel i korgen."""
    ut = []
    for a in arts:
        med = [set(x[3]) for x in hist if a in x[3]]
        if len(med) < 2:
            continue
        c = Counter(b for s in med for b in s if b != a and b not in i_korgen)
        for b, k in c.most_common(n):
            if k >= 2:
                ut.append((b, a, k, len(med)))
    ut.sort(key=lambda x: -x[2] / x[3])
    sedda, res = set(), []
    for x in ut:
        if x[0] not in sedda:
            sedda.add(x[0])
            res.append(x)
    return res[:n]


def brukar(kundnr: str, customer_id: str, hist, i_korgen: set[str], n: int = 5) -> list[tuple[str, int, str]]:
    """(artikel, gånger, senast) - det kunden beställt förut som inte står på ordern nu."""
    c: Counter = Counter()
    senast: dict[str, str] = {}
    for knr, cid, nar, arts in hist:
        if not ((kundnr and knr == kundnr) or (customer_id and cid == customer_id)):
            continue
        for a in set(arts):
            if a in i_korgen:
                continue
            c[a] += 1
            d = nar.date().isoformat() if nar else ""
            senast[a] = max(senast.get(a, ""), d)
    return [(a, k, senast.get(a, "")) for a, k in c.most_common(n)]


# ------------------------------------------------------------------------------------------------ kreditkollen

def kreditkoll(db: Session, kundnr: str, summa: float) -> dict[str, Any]:
    """Det M3 skickat i natt mot den här ordern: ok, varning (kreditprövning) eller stopp."""
    from . import m3_feed as M
    a = M.konto(db, kundnr)
    if a is None:
        return {"niva": "okand", "m3": False, "skal": ["M3 har inte skickat kunden: ingen kreditkoll gjord."],
                "kreditprovning": False}
    k = M.kredit(M.katalog(db), a.falt or {})
    skal, prov, niva = [], False, "ok"
    if k["sparr"] >= 2:
        return {"niva": "stopp", "m3": True, "skal": ["Kunden är helt spärrad i M3."], "kreditprovning": False,
                "kredit": k, "uppdaterad": a.updated_at.isoformat() if a.updated_at else None}
    if k["sparr"] == 1:
        skal.append("Kunden är delvis spärrad i M3.")
        prov = True
    if k["limit"]:
        efter = k["utnyttjat"] + summa
        if efter > k["limit"]:
            skal.append(f"Ordern tar kunden över kreditlimiten: {efter:,.0f} kr av {k['limit']:,.0f} kr.".replace(",", " "))
            prov = True
    else:
        skal.append("Ingen kreditlimit angiven i M3.")
    if k["forfallet"] > 0:
        if k.get("limit_3") and k["forfallet"] > k["limit_3"]:
            skal.append(f"Förfallet {k['forfallet']:,.0f} kr är över limit 3 ({k['limit_3']:,.0f} kr).".replace(",", " "))
            prov = True
        else:
            skal.append(f"Kunden har {k['forfallet']:,.0f} kr förfallet.".replace(",", " "))
    if prov:
        niva = "varning"
    v = k["villkor"]
    if v.get("ej_restorder"):
        skal.append("Kunden vill inte ha restorder: leverera bara det som finns.")
    if v.get("kompletta_order"):
        skal.append("Kunden vill ha kompletta order: allt levereras samtidigt.")
    return {"niva": niva, "m3": True, "skal": skal, "kreditprovning": prov, "kredit": k,
            "uppdaterad": a.updated_at.isoformat() if a.updated_at else None}


# ------------------------------------------------------------------------------------------------ HTTP

def _roll(user: User) -> str:
    r = user.role or "member"
    return "säljare" if r == "member" else r


def _skriv(user: User) -> None:
    if _roll(user) == "kalkylator":
        raise HTTPException(403, "Kalkylatorn kan läsa order men inte lägga dem")


def _order(db: Session, user: User, oid: str) -> OrderDraft:
    o = db.get(OrderDraft, oid)
    if o is None or (_roll(user) not in SER_ALLA and o.skapad_av != user.id):
        raise HTTPException(404, "Ordern finns inte")
    return o


def _ut(o: OrderDraft, hel: bool = True) -> dict[str, Any]:
    d = {"id": o.id, "nummer": o.nummer, "kundnr": o.kundnr, "kundnamn": o.kundnamn, "customer_id": o.customer_id,
         "deal_id": o.deal_id, "summa": round(o.summa or 0, 2), "status": o.status, "antal_rader": o.antal_rader,
         "skapad_av": o.skapad_av_namn, "godkand_av": o.godkand_av, "niva": (o.kredit or {}).get("niva"),
         "lagd_at": o.lagd_at.isoformat() if o.lagd_at else None,
         "created_at": o.created_at.isoformat() if o.created_at else None,
         "leveransdatum": o.leveransdatum.isoformat() if o.leveransdatum else None}
    if hel:
        d.update({"rader": o.rader or [], "leverans": o.leverans or {}, "kredit": o.kredit or {}, "meddelande": o.meddelande})
    return d


@router.get("/kunder")
def kunder(q: str = "", user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Kunden att lägga ordern på: CRM:ets kunder, kunderna M3 skickat och kundregistret i prisfilen."""
    from . import m3_feed as M
    from .offers import _customers
    ql = q.strip().lower()
    ut: dict[str, dict[str, Any]] = {}
    for c in db.query(CrmCustomer).limit(5000).all():
        if ql and ql not in (c.name or "").lower() and ql not in (c.motor_customer_id or "").lower() and ql not in (c.org_no or ""):
            continue
        key = c.motor_customer_id or "crm:" + c.id
        ut[key] = {"kundnr": c.motor_customer_id or "", "namn": c.name, "customer_id": c.id, "ort": c.ort or "", "m3": False}
        if len(ut) >= 40:
            break
    for knr, r in list(_customers().items())[:20000]:
        if len(ut) >= 60:
            break
        if knr in ut or (ql and ql not in knr.lower() and ql not in (r.get("namn") or "").lower()):
            continue
        ut[knr] = {"kundnr": knr, "namn": r.get("namn") or "", "customer_id": None, "ort": "", "m3": False}
    kat = M.katalog(db)
    for knr, row in ut.items():
        a = M.konto(db, row["kundnr"]) if row["kundnr"] else None
        if a is not None:
            k = M.kredit(kat, a.falt or {})
            row.update({"m3": True, "sparr": k["sparr"], "sparr_text": k["sparr_text"], "tillganglig": k["tillganglig"]})
    lista = sorted(ut.values(), key=lambda r: (not r["m3"], not r["kundnr"], (r["namn"] or "").lower()))
    return {"kunder": lista[:60]}


@router.get("/kund")
def kund(kundnr: str = "", customer_id: str = "", user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Kundens villkor och kredit, och vad kunden brukar köpa - för huvudet i orderläggningen."""
    from . import m3_feed as M
    c = db.get(CrmCustomer, customer_id) if customer_id else None
    if c is None and kundnr:
        c = db.query(CrmCustomer).filter(CrmCustomer.motor_customer_id == kundnr).first()
    kundnr = kundnr or (c.motor_customer_id if c else "")
    t = villkor(kundnr)
    a = M.konto(db, kundnr)
    kr = M.kredit(M.katalog(db), a.falt or {}) if a else None
    hist = _orderhistorik(db)
    rows = katalog_rader()
    bok = artikelbok()
    vanligt = []
    for art, k, senast in brukar(kundnr, c.id if c else "", hist, set(), 8):
        r = _hitta(rows, art)
        if r is not None:
            vanligt.append({**_rad_ut(r, bok, t), "ganger": k, "senast": senast})
    namn = (c.name if c else "") or ((t or {}).get("namn") or "")
    return {"kundnr": kundnr, "namn": namn, "customer_id": c.id if c else None, "rabattgrupper": len((t or {}).get("rabatter") or {}),
            "nettopriser": len((t or {}).get("netto") or {}), "bonus": (t or {}).get("bonus"), "m3": kr is not None,
            "kredit": kr, "m3_uppdaterad": a.updated_at.isoformat() if a and a.updated_at else None, "brukar": vanligt,
            "ordrar": [_ut(o, False) for o in db.query(OrderDraft).filter(OrderDraft.kundnr == kundnr, OrderDraft.kundnr != "")
                       .order_by(OrderDraft.created_at.desc()).limit(8).all()]}


@router.get("/artiklar")
def artiklar(q: str = "", kundnr: str = "", limit: int = 30, user: User = Depends(current_user)):
    rows = katalog_rader()
    bok, t = artikelbok(), villkor(kundnr)
    return {"artiklar": [_rad_ut(r, bok, t) for r in sok(q, rows, max(1, min(limit, 100)))], "n_katalog": len(rows)}


class RadIn(BaseModel):
    artikel: str
    antal: float = 1


class ForslagIn(BaseModel):
    kundnr: str = ""
    customer_id: str | None = None
    rader: list[RadIn] = Field(default_factory=list)


@router.post("/forslag")
def forslag(body: ForslagIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Tillbehör, alternativ, köps ofta tillsammans och kunden brukar köpa - för det som står på ordern nu."""
    rows = katalog_rader()
    bok, t, kors = artikelbok(), villkor(body.kundnr), korsreferens()
    arts = [r.artikel for r in body.rader if r.artikel]
    i_korgen = set(arts)
    ut: list[dict[str, Any]] = []
    for a in arts[-12:]:
        r = _hitta(rows, a)
        if r is None:
            continue
        ut += tillbehor(r, rows, i_korgen)
        ut += alternativ(r, rows, bok, t, kors, i_korgen)
    hist = _orderhistorik(db)
    for b, a, k, n in tillsammans(arts, hist, i_korgen):
        r = _hitta(rows, b)
        if r is not None:
            ut.append({"typ": "tillsammans", "rubrik": "Köps ofta tillsammans",
                       "varfor": f"Stod på {k} av {n} order med {a}.", "for": a, "rad": r})
    for b, k, senast in brukar(body.kundnr, body.customer_id or "", hist, i_korgen, 4):
        r = _hitta(rows, b)
        if r is not None:
            ut.append({"typ": "brukar", "rubrik": "Kunden brukar köpa",
                       "varfor": f"Kunden har beställt den {k} {'gång' if k == 1 else 'gånger'}" + (f", senast {senast}" if senast else "") + ".",
                       "for": "", "rad": r})
    sedda, res = set(), []
    for f in ut:
        nr = _nr(f["rad"])
        if (f["typ"], nr) in sedda or nr in i_korgen:
            continue
        sedda.add((f["typ"], nr))
        res.append({**{k: v for k, v in f.items() if k != "rad"}, "artikel": _rad_ut(f["rad"], bok, t)})
    return {"forslag": res, "antal": Counter(f["typ"] for f in res)}


class LeveransIn(BaseModel):
    satt: str = "leverans"                  # leverans | hamtas
    adress: str = ""
    mottagare: str = ""
    datum: dt.date | None = None
    godsmarkning: str = ""
    projektmarkning: str = ""
    kontakt: str = ""
    telefon: str = ""


class OrderIn(BaseModel):
    kundnr: str = ""
    kundnamn: str = ""
    customer_id: str | None = None
    deal_id: str | None = None
    rader: list[RadIn] = Field(default_factory=list)
    leverans: LeveransIn = Field(default_factory=LeveransIn)
    meddelande: str = ""


def _prisa(body: OrderIn) -> tuple[list[dict[str, Any]], float]:
    rows = katalog_rader()
    bok, t = artikelbok(), villkor(body.kundnr)
    ut, summa = [], 0.0
    for i, r in enumerate(body.rader, 1):
        if not r.artikel or r.antal <= 0:
            continue
        row = _hitta(rows, r.artikel)
        if row is None:
            ut.append({"rad": i, "artikel": r.artikel, "namn": "", "antal": r.antal, "enhet": "st", "netto": None,
                       "summa": None, "flagga": "artikeln finns inte i katalogen"})
            continue
        p = _rad_ut(row, bok, t)
        rad_summa = round(p["netto"] * r.antal, 2) if p["netto"] is not None else None
        summa += rad_summa or 0
        ut.append({"rad": i, "artikel": p["artikel"], "dahl": p["dahl"], "rsk": p["rsk"], "namn": p["namn"],
                   "antal": r.antal, "enhet": p["enhet"], "brutto": p["brutto"], "rabatt_pct": p["rabatt_pct"],
                   "netto": p["netto"], "pris_enligt": p["pris_enligt"], "summa": rad_summa, "eget_marke": p["eget_marke"],
                   "flagga": "pris saknas" if p["netto"] is None else ""})
    return ut, round(summa, 2)


def _nytt_nummer(db: Session) -> str:
    ar = dt.date.today().year
    n = db.query(OrderDraft).filter(OrderDraft.nummer.like(f"O-{ar}-%")).count() + 1
    while db.query(OrderDraft).filter(OrderDraft.nummer == f"O-{ar}-{n:04d}").first():
        n += 1
    return f"O-{ar}-{n:04d}"


def _fyll(db: Session, o: OrderDraft, body: OrderIn) -> None:
    c = db.get(CrmCustomer, body.customer_id) if body.customer_id else None
    if c is None and body.kundnr:
        c = db.query(CrmCustomer).filter(CrmCustomer.motor_customer_id == body.kundnr).first()
    if body.deal_id and db.get(CrmDeal, body.deal_id) is None:
        raise HTTPException(422, "Affären finns inte")
    o.kundnr = body.kundnr or (c.motor_customer_id if c else "") or ""
    o.kundnamn = (body.kundnamn or (c.name if c else "") or "")[:255]
    o.customer_id = c.id if c else None
    o.deal_id = body.deal_id or None
    o.rader, o.summa = _prisa(body)
    o.antal_rader = len(o.rader)
    lev = body.leverans.model_dump(mode="json")
    o.leverans = lev
    o.leveransdatum = body.leverans.datum
    o.meddelande = body.meddelande[:4000]
    o.updated_at = _now()


@router.get("/ordrar")
def ordrar(status: str = "", user: User = Depends(current_user), db: Session = Depends(get_db)):
    q = db.query(OrderDraft)
    if _roll(user) not in SER_ALLA:
        q = q.filter(OrderDraft.skapad_av == user.id)
    if status:
        q = q.filter(OrderDraft.status == status)
    lista = q.order_by(OrderDraft.created_at.desc()).limit(200).all()
    alla = db.query(OrderDraft) if _roll(user) in SER_ALLA else db.query(OrderDraft).filter(OrderDraft.skapad_av == user.id)
    return {"ordrar": [_ut(o, False) for o in lista], "kan_godkanna": _roll(user) in GODKANNER,
            "per_status": dict(Counter(o.status for o in alla.all()))}


@router.post("/ordrar")
def ny_order(body: OrderIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _skriv(user)
    o = OrderDraft(nummer=_nytt_nummer(db), skapad_av=user.id, skapad_av_namn=(user.name or user.email)[:255])
    _fyll(db, o, body)
    db.add(o)
    db.commit()
    return _ut(o)


@router.get("/ordrar/{oid}")
def hamta(oid: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return _ut(_order(db, user, oid))


@router.put("/ordrar/{oid}")
def andra(oid: str, body: OrderIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _skriv(user)
    o = _order(db, user, oid)
    if o.status not in ("utkast", "kreditprovning"):
        raise HTTPException(409, "Ordern är redan lagd och kan inte ändras")
    _fyll(db, o, body)
    if o.status == "kreditprovning":                 # en ändrad order prövas om
        o.status = "utkast"
    db.commit()
    return _ut(o)


def _logga(db: Session, o: OrderDraft, user: User, text: str) -> None:
    if o.customer_id:
        db.add(CrmActivity(customer_id=o.customer_id, deal_id=o.deal_id, typ="anteckning", text=text, owner_id=user.id,
                           utfall=f"Order {o.nummer}"))


@router.post("/ordrar/{oid}/lagg")
def lagg(oid: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Lägg ordern: kreditkoll mot M3, sedan lagd eller till kreditprövning. En helt spärrad kund stoppas."""
    _skriv(user)
    o = _order(db, user, oid)
    if o.status not in ("utkast", "kreditprovning"):
        raise HTTPException(409, "Ordern är redan lagd")
    if not o.rader:
        raise HTTPException(422, "Ordern har inga rader")
    if not (o.kundnr or o.customer_id):
        raise HTTPException(422, "Välj en kund först")
    saknar = [r["artikel"] for r in o.rader if r.get("netto") is None]
    k = kreditkoll(db, o.kundnr, o.summa or 0)
    o.kredit = {**k, "saknar_pris": saknar}
    if k["niva"] == "stopp":
        db.commit()
        raise HTTPException(409, "Kunden är helt spärrad i M3. Ordern kan inte läggas.")
    if k["kreditprovning"] and _roll(user) not in GODKANNER:
        o.status = "kreditprovning"
        _logga(db, o, user, f"Order {o.nummer} till kreditprövning: {'; '.join(k['skal'])}")
    else:
        o.status, o.lagd_at = "lagd", _now()
        if k["kreditprovning"]:
            o.godkand_av = (user.name or user.email)[:255]
        _logga(db, o, user, f"Order {o.nummer} lagd: {o.antal_rader} rader, {o.summa:,.2f} kr.".replace(",", " "))
    o.updated_at = _now()
    db.commit()
    return _ut(o)


@router.post("/ordrar/{oid}/godkann")
def godkann(oid: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if _roll(user) not in GODKANNER:
        raise HTTPException(403, "Säljchefen godkänner kreditprövningen")
    o = _order(db, user, oid)
    if o.status != "kreditprovning":
        raise HTTPException(409, "Ordern väntar inte på kreditprövning")
    o.status, o.lagd_at, o.godkand_av = "lagd", _now(), (user.name or user.email)[:255]
    _logga(db, o, user, f"Order {o.nummer} godkänd i kreditprövningen av {o.godkand_av} och lagd.")
    db.commit()
    return _ut(o)


@router.post("/ordrar/{oid}/skickad")
def skickad(oid: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _skriv(user)
    o = _order(db, user, oid)
    if o.status != "lagd":
        raise HTTPException(409, "Bara en lagd order kan skickas till M3")
    o.status = "skickad"
    db.commit()
    return _ut(o)


@router.delete("/ordrar/{oid}")
def makulera(oid: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _skriv(user)
    o = _order(db, user, oid)
    if o.status in ("lagd", "skickad") and _roll(user) not in GODKANNER:
        raise HTTPException(409, "En lagd order makuleras av säljchefen")
    o.status = "makulerad"
    db.commit()
    return _ut(o)


@router.get("/ordrar/{oid}/orderfil")
def orderfil(oid: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Samma form som CRM:ets orderfil, så att M3 läser båda på samma sätt."""
    o = _order(db, user, oid)
    if o.status not in ("lagd", "skickad"):
        raise HTTPException(409, "Ordern är inte lagd än")

    def cell(x) -> str:
        t = str(x if x is not None else "").replace(";", ",").replace("\n", " ")
        return "'" + t if t[:1] in ("=", "+", "-", "@") else t

    lev = o.leverans or {}
    markning = lev.get("projektmarkning") or lev.get("godsmarkning") or o.nummer
    adress = " ".join(x for x in (lev.get("mottagare") or "", lev.get("adress") or "") if x)
    if lev.get("satt") == "hamtas":
        adress = "Hämtas"
    buf = io.StringIO()
    w = csv.writer(buf, delimiter=";", lineterminator="\r\n", quoting=csv.QUOTE_NONE, escapechar="\\")
    w.writerow(["Rad", "Pos", "Artikel (RSK)", "Benämning", "Antal", "Enhet", "Pris (kr)", "Kundnummer", "Projektmärkning",
                "Leveransadress", "Leveransdatum"])
    for r in o.rader or []:
        w.writerow([cell(x) for x in (r.get("rad"), "", r.get("artikel"), r.get("namn"), f"{float(r.get('antal') or 0):g}",
                                      r.get("enhet"), r.get("netto") if r.get("netto") is not None else "", o.kundnr,
                                      markning, adress, lev.get("datum") or "")])
    return Response(buf.getvalue().encode("utf-8"), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="order_{o.nummer}.csv"'})
