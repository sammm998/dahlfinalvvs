"""M3-flödet: kunddatat som M3 skickar varje natt, taget emot i CRM:et med samma fält och regler som i Salesforce.

Fältlistan hårdkodas inte. Den läses ur integrationens egen mappningsbok ("Interface Fields and Mapping", Excel):
bladet med M3-källan (fält, ZCUCRM-namn, typ, nattlig integration, engångsmigrering, kommentar) och
mappningstabellen mot Salesforce (målfält, regler för sammanslagning, översättning och datumformat). En ny version
av boken laddas upp och gäller från nästa fil, utan att någon kod ändras. Innan en bok laddats upp gäller en liten
grundkatalog med M3:s standardfält för kunden, så att flödet går att prova direkt.

Själva dagsfilen är semikolonseparerad. Har den en rubrikrad läses kolumnerna efter namn (ZCUCRM-namnet, M3-namnet
eller Salesforce-namnet); saknar den rubrik läses de efter löpnumret i källfilen, som boken anger.

Varje kund sparas med alla fält som de kom (`falt`) och med Salesforce-värdena efter reglerna (`sf`), och det som
ändrats sedan förra filen sparas som en rad per fält. Kundkortet i CRM:et (namn, organisationsnummer, ort, distrikt,
kundnummer) hålls i takt med M3; det säljaren själv skrivit in skrivs inte över.
"""
from __future__ import annotations

import csv
import datetime as dt
import hashlib
import hmac
import io
import re
import secrets
from typing import Any

from fastapi import APIRouter, Depends, File, Header, HTTPException, Query, Response, UploadFile
from sqlalchemy import JSON, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, Session, mapped_column

from .auth import current_admin, current_user
from .crm_models import CrmContact, CrmCustomer
from .db import Base, ServiceSetting, User, _now, _uuid, get_db

router = APIRouter(prefix="/api/crm/m3", tags=["crm-m3"])
maskin = APIRouter(prefix="/api/crm/m3", tags=["crm-m3"])

KATALOG = "crm:m3:katalog"
NYCKEL = "crm:m3:nyckel"
MAX_BYTES = 60 * 1024 * 1024


# ------------------------------------------------------------------------------------------------ tabellerna

class CrmM3Account(Base):
    """En kund som M3 skickat: alla fält som de kom och Salesforce-värdena efter mappningens regler."""
    __tablename__ = "crm_m3_accounts"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    kundnr: Mapped[str] = mapped_column(String(32), unique=True, index=True)
    customer_id: Mapped[str | None] = mapped_column(ForeignKey("crm_customers.id"), nullable=True, index=True)
    falt: Mapped[dict] = mapped_column(JSON, default=dict)
    sf: Mapped[dict] = mapped_column(JSON, default=dict)
    overordnat: Mapped[str] = mapped_column(String(32), default="")
    feed_id: Mapped[str] = mapped_column(String(32), default="")
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class CrmM3Feed(Base):
    """En inläst fil: när, varifrån, hur många kunder, vad som blev nytt och ändrat, och vad som inte gick."""
    __tablename__ = "crm_m3_feeds"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now, index=True)
    kalla: Mapped[str] = mapped_column(String(16), default="fil")           # fil | maskin
    lage: Mapped[str] = mapped_column(String(16), default="natt")           # natt | migrering
    filnamn: Mapped[str] = mapped_column(String(255), default="")
    av: Mapped[str] = mapped_column(String(255), default="")
    rader: Mapped[int] = mapped_column(Integer, default=0)
    nya: Mapped[int] = mapped_column(Integer, default=0)
    andrade: Mapped[int] = mapped_column(Integer, default=0)
    oforandrade: Mapped[int] = mapped_column(Integer, default=0)
    falt_andringar: Mapped[int] = mapped_column(Integer, default=0)
    kolumner: Mapped[list] = mapped_column(JSON, default=list)
    okanda: Mapped[list] = mapped_column(JSON, default=list)
    fel: Mapped[list] = mapped_column(JSON, default=list)
    per_falt: Mapped[dict] = mapped_column(JSON, default=dict)
    katalog: Mapped[str] = mapped_column(String(120), default="")


class CrmM3Change(Base):
    """Ett fält som ändrats för en kund mellan två filer."""
    __tablename__ = "crm_m3_changes"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    feed_id: Mapped[str] = mapped_column(String(32), index=True)
    kundnr: Mapped[str] = mapped_column(String(32), index=True)
    falt: Mapped[str] = mapped_column(String(64))
    fore: Mapped[str] = mapped_column(Text, default="")
    efter: Mapped[str] = mapped_column(Text, default="")
    at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


# ------------------------------------------------------------------------------------------------ katalogen

# Grundkatalogen: M3:s standardfält för kunden (tabellen OCUSMA), med ZCUCRM-namnet som M3 brukar ge dem. Den gäller
# tills mappningsboken laddats upp och ger kundkortet det det behöver: nummer, namn, adress, kredit och villkor.
_GRUND = [
    ("OKSTAT", "Status", "String"), ("OKCUNO", "Kundnummer", "String"), ("OKCUCL", "Kundgrupp", "String"),
    ("OKCUTP", "Kundtyp", "Decimal"), ("OKCUNM", "Kundnamn", "String"), ("OKCUA1", "Adressrad 1", "String"),
    ("OKCUA2", "Adressrad 2", "String"), ("OKCUA4", "Adressrad 4", "String"), ("OKPHNO", "Telefonnummer", "String"),
    ("OKCORG", "Organisationsnummer", "String"), ("OKTEPY", "Betalningsvillkor", "String"),
    ("OKSMCD", "Säljare", "String"), ("OKDISY", "Rabattmodell", "String"), ("OKDIGC", "Rabattgrupp", "String"),
    ("OKCUCD", "Valuta", "String"), ("OKPLTB", "Prislistetabell", "String"), ("OKSDST", "Distrikt", "String"),
    ("OKCSCD", "Land", "String"), ("OKPYNO", "Betalare", "String"), ("OKCUST", "Statistikkund", "String"),
    ("OKCRLM", "Kreditlimit 1", "Decimal"), ("OKCRL2", "Kreditlimit 2", "Decimal"), ("OKCRL3", "Kreditlimit 3", "Decimal"),
    ("OKBLCD", "Kundspärr", "Decimal"), ("OKTBLG", "Ej fakturerat ordervärde", "Decimal"),
    ("OKTOIN", "Fakturerat men ej betalt", "Decimal"), ("OKTDIN", "Förfallet", "Decimal"),
    ("OKPONO", "Postnummer", "String"), ("OKVRNO", "VAT registration number", "String"), ("OKTOWN", "Stad", "String"),
]


def grundkatalog() -> dict[str, Any]:
    falt = [{"seq": None, "tabell": "OCUSMA", "m3": m, "zc": "ZC" + m[2:], "etikett": e, "m3_etikett": "", "typ": t,
             "langd": None, "dec": None, "natt": True, "migrering": True, "kommentar": "", "regel": None, "sf": []}
            for m, e, t in _GRUND]
    return {"version": "grundkatalog (M3:s standardfält)", "kalla": "inbyggd", "falt": falt, "ej_matade": [],
            "laddad": None, "av": ""}


def _s(v: Any) -> str:
    return "" if v is None else str(v).strip()


def _ja(v: Any) -> bool:
    return _s(v).lower() in ("ja", "yes", "x", "1", "true")


def _int(v: Any) -> int | None:
    m = re.match(r"^\s*(\d+)", _s(v))
    return int(m.group(1)) if m else None


def _header(ws, krav: tuple[str, ...]) -> tuple[int, dict[str, int]] | None:
    """Raden där kolumnrubrikerna står: den första som har alla `krav` (gemener, delsträngar)."""
    for i, row in enumerate(ws.iter_rows(min_row=1, max_row=min(ws.max_row, 40), values_only=True), 1):
        cells = [_s(c).lower() for c in row]
        if all(any(k in c for c in cells) for k in krav):
            return i, {c: j for j, c in enumerate(cells) if c}
    return None


def _col(cols: dict[str, int], *namn: str) -> int | None:
    for n in namn:
        for c, j in cols.items():
            if c == n or c.startswith(n):
                return j
    return None


def regel(text: str) -> dict[str, Any] | None:
    """Mappningens regel i ord, tolkad: sammanslagning, översättning, datum, överordnat konto eller flagga."""
    t = (text or "").strip()
    if not t:
        return None
    if "OKPYNO" in t and "OKCUST" in t and "return" in t:
        return {"typ": "overordnat"}
    m = re.search(r"Concatenation:\s*([A-Za-z0-9_]+)\s*\+\s*\"(.*?)\"\s*\+\s*([A-Za-z0-9_]+)", t)
    if m:
        return {"typ": "sammanslagning", "a": m.group(1), "sep": m.group(2), "b": m.group(3)}
    par = re.findall(r"From\s*=?\s*\"([^\"]*)\"\s*to\s*\"([^\"]*)\"", t, flags=re.I)
    if par:
        ovr = re.search(r"Blank or other value\s*=\s*\"([^\"]*)\"", t, flags=re.I)
        return {"typ": "oversattning", "par": {a: b for a, b in par}, "annars": ovr.group(1) if ovr else None}
    if re.search(r"YYYYMMDD", t):
        return {"typ": "datum"}
    if re.search(r"har ett värde sätts", t, flags=re.I):
        return {"typ": "har_varde"}
    return {"typ": "otolkad", "text": t[:400]}


def las_mappningsbok(raw: bytes, filnamn: str = "") -> dict[str, Any]:
    """Mappningsboken som katalog. Kastar ValueError med en mening om vad som saknas."""
    import openpyxl
    try:
        wb = openpyxl.load_workbook(io.BytesIO(raw), data_only=True, read_only=True)
    except Exception as e:                                           # noqa: BLE001 - vad som helst som inte är xlsx
        raise ValueError("Filen gick inte att öppna som Excel (.xlsx).") from e
    kalla = mapp = None
    for ws in wb.worksheets:
        h = _header(ws, ("field name in zcucrm", "integration"))
        if h and kalla is None:
            kalla = (ws, h)
        h2 = _header(ws, ("target field", "source field"))
        if h2 and mapp is None:
            mapp = (ws, h2)
    if kalla is None:
        raise ValueError("Hittar inte bladet med M3-källan (kolumnerna \"Field name in ZCUCRM\" och \"Integration\").")
    ws, (hr, cols) = kalla
    c = {k: _col(cols, *v) for k, v in {
        "seq": ("sequence number",), "tabell": ("db table",), "label": ("label",), "besk": ("description",),
        "m3": ("field name",), "zc": ("field name in zcucrm",), "typ": ("data type",), "langd": ("length",),
        "dec": ("decimals",), "natt": ("integration",), "migr": ("migrering",), "kom": ("kommentar",),
        "trans": ("transformering",)}.items()}
    if c["m3"] == c["zc"]:                                          # "field name" fångade ZCUCRM-kolumnen
        c["m3"] = next((j for k, j in cols.items() if k == "field name"), None)
    falt: list[dict[str, Any]] = []
    for row in ws.iter_rows(min_row=hr + 1, values_only=True):
        g = lambda k: row[c[k]] if c[k] is not None and c[k] < len(row) else None   # noqa: E731
        natt, migr = _ja(g("natt")), _ja(g("migr"))
        m3, zc = _s(g("m3")), _s(g("zc"))
        seq = _int(g("seq"))
        # ett fält med löpnummer står i filen även om integrationskolumnen inte är ifylld än (säljkodens SGID)
        if seq is not None and not (natt or migr) and zc not in ("", "?"):
            natt = True
        if not (natt or migr) or not (m3 or zc):
            continue
        if m3 in ("?", "-"):
            m3 = ""
        if zc in ("?", "-"):
            zc = ""
        falt.append({"seq": seq, "tabell": _s(g("tabell")), "m3": m3, "zc": zc or m3,
                     "etikett": _s(g("besk")) or _s(g("label")).split(":")[-1].strip(), "m3_etikett": _s(g("label")),
                     "typ": _s(g("typ")) if _s(g("typ")) not in ("?",) else "", "langd": _int(g("langd")),
                     "dec": _int(g("dec")), "natt": natt, "migrering": migr, "kommentar": _s(g("kom")),
                     "regel": regel(_s(g("trans"))), "sf": []})
    if not falt:
        raise ValueError("Bladet med M3-källan har inga fält markerade för integrationen eller migreringen.")
    per_seq = {f["seq"]: f for f in falt if f["seq"] is not None}
    per_namn = {}
    for f in falt:
        for n in (f["m3"], f["zc"]):
            if n:
                per_namn.setdefault(n, f)
    ej: list[dict[str, Any]] = []
    if mapp is not None:
        ws2, (hr2, cols2) = mapp
        d = {k: _col(cols2, *v) for k, v in {
            "kalla": ("source field",), "seq": ("seq.no", "seq. no", "seq no"), "besk": ("source field description",),
            "null": ("can be null",), "regel": ("transformation",), "format": ("formatting",), "typ": ("data type",),
            "objekt": ("target object",), "etikett": ("target label",), "api": ("target field",),
            "kom": ("comments",)}.items()}
        objekt = ""
        for row in ws2.iter_rows(min_row=hr2 + 1, values_only=True):
            g = lambda k: row[d[k]] if d[k] is not None and d[k] < len(row) else None   # noqa: E731
            api = _s(g("api"))
            if not api:
                continue
            objekt = _s(g("objekt")) or objekt
            kallnamn = _s(g("kalla"))
            mal = {"api": api, "etikett": _s(g("etikett")), "objekt": objekt, "regel": regel(_s(g("regel"))),
                   "format": _s(g("format")), "kommentar": _s(g("kom")), "kan_vara_tomt": bool(_s(g("null")))}
            if kallnamn.lower().startswith("används ej"):
                ej.append({**mal, "varfor": _s(g("besk")) or "används ej"})
                continue
            seqs = [int(x) for x in re.findall(r"\d+", _s(g("seq")))]
            namn = [n for n in re.findall(r"[A-Z][A-Z0-9_]{3,}", kallnamn) if not n.startswith(("TBD", "MOD"))]
            kallor = [per_seq[s] for s in seqs if s in per_seq] or [per_namn[n] for n in namn if n in per_namn]
            if not kallor and namn:
                # ett fält som bara står i mappningstabellen (de sista e-postfälten): det kommer i filen ändå
                zc_namn = _s(g("typ")) if re.fullmatch(r"ZC[A-Z0-9]{2,}", _s(g("typ"))) else namn[0]
                f = {"seq": seqs[0] if seqs else None, "tabell": "", "m3": namn[0], "zc": zc_namn,
                     "etikett": _s(g("besk")) or mal["etikett"], "m3_etikett": "", "typ": "" if zc_namn != namn[0] else _s(g("typ")), "langd": None,
                     "dec": None, "natt": True, "migrering": True, "kommentar": "", "regel": None, "sf": []}
                falt.append(f)
                if f["seq"] is not None:
                    per_seq.setdefault(f["seq"], f)
                per_namn.setdefault(namn[0], f)
                kallor = [f]
            if not kallor:
                ej.append({**mal, "varfor": "källfältet saknas i M3-källan (" + (kallnamn or "tomt") + ")"})
                continue
            mal["kallor"] = [k["zc"] for k in kallor]
            kallor[0]["sf"].append(mal)
    titel = re.sub(r"\.xlsx$", "", filnamn or "", flags=re.I)
    return {"version": titel or "mappningsbok", "kalla": "mappningsbok", "falt": falt, "ej_matade": ej,
            "laddad": dt.datetime.now(dt.timezone.utc).isoformat(), "av": ""}


def katalog(db: Session) -> dict[str, Any]:
    row = db.get(ServiceSetting, KATALOG)
    v = (row.value or {}).get("v") if row is not None and isinstance(row.value, dict) else None
    return v if isinstance(v, dict) and v.get("falt") else grundkatalog()


def _spara_katalog(db: Session, kat: dict[str, Any] | None) -> None:
    row = db.get(ServiceSetting, KATALOG)
    if kat is None:
        if row is not None:
            db.delete(row)
    elif row is None:
        db.add(ServiceSetting(key=KATALOG, value={"v": kat}))
    else:
        row.value = {"v": kat}
    db.commit()


def alias(kat: dict[str, Any]) -> dict[str, str]:
    """Varje namn ett fält kan heta i en fil (ZCUCRM, M3, Salesforce, etiketten) -> nyckeln det sparas under."""
    out: dict[str, str] = {}
    for f in kat["falt"]:
        for n in [f["zc"], f["m3"], f["etikett"], *(m["api"] for m in f.get("sf") or [])]:
            if n:
                out.setdefault(n.strip().lower(), f["zc"])
    return out


def nyckel_for(kat: dict[str, Any], m3: str) -> str | None:
    """Nyckeln för ett M3-fält (OKCUNO -> ZCCUNO), eller None om katalogen inte har det."""
    for f in kat["falt"]:
        if f["m3"] == m3 or f["zc"] == m3:
            return f["zc"]
    return None


# ------------------------------------------------------------------------------------------------ värdena

def _tal(v: str) -> float | None:
    t = (v or "").strip().replace("\u00a0", "").replace(" ", "")
    if not t:
        return None
    if "," in t and "." in t:
        t = t.replace(".", "").replace(",", ".")
    else:
        t = t.replace(",", ".")
    try:
        return float(t)
    except ValueError:
        return None


def _datum(v: str) -> str | None:
    t = re.sub(r"\D", "", v or "")
    if len(t) != 8 or t == "00000000":
        return None
    try:
        return dt.date(int(t[:4]), int(t[4:6]), int(t[6:])).isoformat()
    except ValueError:
        return None


def _varde(f: dict[str, Any], raw: str) -> Any:
    """Fältets värde som det ska förstås: tal för Decimal (datum om fältet är ett datum), annars texten."""
    if raw is None or raw == "":
        return None
    if (f.get("typ") or "").lower().startswith("decimal"):
        if f.get("langd") == 8 and f.get("dec") in (0, None) and re.search(r"datum|date|t\.o\.m", f.get("etikett", "") + f.get("m3_etikett", ""), re.I):
            return _datum(raw)
        n = _tal(raw)
        return n if n is not None else raw
    return raw


def _sf_varden(kat: dict[str, Any], falt: dict[str, str]) -> dict[str, Any]:
    """Salesforce-värdena för en kund efter mappningens regler."""
    per = {f["zc"]: f for f in kat["falt"]}
    by_m3 = {f["m3"]: f["zc"] for f in kat["falt"] if f["m3"]}

    def v(namn: str) -> str:
        k = namn if namn in falt else by_m3.get(namn, namn)
        return (falt.get(k) or "").strip()

    out: dict[str, Any] = {}
    for f in kat["falt"]:
        if f.get("regel") and f["regel"].get("typ") == "har_varde" and not f.get("sf"):
            out[f["zc"]] = "1" if v(f["zc"]) else "0"
        for m in f.get("sf") or []:
            r = m.get("regel") or {}
            kallor = m.get("kallor") or [f["zc"]]
            a = v(kallor[0])
            typ = r.get("typ")
            if typ == "sammanslagning":
                b = v(kallor[1]) if len(kallor) > 1 else v(r.get("b", ""))
                val: Any = f"{a}{r.get('sep', ' - ')}{b}" if a and b else (a or None)
            elif typ == "oversattning":
                par = r.get("par") or {}
                val = par.get(a, r.get("annars") if r.get("annars") is not None else (a or None))
            elif typ == "datum" or (m.get("format") or "").upper() == "YYYY-MM-DD":
                val = _datum(a)
            elif typ == "overordnat":
                kund, betalare, koncern = v("OKCUNO"), v("OKPYNO"), v("OKCUST")
                if betalare and kund != betalare:
                    val = betalare
                elif kund == betalare and koncern and koncern != kund:
                    val = koncern
                else:
                    val = ""
            elif typ == "har_varde" or (f.get("regel") or {}).get("typ") == "har_varde":
                val = "1" if a else "0"
            else:
                val = _varde(per.get(kallor[0], f), a)
            out[m["api"]] = val
    return out


def las_fil(raw: bytes, kat: dict[str, Any]) -> dict[str, Any]:
    """Dagsfilen som rader {nyckel: text}. Rubrikrad läses efter namn; utan rubrik efter löpnumret i källfilen."""
    for enc in ("utf-8-sig", "cp1252", "latin-1"):
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    first = text.splitlines()[0] if text else ""
    delim = ";" if first.count(";") >= first.count(",") and first.count(";") >= first.count("\t") else (
        "\t" if first.count("\t") > first.count(",") else ",")
    rows = [r for r in csv.reader(io.StringIO(text), delimiter=delim) if any(c.strip() for c in r)]
    if not rows:
        return {"rader": [], "kolumner": [], "okanda": [], "rubrik": False}
    al = alias(kat)
    head = [c.strip().lower() for c in rows[0]]
    traff = sum(1 for c in head if c in al)
    if traff >= max(1, len(head) // 3):
        kol = [al.get(c) for c in head]
        okanda = [rows[0][i].strip() for i, k in enumerate(kol) if k is None and rows[0][i].strip()]
        data, rubrik = rows[1:], True
    else:
        per_seq = {f["seq"]: f["zc"] for f in kat["falt"] if f.get("seq")}
        if not per_seq:
            raise ValueError("Filen har ingen rubrikrad och katalogen har inga löpnummer: ladda upp mappningsboken "
                             "eller skicka filen med en rubrikrad.")
        bredd = max(len(r) for r in rows)
        kol = [per_seq.get(i + 1) for i in range(bredd)]
        okanda = [f"kolumn {i + 1}" for i, k in enumerate(kol) if k is None and any(i < len(r) and r[i].strip() for r in rows)]
        data, rubrik = rows, False
    ut = []
    for r in data:
        d: dict[str, str] = {}
        for i, k in enumerate(kol):
            if k and i < len(r) and (r[i].strip() or k not in d):     # två kolumner för samma fält: den ifyllda gäller
                d[k] = r[i].strip()
        ut.append(d)
    return {"rader": ut, "kolumner": sorted({k for k in kol if k}), "okanda": okanda, "rubrik": rubrik}


# ------------------------------------------------------------------------------------------------ inläsningen

def _kundkort(db: Session, kat: dict[str, Any], kundnr: str, falt: dict[str, str], per_mid: dict[str, CrmCustomer],
              per_org: dict[str, CrmCustomer]) -> CrmCustomer:
    """CRM-kunden för M3-kunden: samma kundnummer, annars samma organisationsnummer, annars en ny."""
    def v(m3: str) -> str:
        k = nyckel_for(kat, m3)
        return (falt.get(k) or "").strip() if k else ""

    org = v("OKCORG")
    c = per_mid.get(kundnr) or (per_org.get(re.sub(r"\D", "", org)) if org else None)
    if c is None:
        c = CrmCustomer(name=v("OKCUNM") or f"Kund {kundnr}", motor_customer_id=kundnr)
        db.add(c)
        db.flush()
    per_mid[kundnr] = c
    if org:
        per_org[re.sub(r"\D", "", org)] = c
    # det M3 äger: namn, kundnummer, organisationsnummer, ort och distrikt; kundgruppen bara om säljaren inte satt en
    if v("OKCUNM"):
        c.name = v("OKCUNM")[:255]
    c.motor_customer_id = kundnr
    if org:
        c.org_no = org[:32]
    if v("OKTOWN"):
        c.ort = v("OKTOWN")[:120]
    dist = v("OKSDST_Descr") or v("OKSDST")
    if dist:
        c.distrikt = dist[:64]
    grupp = v("OKCUCL_Descr") or v("OKCUCL")
    if grupp and not c.segment:
        c.segment = grupp[:64]
    return c


def importera(db: Session, raw: bytes, *, filnamn: str = "", av: str = "", kalla: str = "fil", lage: str = "natt",
              prov: bool = False) -> dict[str, Any]:
    """Läs in en dagsfil. prov=True visar vad som skulle hända utan att spara något."""
    kat = katalog(db)
    las = las_fil(raw, kat)
    knr = nyckel_for(kat, "OKCUNO") or "ZCCUNO"
    befintliga = {a.kundnr: a for a in db.query(CrmM3Account).all()}
    per_mid = {c.motor_customer_id: c for c in db.query(CrmCustomer).filter(CrmCustomer.motor_customer_id != "").all()}
    per_org = {re.sub(r"\D", "", c.org_no): c for c in db.query(CrmCustomer).filter(CrmCustomer.org_no != "").all()
               if re.sub(r"\D", "", c.org_no)}
    feed = CrmM3Feed(kalla=kalla, lage=lage, filnamn=filnamn[:255], av=av[:255], katalog=str(kat.get("version", ""))[:120],
                     kolumner=las["kolumner"], okanda=las["okanda"][:50])
    if not prov:
        db.add(feed)
        db.flush()
    fel: list[dict[str, Any]] = []
    per_falt: dict[str, int] = {}
    langa: dict[str, int] = {}
    nya = andrade = lika = n_andr = 0
    exempel: list[dict[str, Any]] = []
    sedda: set[str] = set()
    nu = dt.datetime.now(dt.timezone.utc)
    per = {f["zc"]: f for f in kat["falt"]}
    kontakt = nyckel_for(kat, "OKYREF")
    for i, rad in enumerate(las["rader"], 2 if las["rubrik"] else 1):
        kundnr = (rad.get(knr) or "").strip()
        if not kundnr:
            fel.append({"rad": i, "fel": "kundnummer saknas"})
            continue
        if kundnr in sedda:
            fel.append({"rad": i, "kund": kundnr, "fel": "kunden står två gånger i filen - den sista raden gäller"})
        sedda.add(kundnr)
        for k, val in rad.items():
            f = per.get(k)
            if f and f.get("langd") and (f.get("typ") or "").lower() == "string" and len(val) > f["langd"]:
                langa[k] = langa.get(k, 0) + 1             # räknas per fält: värdet sparas ändå, som det kom
        a = befintliga.get(kundnr)
        gamla = dict(a.falt or {}) if a else {}
        diff = {k: (gamla.get(k, ""), v) for k, v in rad.items() if (gamla.get(k) or "") != (v or "")}
        if a is None:
            nya += 1
        elif diff:
            andrade += 1
        else:
            lika += 1
        for k in diff:
            per_falt[k] = per_falt.get(k, 0) + 1
        if a is not None:
            n_andr += len(diff)
        if diff and len(exempel) < 25 and a is not None:
            exempel.append({"kund": kundnr, "namn": rad.get(nyckel_for(kat, "OKCUNM") or "", "") or "",
                            "andringar": [{"falt": k, "etikett": per.get(k, {}).get("etikett", k), "fore": f0, "efter": f1}
                                          for k, (f0, f1) in list(diff.items())[:8]]})
        if prov:
            continue
        falt = {**gamla, **rad}
        sf = _sf_varden(kat, falt)
        if a is None:
            a = CrmM3Account(kundnr=kundnr, created_at=nu)
            db.add(a)
            befintliga[kundnr] = a
        else:
            for k, (f0, f1) in diff.items():
                db.add(CrmM3Change(feed_id=feed.id, kundnr=kundnr, falt=k, fore=str(f0 or "")[:2000],
                                   efter=str(f1 or "")[:2000], at=nu))
        a.falt, a.sf, a.feed_id, a.updated_at = falt, sf, feed.id, nu
        a.overordnat = str(next((v for k, v in sf.items() if k.lower().startswith("parent")), "") or "")[:32]
        c = _kundkort(db, kat, kundnr, falt, per_mid, per_org)
        a.customer_id = c.id
        if lage == "migrering" and kontakt and (falt.get(kontakt) or "").strip():
            namn = falt[kontakt].strip()[:255]
            if not db.query(CrmContact).filter(CrmContact.customer_id == c.id, CrmContact.name == namn).first():
                db.add(CrmContact(customer_id=c.id, name=namn, role="Kontaktperson (M3)"))
    sammanfatt = {"rader": len(las["rader"]), "nya": nya, "andrade": andrade, "oforandrade": lika,
                  "falt_andringar": n_andr, "per_falt": dict(sorted(per_falt.items(), key=lambda x: -x[1])[:40]),
                  "kolumner": len(las["kolumner"]), "okanda": las["okanda"][:50], "rubrik": las["rubrik"],
                  "fel": fel[:200], "n_fel": len(fel), "exempel": exempel,
                  "for_langa": [{"falt": k, "etikett": per.get(k, {}).get("etikett", k), "max": per.get(k, {}).get("langd"), "rader": n}
                                for k, n in sorted(langa.items(), key=lambda x: -x[1])], "katalog": kat.get("version"),
                  "saknas": [f["zc"] for f in kat["falt"] if f.get("natt") and f["zc"] not in las["kolumner"]][:100]}
    if prov:
        db.rollback()
        return {**sammanfatt, "prov": True}
    feed.rader, feed.nya, feed.andrade, feed.oforandrade = len(las["rader"]), nya, andrade, lika
    feed.falt_andringar, feed.fel, feed.per_falt = n_andr, fel[:500], sammanfatt["per_falt"]
    db.commit()
    return {**sammanfatt, "id": feed.id, "prov": False}


# ------------------------------------------------------------------------------------------------ kredit och villkor

def kredit(kat: dict[str, Any], falt: dict[str, Any], idag: dt.date | None = None) -> dict[str, Any]:
    """Kundspärr, kreditlimit och vad som redan är utnyttjat, som M3 skickat det. Till orderverktyget."""
    idag = idag or dt.date.today()

    def t(m3: str) -> float | None:
        k = nyckel_for(kat, m3)
        return _tal(str(falt.get(k) or "")) if k else None

    def s(m3: str) -> str:
        k = nyckel_for(kat, m3)
        return str(falt.get(k) or "").strip() if k else ""

    sparr = int(t("OKBLCD") or 0)
    lim1 = t("OKCRLM")
    temp, temp_tom = t("ZKTCL3"), _datum(s("ZKTDC3"))
    temp_giltig = bool(temp and temp_tom and dt.date.fromisoformat(temp_tom) >= idag)
    limit = max([x for x in (lim1, temp if temp_giltig else None) if x]) if (lim1 or temp_giltig) else None
    ej_fakt, ej_betalt, forfallet = t("OKTBLG") or 0.0, t("OKTOIN") or 0.0, t("OKTDIN") or 0.0
    utnyttjat = ej_fakt + ej_betalt
    return {"sparr": sparr, "sparr_text": {0: "Ej spärrad", 1: "Delvis spärrad", 2: "Helt spärrad"}.get(sparr, str(sparr)),
            "limit": limit, "limit_1": lim1, "limit_2": t("OKCRL2"), "limit_3": t("OKCRL3"),
            "temporar": temp if temp_giltig else None, "temporar_tom": temp_tom if temp_giltig else None,
            "ej_fakturerat": ej_fakt, "ej_betalt": ej_betalt, "forfallet": forfallet, "utnyttjat": utnyttjat,
            "tillganglig": (limit - utnyttjat) if limit else None,
            "villkor": {"betalning": s("OKTEPY"), "leverans": s("OKCFC1"), "valuta": s("OKCUCD"),
                        "prislista": s("OKPLTB"), "rabattmodell": s("OKDISY_Descr") or s("OKDISY"),
                        "rabattgrupp": s("OKDIGC_Descr") or s("OKDIGC"), "ej_restorder": s("OKCFC3") == "1",
                        "kompletta_order": s("ZKALOK") == "1", "saljare": s("OKSMCD_Descr") or s("OKSMCD")},
            "adress": [x for x in (s("OKCUA1"), s("OKCUA2"), s("OKCUA4"), " ".join(y for y in (s("OKPONO"), s("OKTOWN")) if y)) if x]}


def konto(db: Session, kundnr: str) -> CrmM3Account | None:
    return db.query(CrmM3Account).filter(CrmM3Account.kundnr == kundnr).first() if kundnr else None


# ------------------------------------------------------------------------------------------------ nyckeln för maskinen

def _hash(k: str) -> str:
    return hashlib.sha256(k.encode()).hexdigest()


def _nyckel(db: Session) -> dict[str, Any] | None:
    row = db.get(ServiceSetting, NYCKEL)
    v = (row.value or {}).get("v") if row is not None and isinstance(row.value, dict) else None
    return v if isinstance(v, dict) and v.get("hash") else None


# ------------------------------------------------------------------------------------------------ HTTP

def _crm_las(user: User) -> None:
    """Alla inloggade i tjänsten når CRM:et; kundportalens konton loggar in på ett annat sätt och kommer inte hit."""
    return None


async def _las_upp(f: UploadFile) -> bytes:
    raw = await f.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise HTTPException(413, "Filen är större än 60 MB.")
    if not raw:
        raise HTTPException(422, "Filen är tom.")
    return raw


@router.get("/katalog")
def visa_katalog(user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Fälten som tas emot: M3-namn, ZCUCRM-namn, typ, nattligt eller engång, och vart de går i Salesforce."""
    _crm_las(user)
    k = katalog(db)
    return {**k, "n": len(k["falt"]), "n_natt": sum(1 for f in k["falt"] if f.get("natt")),
            "n_migrering": sum(1 for f in k["falt"] if f.get("migrering") and not f.get("natt")),
            "n_sf": sum(len(f.get("sf") or []) for f in k["falt"]),
            "n_regler": sum(1 for f in k["falt"] for m in (f.get("sf") or []) if m.get("regel")),
            "otolkade": [m["api"] for f in k["falt"] for m in (f.get("sf") or [])
                         if (m.get("regel") or {}).get("typ") == "otolkad"]}


@router.post("/katalog")
async def ladda_katalog(fil: UploadFile = File(...), admin: User = Depends(current_admin), db: Session = Depends(get_db)):
    """Ladda upp mappningsboken. Gäller från nästa dagsfil."""
    raw = await _las_upp(fil)
    try:
        kat = las_mappningsbok(raw, fil.filename or "")
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    kat["av"] = admin.email
    _spara_katalog(db, kat)
    return visa_katalog(admin, db)


@router.delete("/katalog")
def aterstall_katalog(admin: User = Depends(current_admin), db: Session = Depends(get_db)):
    _spara_katalog(db, None)
    return visa_katalog(admin, db)


@router.post("/flode")
async def ladda_flode(fil: UploadFile = File(...), lage: str = Query("natt", pattern="^(natt|migrering)$"),
                      prov: bool = False, admin: User = Depends(current_admin), db: Session = Depends(get_db)):
    """Läs in en dagsfil för hand (eller provläs den: prov=true sparar ingenting)."""
    raw = await _las_upp(fil)
    try:
        return importera(db, raw, filnamn=fil.filename or "", av=admin.email, kalla="fil", lage=lage, prov=prov)
    except ValueError as e:
        raise HTTPException(422, str(e)) from e


@maskin.post("/flode/maskin")
async def maskin_flode(fil: UploadFile = File(...), lage: str = Query("natt", pattern="^(natt|migrering)$"),
                       x_m3_nyckel: str = Header(default=""), db: Session = Depends(get_db)):
    """Integrationen skickar nattens fil hit med nyckeln i X-M3-Nyckel. Samma inläsning som för hand."""
    n = _nyckel(db)
    if not n or not x_m3_nyckel or not hmac.compare_digest(_hash(x_m3_nyckel), n["hash"]):
        raise HTTPException(401, "Fel eller saknad nyckel för M3-flödet")
    raw = await _las_upp(fil)
    try:
        return importera(db, raw, filnamn=fil.filename or "", av="M3-integrationen", kalla="maskin", lage=lage)
    except ValueError as e:
        raise HTTPException(422, str(e)) from e


@router.get("/nyckel")
def visa_nyckel(admin: User = Depends(current_admin), db: Session = Depends(get_db)):
    n = _nyckel(db)
    return {"finns": bool(n), "skapad": (n or {}).get("skapad"), "av": (n or {}).get("av"), "borjar": (n or {}).get("borjar")}


@router.post("/nyckel")
def ny_nyckel(admin: User = Depends(current_admin), db: Session = Depends(get_db)):
    """En ny nyckel för integrationen. Den visas bara nu; en gammal slutar gälla."""
    k = "m3_" + secrets.token_urlsafe(32)
    v = {"hash": _hash(k), "skapad": dt.datetime.now(dt.timezone.utc).isoformat(), "av": admin.email, "borjar": k[:7]}
    row = db.get(ServiceSetting, NYCKEL)
    if row is None:
        db.add(ServiceSetting(key=NYCKEL, value={"v": v}))
    else:
        row.value = {"v": v}
    db.commit()
    return {"nyckel": k, "skapad": v["skapad"]}


@router.delete("/nyckel")
def ta_bort_nyckel(admin: User = Depends(current_admin), db: Session = Depends(get_db)):
    row = db.get(ServiceSetting, NYCKEL)
    if row is not None:
        db.delete(row)
        db.commit()
    return {"finns": False}


@router.get("/korningar")
def korningar(user: User = Depends(current_user), db: Session = Depends(get_db)):
    _crm_las(user)
    feeds = db.query(CrmM3Feed).order_by(CrmM3Feed.created_at.desc()).limit(60).all()
    return {"korningar": [_feed_dict(f) for f in feeds], "konton": db.query(CrmM3Account).count(),
            "katalog": katalog(db).get("version")}


def _feed_dict(f: CrmM3Feed, hel: bool = False) -> dict[str, Any]:
    d = {"id": f.id, "at": f.created_at.isoformat() if f.created_at else None, "kalla": f.kalla, "lage": f.lage,
         "filnamn": f.filnamn, "av": f.av, "rader": f.rader, "nya": f.nya, "andrade": f.andrade,
         "oforandrade": f.oforandrade, "falt_andringar": f.falt_andringar, "n_fel": len(f.fel or []),
         "kolumner": len(f.kolumner or []), "katalog": f.katalog}
    if hel:
        d.update({"fel": f.fel or [], "okanda": f.okanda or [], "per_falt": f.per_falt or {}})
    return d


@router.get("/korningar/{fid}")
def korning(fid: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    _crm_las(user)
    f = db.get(CrmM3Feed, fid)
    if f is None:
        raise HTTPException(404, "Körningen finns inte")
    ch = db.query(CrmM3Change).filter(CrmM3Change.feed_id == fid).limit(300).all()
    per = {x["zc"]: x for x in katalog(db)["falt"]}
    return {**_feed_dict(f, True), "andringar": [{"kund": c.kundnr, "falt": c.falt, "etikett": per.get(c.falt, {}).get("etikett", c.falt),
                                                  "fore": c.fore, "efter": c.efter} for c in ch]}


@router.get("/konton")
def konton(q: str = "", sparr: bool = False, limit: int = 50, user: User = Depends(current_user),
           db: Session = Depends(get_db)):
    _crm_las(user)
    kat = katalog(db)
    namn, ort = nyckel_for(kat, "OKCUNM"), nyckel_for(kat, "OKTOWN")
    ql = q.strip().lower()
    ut = []
    for a in db.query(CrmM3Account).order_by(CrmM3Account.kundnr).all():
        f = a.falt or {}
        if ql and ql not in a.kundnr.lower() and ql not in str(f.get(namn) or "").lower():
            continue
        kr = kredit(kat, f)
        if sparr and not kr["sparr"]:
            continue
        ut.append({"kundnr": a.kundnr, "namn": f.get(namn) or "", "ort": f.get(ort) or "", "customer_id": a.customer_id,
                   "sparr": kr["sparr"], "sparr_text": kr["sparr_text"], "limit": kr["limit"],
                   "tillganglig": kr["tillganglig"], "forfallet": kr["forfallet"],
                   "uppdaterad": a.updated_at.isoformat() if a.updated_at else None})
        if len(ut) >= max(1, min(limit, 500)):
            break
    return {"konton": ut}


@router.get("/konton/{kundnr}")
def kontokort(kundnr: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Allt M3 skickat om kunden, i bokens ordning, med Salesforce-värdena och vad som ändrats."""
    _crm_las(user)
    a = konto(db, kundnr)
    if a is None:
        raise HTTPException(404, "M3 har inte skickat den kunden")
    kat = katalog(db)
    f = a.falt or {}
    rader = []
    for x in sorted(kat["falt"], key=lambda x: (x.get("seq") is None, x.get("seq") or 0)):
        rader.append({"seq": x.get("seq"), "tabell": x.get("tabell"), "m3": x["m3"], "zc": x["zc"], "etikett": x["etikett"],
                      "varde": f.get(x["zc"], ""), "tolkat": _varde(x, str(f.get(x["zc"]) or "")),
                      "natt": x.get("natt"), "kommentar": x.get("kommentar"),
                      "sf": [{"api": m["api"], "etikett": m["etikett"], "varde": (a.sf or {}).get(m["api"])} for m in x.get("sf") or []]})
    ch = (db.query(CrmM3Change).filter(CrmM3Change.kundnr == kundnr).order_by(CrmM3Change.at.desc()).limit(100).all())
    return {"kundnr": a.kundnr, "customer_id": a.customer_id, "overordnat": a.overordnat,
            "uppdaterad": a.updated_at.isoformat() if a.updated_at else None, "kredit": kredit(kat, f), "falt": rader,
            "historik": [{"at": c.at.isoformat() if c.at else None, "falt": c.falt, "fore": c.fore, "efter": c.efter} for c in ch]}


@router.get("/kund/{customer_id}")
def for_kund(customer_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Kundkortets M3-ruta: kredit och villkor för CRM-kunden, om M3 skickat den."""
    _crm_las(user)
    a = db.query(CrmM3Account).filter(CrmM3Account.customer_id == customer_id).first()
    if a is None:
        return {"finns": False}
    return {"finns": True, "kundnr": a.kundnr, "uppdaterad": a.updated_at.isoformat() if a.updated_at else None,
            "overordnat": a.overordnat, "kredit": kredit(katalog(db), a.falt or {})}


@router.get("/mall.csv")
def mall(user: User = Depends(current_user), db: Session = Depends(get_db)):
    """En tom fil med rubrikraden i rätt ordning: att skicka till den som bygger exporten ur M3."""
    _crm_las(user)
    kat = katalog(db)
    falt = sorted([f for f in kat["falt"] if f.get("natt")], key=lambda x: (x.get("seq") is None, x.get("seq") or 0))
    buf = io.StringIO()
    w = csv.writer(buf, delimiter=";", lineterminator="\r\n")
    w.writerow([f["zc"] for f in falt])
    return Response(buf.getvalue().encode("utf-8-sig"), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": 'attachment; filename="m3-kundflode-mall.csv"'})
