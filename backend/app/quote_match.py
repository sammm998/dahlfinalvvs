"""Regelbaserad artikelmatchning för offertverktyget: vanliga standardartiklar utan AI.

Beskrivningen säger "Kulventiler, Fabrikat: Armatec, AV201-15"; Dahls register säger "ATH KULVENTIL 4340 DN15 BLYFRI".
Ingen av dem använder den andras ord rakt av, så reglerna är bron: vilket ord i registret en vara heter (kulventil ->
KULV), vilka förkortningar ett fabrikat har (Armatec -> ATH, AT), och var dimensionen står (koden AV201-15, "DN 20",
"Ø75"). Varan och dimensionen är krav; fabrikat och typ ger poäng. Svaret är ett förslag med skäl, aldrig ett beslut -
raden flaggas så att handläggaren kontrollerar det.
"""
from __future__ import annotations

import re
from functools import lru_cache
from typing import Any

# varan: ordet i beskrivningen -> orden registret använder (versaler, delsträngar)
VAROR: list[tuple[str, tuple[str, ...]]] = [
    (r"tvättställsblandare|tvättställsbl", ("TVSTBL", "TVST-BL", "TVÄTTSTBL", "TV-BL")),
    (r"duschtermostat|termostatblandare|duschblandare", ("DUSCHTERM", "DUSCHBL", "TERMOSTATBL")),
    (r"spolblandare|väggmonterad.*blandare", ("SPOLBL", "TV-BL", "VÄGGBL")),
    (r"blandarfäste", ("BLFÄSTE", "BLANDARFÄSTE")),
    (r"mellankoppling", ("MELLANKOPPL",)),
    (r"bottenventil|silventil", ("SILVENTIL", "BOTTENVENTIL", "BOTTENV")),
    (r"vattenlås", ("VATTENLÅS", "VL ")),
    (r"vattenutkastare|trädgårdskran|frostfri", ("VATTENUTKASTARE", "UTKASTARE")),
    (r"kulventil", ("KULV",)),
    (r"injusteringsventil|injustering", ("STAD", "INJ", "STRÄNGREG")),
    (r"säkerhetsventil", ("SÄKERHETSV", "SÄK.V", "SÄKV")),
    (r"manometer|tryckmätare", ("TRYCKMÄTARE", "MANOMETER")),
    (r"termometer", ("TERMOMETER",)),
    (r"expansionskärl", ("EXPANSIONSKÄRL", "EXP.KÄRL", "EXPKÄRL")),
    (r"backventil", ("BACKV",)),
    (r"smutsfilter|silfilter", ("SMUTSF", "SILF", "FILTER")),
    (r"avgasare", ("AVGASARE",)),
    (r"magnetit|partikelavskilj", ("MAGNETIT", "AVSKILJ")),
    (r"golvbrunn", ("GOLVBR",)),
    (r"spilltratt", ("SPILLTRATT",)),
    (r"tappventil", ("TAPPV",)),
    (r"blandare", ("BLANDARE", "KÖKBL", "TVÄTTSTBL", "DUSCHBL", " BL ")),
    (r"vattenfelsbrytare", ("VATTENFELSBRYT",)),
    (r"avstängningsventil|föravstängning|avstängning", ("AVST", "MINIKULV")),
    (r"slangbrottsventil", ("SLANGBROTT",)),
    (r"radiatorventil|termostatventil|ventilinsats", ("RAD.VENTIL", "RADIATORVENTIL", "VENTILINS", "TERMOSTATV")),
    (r"radiator", ("RADIATOR",)),
    (r"väggbricka|bricka|rosett|rebase", ("VÄGGBRICKA", "BRICKA", "ROSETT")),
    (r"tappvattenslang|flexslang|flexibl.*slang", ("FLEXISLAN", "FLEXSLANG", "SLANG")),
    (r"spillvattenslang", ("DISKMASKINSSLANG", "SPILLVATTENSLANG", "AVLOPPSSLANG")),
    (r"fördelningsrör|fördelare", ("FÖRDELARE", "FÖRDELNINGSRÖR")),
    (r"cirkulationspump|pump", ("PUMP", "MAGNA", "ALPHA")),
    (r"shunt", ("SHUNT",)),
    (r"värmeväxlare", ("VÄRMEVÄXLARE", "VVX")),
    (r"vattenmätare", ("VATTENMÄTARE",)),
    (r"luftning|luftare|avluftare", ("LUFTNING", "AVLUFTARE", "LUFTARE")),
    (r"ventilfäste", ("VENTILFÄSTE",)),
    (r"wc-stol|toalettstol|klosett", ("WC-STOL", "WC STOL", "WC ", "TOALETT")),
    (r"tvättställ", ("TVÄTTSTÄLL",)),
    (r"diskbänk", ("DISKBÄNK",)),
    (r"duschset|duschgarnityr", ("DUSCHSET", "DUSCHGARN")),
]
# fabrikatet: namnet i beskrivningen -> förkortningar och serier i registret
FABRIKAT: dict[str, tuple[str, ...]] = {
    "armatec": ("ATH", "AT ", "ARMATEC"), "mora": ("MORA", "INXX", "MMIX", "CERA"), "oras": ("ORAS",),
    "fmm": ("FMM",), "purus": ("PURUS",), "imi": ("STAD", "TA ", "IMI", "EVOSENSE", "TRV"), "lk": ("LK",),
    "geberit": ("GEBERIT", "MAPRESS"), "grundfos": ("GRUNDFOS", "MAGNA", "ALPHA"), "danfoss": ("DANFOSS", "RA-"),
    "purmo": ("PURMO", "TP21", "TP22", "TP11"), "gustavsberg": ("GB ", "GUSTAVSBERG"), "ifö": ("IFÖ", "IFO"),
    "tece": ("TECE",), "uponor": ("UPONOR",), "altech": ("ALT ", "ATH", "ALTECH"), "neoperl": ("NEOPERL",),
    "flamco": ("FLAMCO", "FLEXCON"), "refix": ("REFIX",), "spirotech": ("SPIRO",), "esbe": ("ESBE",),
}
# egenskaper som står i beskrivningen och som registret förkortar
EGENSKAPER: list[tuple[str, tuple[str, ...]]] = [
    (r"förkrom|krom", ("FKR", "KROM")), (r"rostfri", ("RFR", "RF ", "ROSTFRI")), (r"blyfri", ("BLYFRI", "BF ")),
    (r"vit\b", ("VIT",)), (r"plast", ("PLAST", "PP ")), (r"mässing", ("MS ", "MÄSSING")),
]
STOP = {"och", "med", "för", "av", "eller", "likvärdig", "typ", "fabrikat", "enligt", "till", "samt", "inkl", "dimension",
        "utlopp", "botten", "värmevatten", "tappvatten", "soft"}


def _rows() -> list[tuple[str, str, str]]:
    """(artikelnr, benämning i versaler, rabattgrupp) ur motorns register, eller ur Dahls katalog."""
    from .quote_tool import motor_artiklar
    m = motor_artiklar()
    if m:
        return [(a["a"], (a.get("n") or "").upper(), a.get("k") or "") for a in m.values()]
    from .main import _material_book
    return [(r.get("rsk") or r["a"], (r.get("n") or "").upper(), r.get("k") or "") for r in (_material_book().get("rows") or [])]


_CACHE: dict[str, Any] = {}


def _rader() -> list[tuple[str, str, str]]:
    if "rows" not in _CACHE:
        _CACHE["rows"] = _rows()
    return _CACHE["rows"]


def nollstall() -> None:
    _CACHE.clear()
    _med_ord.cache_clear()


def _ordmonster(ord_: tuple[str, ...]) -> re.Pattern:
    """Ordet ska börja ett ord i benämningen: KULV träffar KULVENTIL men inte MINIKULV, INJ inte FINLINJETEJP. Ett
    ord som slutar med mellanslag ("AT ") ska dessutom sluta där: AT är Armatec, inte slutet på MANOMETERSAT."""
    delar = []
    for o in ord_:
        slut = r"(?![A-ZÅÄÖ])" if o.endswith(" ") else ""
        delar.append(r"(?<![A-ZÅÄÖ0-9])" + re.escape(o.strip()) + slut)
    return re.compile("|".join(delar))


@lru_cache(maxsize=256)
def _med_ord(ord_: tuple[str, ...]) -> tuple[int, ...]:
    rows = _rader()
    m = _ordmonster(ord_)
    return tuple(i for i, (_, n, _) in enumerate(rows) if m.search(n))


# dimensioner som finns: en siffra i en kod som inte är en av dem (TPV4 21 212) är ingen dimension
DIMENSIONER = {10, 12, 15, 16, 18, 20, 22, 25, 28, 32, 35, 40, 42, 50, 54, 63, 65, 75, 80, 90, 100, 110, 125, 150, 160,
               200, 250, 300}
# delar och tillbehör till varan: ett handtag till en kulventil är ingen kulventil
DELAR = re.compile(r"(?<![A-ZÅÄÖ])(HANDTAG|HTAG|SKRUV|SPINDEL|FÖRLÄNG|RESERVDEL|PACKNING|TILLBEHÖR|TBH|ADAPTER|"
                   r"REPARATIONSSATS|O-RING|ISOLERING|KÅPA|SKYLT)")


def vara(text: str) -> tuple[str, tuple[str, ...]] | None:
    t = (text or "").lower()
    for pat, ord_ in VAROR:
        if re.search(pat, t):
            return pat, ord_
    return None


def dimension_ur_kod(item: dict[str, Any]) -> int | None:
    m = re.search(r"-(\d{2,3})$", str(item.get("code") or ""))
    return int(m.group(1)) if m and int(m.group(1)) in DIMENSIONER else None


def dimension(item: dict[str, Any]) -> int | None:
    """Dimensionen ur koden (AV201-15, RV601-10), ur "DN 20" eller ur "Ø75" i texten."""
    code = str(item.get("code") or "")
    m = re.search(r"-(\d{2,3})$", code)
    if m and int(m.group(1)) in DIMENSIONER:
        return int(m.group(1))
    txt = " ".join(str(item.get(k) or "") for k in ("name", "text", "type"))
    if re.search(r"½\s?[”\"']|1/2\s?[”\"']", txt):
        return 15
    m = re.search(r"\bDN\s?(\d{2,3})\b", txt, re.I) or re.search(r"[Øø]\s?(\d{2,3})\b", txt)
    return int(m.group(1)) if m and int(m.group(1)) in DIMENSIONER else None


def _typord(item: dict[str, Any]) -> list[str]:
    txt = " ".join(str(item.get(k) or "") for k in ("type",))
    m = re.search(r"Typ:\s*([^\n.;]{2,40})", str(item.get("text") or ""))
    if m:
        txt += " " + m.group(1)
    return [w.upper() for w in re.findall(r"[A-Za-zÅÄÖåäö0-9]{2,}", txt) if w.lower() not in STOP][:6]


def _har_dim(namn: str, dn: int) -> bool:
    return bool(re.search(rf"(?:DN\s?|G|Ø|(?<![-\d])\b){dn}(?:\b(?!-\d)|X|MM)", namn))


def foresla(item: dict[str, Any]) -> dict[str, Any] | None:
    """Bästa artikeln enligt reglerna: {"rsk", "namn", "skal", "poang"} eller None."""
    text = " ".join(str(item.get(k) or "") for k in ("name", "category"))
    v = vara(text) or vara(str(item.get("text") or ""))
    if v is None:
        return None
    _, ord_ = v
    dn = dimension(item)
    fab = (item.get("manufacturer") or "").split()[0].lower() if item.get("manufacturer") else ""
    fab_ord = FABRIKAT.get(fab, (fab.upper(),) if fab else ())
    fab_m = _ordmonster(tuple(f.strip() + (" " if f.endswith(" ") else "") for f in fab_ord)) if fab_ord else None
    typ = _typord(item)
    alltext = " ".join(str(item.get(k) or "") for k in ("name", "text", "type")).lower()
    egen = [(pat, ab) for pat, ab in EGENSKAPER if re.search(pat, alltext)]
    rows = _rader()
    best = None
    del_ok = bool(DELAR.search(alltext.upper()))
    for i in _med_ord(ord_):
        a, n, _ = rows[i]
        if dn and not _har_dim(n, dn):
            continue
        if not del_ok and DELAR.search(n):
            continue                                       # en del till varan, inte varan
        p = 3.0
        skal = ["varan"]
        if dn:
            p += 2.0 + (0.5 if re.search(rf"DN\s?{dn}\b", n) else 0.0)
            skal.append(f"DN{dn}")

        if fab_m is not None and fab_m.search(n):
            p += 2.0
            skal.append("fabrikatet")
        e = sum(1 for pat, ab in egen if any(a in f" {n} " for a in ab))
        if e:
            p += 1.0 * e
            skal.append("egenskap")
        t = sum(1 for w in typ if re.search(rf"\b{re.escape(w)}\b", n))
        if t:
            p += 1.5 * t
            skal.append("typen")
        p -= len(n) / 400.0                               # kortare, mer generell benämning före en lång specialvariant
        if best is None or p > best["poang"]:
            best = {"rsk": a, "namn": n, "skal": skal, "poang": round(p, 2)}
    if best is None or (not dn and len(best["skal"]) < 2):
        return None                                        # bara varan, utan dimension eller fabrikat: för osäkert
    return best


def rimlig(item: dict[str, Any], artikelnamn: str) -> bool:
    """Är den valda artikeln samma vara som posten? Annars ska regeln få försöka."""
    v = vara(" ".join(str(item.get(k) or "") for k in ("name", "category"))) or vara(str(item.get("text") or ""))
    if v is None:
        return True
    return bool(_ordmonster(v[1]).search((artikelnamn or "").upper())) or bool(re.search(v[0], (artikelnamn or "").lower()))
