"""Offertverktygets räkning: rader, radtyper, valgrupper, paket, alternativ, tillval, extra rabatt och summor.

Ren räkning utan databas, så att den går att pröva rad för rad. Arbetsvyn skickar raderna, servern räknar, och samma
funktion räknar när offerten sparas, versioneras och exporteras - det kunden får är alltid det som räknades här.

Radtyper (typ):
    artikel     en artikel med antal och pris
    rubrik      en rubrik (t.ex. en position eller ett avsnitt), ingen summa
    notering    en textrad (leveranstid, hänvisning, "utgått ersätts av ..."), ingen summa
    paket       ett paket med komponenter: eget pris, eller summan av komponenterna när paketet saknar pris
    komponent   en del i ett paket (parent = paketets id); räknas bara genom paketet
    kalkylpost  en post som räknas men aldrig blir en artikel eller en leverantörsförfrågan (t.ex. en anslutning)

Roll (roll): ordinarie | alternativ (alt_for = raden det ersätter) | tillval (räknas bara när vald).
Valgrupp (valgrupp + variant): bara raderna i den valda varianten räknas (inställningen valgrupper{namn: variant}).

Extra rabatt: den mest specifika gäller - raden, sedan kalkylgruppens längsta prefix, sedan gruppen raden står i, sedan
hela offerten. Ett negativt värde är ett påslag.
"""
from __future__ import annotations

import math
import re
import uuid
from collections import defaultdict
from typing import Any, Callable

TYPER = ("artikel", "rubrik", "notering", "paket", "komponent", "kalkylpost")
ROLLER = ("ordinarie", "alternativ", "tillval")
STATUSAR = ("extraherad", "ändrad", "kontrollerad", "ny")
GRUPPERING = ("system", "plan", "rum", "kalkylgrupp", "ama")
# fälten som aldrig lämnar huset: inköp, marginal, och Prixels interna kolumner
INTERNA = ("inkop", "inkop_summa", "marginal_kr", "marginal_pct", "cp", "hbrv_pct", "kalla", "pris_enligt", "val",
           "flaggor", "status", "manuellt", "tim_kalla", "lk")
REDIGERBARA = ("typ", "pos", "ama", "sida", "text", "foreskrift", "rsk", "artikel", "antal", "enhet", "brutto",
               "rabatt_pct", "netto", "extra_pct", "roll", "alt_for", "valgrupp", "variant", "vald", "parent", "grupp",
               "fabrikat", "lk", "tim_per_enhet", "inkop", "kalkylgrupp", "status", "notering")


def ny_id() -> str:
    return "r" + uuid.uuid4().hex[:10]


def _f(v: Any) -> float | None:
    if v is None or v == "":
        return None
    try:
        return float(str(v).replace(" ", "").replace(",", "."))
    except (TypeError, ValueError):
        return None


def normalisera(r: dict[str, Any]) -> dict[str, Any]:
    """En rad med alla fält på plats och rätt sorts värden. Okända fält tas bort."""
    typ = r.get("typ") if r.get("typ") in TYPER else "artikel"
    roll = r.get("roll") if r.get("roll") in ROLLER else "ordinarie"
    g = r.get("grupp") if isinstance(r.get("grupp"), dict) else {}
    out = {
        "id": str(r.get("id") or ny_id())[:64], "typ": typ, "pos": str(r.get("pos") or "")[:120],
        "ama": str(r.get("ama") or "")[:32], "sida": str(r.get("sida") or "")[:16],
        "text": str(r.get("text") or "")[:500], "foreskrift": str(r.get("foreskrift") or "")[:500],
        "rsk": str(r.get("rsk") or "").strip()[:32], "artikel": str(r.get("artikel") or "")[:255],
        "antal": _f(r.get("antal")), "enhet": str(r.get("enhet") or ("st" if typ in ("artikel", "paket", "komponent") else ""))[:16],
        "brutto": _f(r.get("brutto")), "rabattgrupp": str(r.get("rabattgrupp") or "")[:32],
        "rabatt_pct": _f(r.get("rabatt_pct")), "netto": _f(r.get("netto")), "extra_pct": _f(r.get("extra_pct")),
        "pris_enligt": str(r.get("pris_enligt") or "")[:120], "inkop": _f(r.get("inkop")),
        "roll": roll, "alt_for": str(r.get("alt_for") or "")[:64], "valgrupp": str(r.get("valgrupp") or "")[:80],
        "variant": str(r.get("variant") or "")[:80], "vald": bool(r.get("vald")), "parent": str(r.get("parent") or "")[:64],
        "grupp": {k: str(g.get(k) or "")[:80] for k in ("system", "plan", "rum")},
        "kalkylgrupp": str(r.get("kalkylgrupp") or r.get("rabattgrupp") or "")[:32],
        "fabrikat": str(r.get("fabrikat") or "")[:120], "lk": str(r.get("lk") or "")[:4],
        "tim_per_enhet": _f(r.get("tim_per_enhet")), "tim_kalla": str(r.get("tim_kalla") or "")[:120],
        "status": r.get("status") if r.get("status") in STATUSAR else "ny",
        "kalla": str(r.get("kalla") or "")[:120], "val": str(r.get("val") or "")[:120],
        "flaggor": [str(f)[:200] for f in (r.get("flaggor") or [])][:12],
        "manuellt": [str(f)[:32] for f in (r.get("manuellt") or []) if f][:24],
        "notering": str(r.get("notering") or "")[:500],
    }
    return out


def _extra(r: dict[str, Any], st: dict[str, Any], grupp_av: str) -> tuple[float, str]:
    if r.get("extra_pct") is not None:
        return float(r["extra_pct"]), "raden"
    ex = st.get("extra") or {}
    kg = str(r.get("kalkylgrupp") or r.get("rabattgrupp") or "")
    best = None
    for pre, pct in (ex.get("kalkylgrupper") or {}).items():
        if pre and kg.startswith(pre) and _f(pct) is not None and (best is None or len(pre) > len(best[0])):
            best = (pre, float(_f(pct)))
    if best:
        return best[1], f"kalkylgrupp {best[0]}"
    gv = gruppnyckel(r, grupp_av)
    gp = (ex.get("grupper") or {}).get(gv)
    if gv and _f(gp) is not None:
        return float(_f(gp)), f"grupp {gv}"
    if _f(ex.get("offert")) is not None:
        return float(_f(ex.get("offert"))), "hela offerten"
    return 0.0, ""


def gruppnyckel(r: dict[str, Any], grupp_av: str) -> str:
    if grupp_av == "kalkylgrupp":
        return str(r.get("kalkylgrupp") or r.get("rabattgrupp") or "")
    if grupp_av == "ama":
        return str(r.get("ama") or "")
    return str((r.get("grupp") or {}).get(grupp_av) or "")


def prissatt(r: dict[str, Any], pris: Callable[[str], dict[str, Any]] | None) -> dict[str, Any]:
    """Brutto, kundens rabatt och netto. Det någon skrivit in för hand står kvar; annars räknas det ur artikeln."""
    man = set(r.get("manuellt") or [])
    if r["typ"] in ("rubrik", "notering"):
        return r
    if r.get("rsk") and pris is not None and r["typ"] != "kalkylpost":
        p = pris(r["rsk"]) or {}
        if p.get("brutto") is not None and "brutto" not in man:
            r["brutto"] = p["brutto"]
        if p.get("rabattgrupp") and not r.get("rabattgrupp"):
            r["rabattgrupp"] = p["rabattgrupp"]
            r["kalkylgrupp"] = r.get("kalkylgrupp") or p["rabattgrupp"]
        if "netto" not in man and "rabatt_pct" not in man and (p.get("netto") is not None or p.get("brutto") is not None):
            r["rabatt_pct"] = p.get("rabatt_pct")
            r["netto"] = p.get("netto")
            r["pris_enligt"] = p.get("pris_enligt") or r.get("pris_enligt") or ""
        if p.get("inkop") is not None and "inkop" not in man:
            r["inkop"] = p["inkop"]
        if p.get("namn") and not r.get("artikel"):
            r["artikel"] = p["namn"]
    if "netto" not in man and r.get("brutto") is not None and ("rabatt_pct" in man or r.get("netto") is None):
        r["netto"] = round(float(r["brutto"]) * (1 - float(r.get("rabatt_pct") or 0) / 100.0), 2)
        if "rabatt_pct" in man:
            r["pris_enligt"] = "rabatt angiven för hand"
    if "netto" in man:
        r["pris_enligt"] = "pris angivet för hand"
    return r


def raknas(r: dict[str, Any], st: dict[str, Any], forsta_variant: dict[str, str]) -> tuple[bool, str]:
    """Om raden räknas i offertens ordinarie summa, och varför inte."""
    if r["typ"] in ("rubrik", "notering"):
        return False, "text"
    if r["typ"] == "komponent" and r.get("parent"):
        return False, "ingår i paketet"
    if r.get("valgrupp"):
        vald = (st.get("valgrupper") or {}).get(r["valgrupp"]) or forsta_variant.get(r["valgrupp"], "")
        if r.get("variant") != vald:
            return False, f"inte vald i valgruppen {r['valgrupp']}"
    if r["roll"] == "alternativ":
        return False, "alternativ"
    if r["roll"] == "tillval" and not r.get("vald"):
        return False, "tillval, inte valt"
    return True, ""


def berakna(rows: list[dict[str, Any]], st: dict[str, Any] | None = None,
            pris: Callable[[str], dict[str, Any]] | None = None) -> dict[str, Any]:
    """Räknar om hela offerten. Returnerar {"rows": [...], "totals": {...}}."""
    st = st or {}
    grupp_av = st.get("gruppering") if st.get("gruppering") in GRUPPERING else "system"
    timpris = float(_f(st.get("timpris")) or 0.0)
    normtider = bool(st.get("normtider"))
    rows = [prissatt(normalisera(r), pris) for r in rows]
    for r in rows:                                   # flaggorna som räkningen själv sätter sätts om varje gång
        r["flaggor"] = [f for f in r["flaggor"] if f not in RAKNADE_FLAGGOR]
    by_id = {r["id"]: r for r in rows}
    forsta: dict[str, str] = {}
    for r in rows:
        if r.get("valgrupp") and r["valgrupp"] not in forsta and r.get("variant"):
            forsta[r["valgrupp"]] = r["variant"]
    # komponenternas summa per paket
    komp: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in rows:
        if r["typ"] == "komponent" and r.get("parent") in by_id:
            komp[r["parent"]].append(r)
    flaggor_offert: list[str] = []
    for r in rows:
        if r["typ"] in ("rubrik", "notering"):
            r["pris"] = r["summa"] = None
            r["raknas"], r["varfor"] = False, "text"
            continue
        if r["typ"] == "paket" and r.get("netto") is None and komp.get(r["id"]):
            delar = 0.0
            for k in komp[r["id"]]:
                e, _ = _extra(k, st, grupp_av)
                kp = None if k.get("netto") is None else float(k["netto"]) * (1 - e / 100.0)
                delar += (kp or 0.0) * float(k.get("antal") or 0)
            r["pris_enligt"] = "summan av paketets komponenter"
            netto = round(delar, 2)
            r["_netto_paket"] = netto
        else:
            netto = r.get("netto")
        e, var = _extra(r, st, grupp_av) if r.get("_netto_paket") is None else (0.0, "")
        r["extra_tillampad"], r["extra_kalla"] = e, var
        r["pris"] = None if netto is None else round(float(netto) * (1 - e / 100.0), 2)
        q = float(r.get("antal") or 0)
        r["summa"] = None if r["pris"] is None else round(q * r["pris"], 2)
        r["inkop_summa"] = None if r.get("inkop") is None else round(q * float(r["inkop"]), 2)
        if r["summa"] is not None and r["inkop_summa"] is not None:
            r["marginal_kr"] = round(r["summa"] - r["inkop_summa"], 2)
            r["marginal_pct"] = round(100 * r["marginal_kr"] / r["summa"], 1) if r["summa"] else None
        else:
            r["marginal_kr"] = r["marginal_pct"] = None
        if normtider and r.get("tim_per_enhet") is not None:
            r["timmar"] = round(q * float(r["tim_per_enhet"]), 2)
            r["arbete_kr"] = round(r["timmar"] * timpris, 2)
        else:
            r["timmar"] = r["arbete_kr"] = None
        r["raknas"], r["varfor"] = raknas(r, st, forsta)
        r.pop("_netto_paket", None)
        if r["raknas"] or r["typ"] == "komponent":
            if r.get("antal") is None:
                r["flaggor"] = sorted(set(r["flaggor"]) | {"antal saknas"})
            if r.get("pris") is None and r["typ"] != "komponent":
                r["flaggor"] = sorted(set(r["flaggor"]) | {"pris saknas"})
        if r["roll"] == "alternativ" and r.get("alt_for") and r["alt_for"] not in by_id:
            r["flaggor"] = sorted(set(r["flaggor"]) | {"raden alternativet ersätter finns inte"})
    return {"rows": rows, "totals": summera(rows, st, forsta)}


def _add(acc: dict[str, float], r: dict[str, Any], sign: float = 1.0) -> None:
    acc["summa"] += sign * float(r.get("summa") or 0)
    acc["inkop"] += sign * float(r.get("inkop_summa") or 0)
    acc["timmar"] += sign * float(r.get("timmar") or 0)
    acc["arbete"] += sign * float(r.get("arbete_kr") or 0)


def _ny() -> dict[str, float]:
    return {"summa": 0.0, "inkop": 0.0, "timmar": 0.0, "arbete": 0.0}


def _rund(a: dict[str, float]) -> dict[str, Any]:
    out: dict[str, Any] = {k: round(v, 2) for k, v in a.items()}
    out["total"] = round(a["summa"] + a["arbete"], 2)
    out["marginal_kr"] = round(a["summa"] - a["inkop"], 2) if a["inkop"] else None
    out["marginal_pct"] = round(100 * (a["summa"] - a["inkop"]) / a["summa"], 1) if a["inkop"] and a["summa"] else None
    return out


def summera(rows: list[dict[str, Any]], st: dict[str, Any], forsta: dict[str, str]) -> dict[str, Any]:
    grupp_av = st.get("gruppering") if st.get("gruppering") in GRUPPERING else "system"
    by_id = {r["id"]: r for r in rows}
    ordinarie = _ny()
    per_grupp: dict[str, dict[str, float]] = defaultdict(_ny)
    per_kg: dict[str, dict[str, float]] = defaultdict(_ny)
    per_po: dict[str, dict[str, float]] = defaultdict(_ny)
    for r in rows:
        if not r.get("raknas"):
            continue
        _add(ordinarie, r)
        _add(per_grupp[gruppnyckel(r, grupp_av) or "(ingen)"], r)
        kg = str(r.get("kalkylgrupp") or r.get("rabattgrupp") or "")
        _add(per_kg[kg or "(ingen)"], r)
        _add(per_po[kg[:2] or "(ingen)"], r)
    # alternativen: varje alternativ ersätter sin rad; summan med alternativ och skillnaden mot ordinarie
    inkl = dict(ordinarie)
    alternativ = []
    ersatta: set[str] = set()
    for r in rows:
        if r["roll"] != "alternativ" or r["typ"] in ("rubrik", "notering", "komponent"):
            continue
        mal = by_id.get(r.get("alt_for") or "")
        skillnad = float(r.get("summa") or 0) - (float(mal.get("summa") or 0) if mal and mal.get("raknas") and mal["id"] not in ersatta else 0.0)
        if mal and mal.get("raknas") and mal["id"] not in ersatta:
            _add(inkl, mal, -1)
            ersatta.add(mal["id"])
        _add(inkl, r)
        alternativ.append({"id": r["id"], "text": r.get("text") or r.get("artikel"), "alt_for": r.get("alt_for") or "",
                           "summa": r.get("summa"), "skillnad": round(skillnad, 2)})
    tillval = [{"id": r["id"], "text": r.get("text") or r.get("artikel"), "summa": r.get("summa"), "vald": r.get("vald")}
               for r in rows if r["roll"] == "tillval" and r["typ"] not in ("rubrik", "notering", "komponent")]
    valgrupper: dict[str, dict[str, Any]] = {}
    for r in rows:
        if not r.get("valgrupp") or r["typ"] in ("rubrik", "notering", "komponent"):
            continue
        g = valgrupper.setdefault(r["valgrupp"], {"vald": (st.get("valgrupper") or {}).get(r["valgrupp"]) or forsta.get(r["valgrupp"], ""),
                                                   "varianter": {}})
        g["varianter"][r.get("variant") or ""] = round(g["varianter"].get(r.get("variant") or "", 0.0) + float(r.get("summa") or 0), 2)
    ant = {"rader": sum(1 for r in rows if r["typ"] not in ("rubrik", "notering")),
           "kontrollerade": sum(1 for r in rows if r["typ"] not in ("rubrik", "notering") and r["status"] == "kontrollerad"),
           "flaggade": sum(1 for r in rows if r.get("flaggor") and r["typ"] not in ("rubrik", "notering")),
           "utan_pris": sum(1 for r in rows if r.get("raknas") and r.get("pris") is None)}
    o = _rund(ordinarie)
    i = _rund(inkl)
    moms = round(o["total"] * 0.25, 2)
    return {"ordinarie": o, "inkl_alternativ": i, "skillnad": round(i["total"] - o["total"], 2),
            "alternativ": alternativ, "tillval": tillval, "valgrupper": valgrupper,
            "per_grupp": {k: _rund(v) for k, v in sorted(per_grupp.items())}, "gruppering": grupp_av,
            "per_kalkylgrupp": {k: _rund(v) for k, v in sorted(per_kg.items())},
            "per_produktomrade": {k: _rund(v) for k, v in sorted(per_po.items())},
            "antal": ant, "moms": moms, "total_inkl_moms": round(o["total"] + moms, 2),
            "klar_for_godkannande": ant["rader"] > 0 and ant["kontrollerade"] == ant["rader"] and not ant["utan_pris"]}


def for_kund(rows: list[dict[str, Any]], totals: dict[str, Any]) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Kundens version: interna kolumner bort, och inköp och marginal bort ur summorna."""
    keep_t = {k: v for k, v in totals.items() if k not in ("per_produktomrade",)}
    for k in ("ordinarie", "inkl_alternativ"):
        if k in keep_t:
            keep_t[k] = {a: b for a, b in keep_t[k].items() if a not in ("inkop", "marginal_kr", "marginal_pct")}
    for k in ("per_grupp", "per_kalkylgrupp"):
        keep_t[k] = {g: {a: b for a, b in v.items() if a not in ("inkop", "marginal_kr", "marginal_pct")}
                     for g, v in (keep_t.get(k) or {}).items()}
    keep_t.pop("antal", None)
    return [{k: v for k, v in r.items() if k not in INTERNA} for r in rows], keep_t


RAKNADE_FLAGGOR = ("antal saknas", "pris saknas", "raden alternativet ersätter finns inte")
DIFF_FALT = ("typ", "text", "rsk", "artikel", "antal", "enhet", "pris", "summa", "roll", "variant", "vald", "status")


def jamfor(fore: list[dict[str, Any]], efter: list[dict[str, Any]]) -> dict[str, Any]:
    """Vad som ändrats mellan två versioner, per rad: tillagd, borttagen, ändrad (fält för fält)."""
    a = {r["id"]: r for r in fore}
    b = {r["id"]: r for r in efter}
    tillagda = [{"id": i, "text": b[i].get("text") or b[i].get("artikel"), "summa": b[i].get("summa")} for i in b if i not in a]
    borttagna = [{"id": i, "text": a[i].get("text") or a[i].get("artikel"), "summa": a[i].get("summa")} for i in a if i not in b]
    andrade = []
    for i in b:
        if i in a:
            f = {k: [a[i].get(k), b[i].get(k)] for k in DIFF_FALT if a[i].get(k) != b[i].get(k)}
            if f:
                andrade.append({"id": i, "text": b[i].get("text") or b[i].get("artikel"), "falt": f})
    return {"tillagda": tillagda, "borttagna": borttagna, "andrade": andrade,
            "antal": len(tillagda) + len(borttagna) + len(andrade)}


# ---------------------------------------------------------------- uppdelning
PLAN = re.compile(r"\b(?:plan|vån(?:ing|\.)?|vaning)\s*([0-9]{1,2}|[a-zåäö]+)\b|\b(källare|entréplan|entreplan|vind|tak|bottenvåning|suterräng)\b", re.I)


def plan_ur(text: str) -> str:
    """Planet ur ritningens titel eller filnamn: 'PLAN 2', 'våning 3', 'Källare'. Inget gissas."""
    m = PLAN.search(text or "")
    if not m:
        return ""
    if m.group(2):
        return m.group(2).capitalize()
    return f"Plan {m.group(1).upper() if m.group(1).isdigit() else m.group(1).capitalize()}"


def system_ur(kod: str) -> str:
    """Systemet ur en beteckning: KV01-X7 -> KV01, S01-P2 -> S01, VS1-X52-xxx -> VS1."""
    k = (kod or "").strip().upper()
    m = re.match(r"([A-ZÅÄÖ]{1,4}\d{0,3}[A-Z]?)(?=[-/ ]|$)", k)
    return m.group(1) if m else ""


def system_nyckel(system: str) -> str:
    """Samma system oavsett hur numret skrivs: beskrivningens VS01 och ritningens VS1 är samma system."""
    return re.sub(r"(?<=[A-ZÅÄÖ])0+(?=\d)", "", (system or "").strip().upper())


# ---------------------------------------------------------------- rörmeter per rum
RUM_RADIE_PT = 250.0      # längre än så från närmaste rumsetikett: röret ligger inte i något namngivet rum
UTANFOR_RUM = "utanför namngivna rum"


def rumsnamn(rooms: list[dict[str, Any]]) -> list[tuple[float, float, str]]:
    """Rumsetiketterna som punkter med ett namn som skiljer rummen åt. HALL och KLK finns i varje lägenhet, så
    rummet får den närmaste lägenhetsetiketten framför sig när en sådan står på bladet."""
    lgh = [((r["bbox"][0] + r["bbox"][2]) / 2, (r["bbox"][1] + r["bbox"][3]) / 2, r.get("name") or "")
           for r in rooms if r.get("kind") == "lagenhet" and r.get("name")]
    out = []
    for r in rooms:
        if r.get("kind") != "rum":
            continue
        x, y = (r["bbox"][0] + r["bbox"][2]) / 2, (r["bbox"][1] + r["bbox"][3]) / 2
        namn = " ".join(v for v in (r.get("number"), r.get("name")) if v) or "rum"
        if lgh:
            d, ln = min((math.hypot(x - lx, y - ly), ln) for lx, ly, ln in lgh)
            if d < 3 * RUM_RADIE_PT:
                namn = f"{ln} {namn}"
        out.append((x, y, namn))
    return out


def per_rum(geometrier: list[list[list[float]]], punkter: list[tuple[float, float, str]],
            steg_pt: float = 5.0) -> dict[str, float]:
    """Hur stor del av rörens ritade längd som ligger närmast varje rumsetikett. Rören delas i korta bitar och
    varje bit går till den närmaste etiketten - brytpunkten mellan två rum hamnar mitt emellan etiketterna, inte
    vid väggen, eftersom bladet bara har etiketter och inga rumsgränser. Andelarna summerar till 1."""
    langd: dict[str, float] = {}
    if not punkter:
        return {}
    for g in geometrier:
        for a, b in zip(g, g[1:]):
            L = math.hypot(b[0] - a[0], b[1] - a[1])
            if L <= 0:
                continue
            n = max(1, int(L // steg_pt))
            for i in range(n):
                x = a[0] + (b[0] - a[0]) * (i + 0.5) / n
                y = a[1] + (b[1] - a[1]) * (i + 0.5) / n
                d, namn = min((math.hypot(x - px, y - py), nm) for px, py, nm in punkter)
                k = namn if d <= RUM_RADIE_PT else UTANFOR_RUM
                langd[k] = langd.get(k, 0.0) + L / n
    tot = sum(langd.values())
    return {k: v / tot for k, v in langd.items()} if tot > 0 else {}
