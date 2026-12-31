"""Registrering i Salesforce: varje affär i CRM:et blir en affärsmöjlighet (Opportunity) i Salesforce, så länge
Salesforce används.

Kravet: offerten registreras automatiskt i CRM-modulen, och i Salesforce så länge det används. CRM-modulen är
källan. Salesforce får en kopia som hålls i fas: titel, steg, belopp, avslutsdatum och kund.

Hur det går till:

* När en affär skapas eller ändras (offerten startas eller sparas i offertverktyget, steget byts) köas affären
  här, en rad per affär. Det som skickas läses ur affären när det skickas, inte när det köades.
* En bakgrundstråd skickar kön var 30:e sekund. En administratör kan också skicka direkt och se varje affärs
  senaste försök och fel under Administration.
* Posten skrivs med upsert på ett externt id-fält (offertens ID), så att samma affär aldrig blir två poster
  hur många gånger den än skickas.
* Kunden: har kunden importerats från Salesforce bär den kontots id (`extern_id`) och det används. Annars slås
  kontot upp på kundnumret. Hittas inget konto skickas affären utan konto, och det står i raden.

Anslutningen är en Connected App i Salesforce med OAuth 2.0 client credentials. Uppgifterna sätts som
miljövariabler i Railway: SALESFORCE_LOGIN_URL (organisationens My Domain, t.ex. https://dahl.my.salesforce.com),
SALESFORCE_CLIENT_ID och SALESFORCE_CLIENT_SECRET. Valfria: SALESFORCE_API_VERSION, SALESFORCE_EXTERNT_ID_FALT
(fältet för offertens ID på Opportunity, standard Dahl_Offert_ID__c) och SALESFORCE_KUNDNR_FALT (kundnumret på
Account, standard AccountNumber). Utan uppgifterna köas affärerna ändå och står som "inte ansluten", så att
inget går förlorat när anslutningen slås på.
"""
from __future__ import annotations

import datetime as dt
import logging
import os
import re
import threading
from typing import Any, Callable

import httpx

log = logging.getLogger("vvs.salesforce")

STEG_STANDARD: dict[str, str] = {
    "Förfrågan": "Prospecting",
    "Kalkyl pågår": "Qualification",
    "Offert skickad": "Proposal/Price Quote",
    "Öppnad av kund": "Proposal/Price Quote",
    "Förhandling": "Negotiation/Review",
    "Beställningsunderlag inkommet": "Negotiation/Review",
    "Vunnen": "Closed Won",
    "Delvis vunnen": "Closed Won",
    "Förlorad": "Closed Lost",
}
SETTING = "salesforce"
MAX_FORSOK = 8
_SF_ID = re.compile(r"^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$")


def _env(name: str, default: str = "") -> str:
    return (os.environ.get(name) or default).strip()


def installning() -> dict[str, Any]:
    return {"login_url": _env("SALESFORCE_LOGIN_URL").rstrip("/"),
            "client_id": _env("SALESFORCE_CLIENT_ID"),
            "client_secret": _env("SALESFORCE_CLIENT_SECRET"),
            "api_version": _env("SALESFORCE_API_VERSION", "v61.0"),
            "externt_id_falt": _env("SALESFORCE_EXTERNT_ID_FALT", "Dahl_Offert_ID__c"),
            "kundnr_falt": _env("SALESFORCE_KUNDNR_FALT", "AccountNumber")}


def saknas() -> list[str]:
    """Miljövariablerna som saknas för att anslutningen ska fungera."""
    c = installning()
    return [n for n, k in (("SALESFORCE_LOGIN_URL", "login_url"), ("SALESFORCE_CLIENT_ID", "client_id"),
                           ("SALESFORCE_CLIENT_SECRET", "client_secret")) if not c[k]]


def ansluten() -> bool:
    return not saknas()


def steg_karta(db) -> dict[str, str]:
    """CRM-steg till Salesforce-steg: standardkartan med administratörens ändringar."""
    from .db import ServiceSetting
    row = db.get(ServiceSetting, SETTING)
    v = (row.value or {}).get("v") if row is not None and isinstance(row.value, dict) else None
    return {**STEG_STANDARD, **{k: str(x) for k, x in ((v or {}).get("steg") or {}).items() if x}}


def satt_steg_karta(db, karta: dict[str, str], user_id: str | None = None) -> dict[str, str]:
    from .db import ServiceSetting
    ren = {k: str(v).strip() for k, v in karta.items() if k in STEG_STANDARD and str(v).strip()}
    row = db.get(ServiceSetting, SETTING)
    if row is None:
        row = ServiceSetting(key=SETTING, value={"v": {"steg": ren}})
        db.add(row)
    else:
        row.value = {"v": {**((row.value or {}).get("v") or {}), "steg": ren}}
    if hasattr(row, "updated_by") and user_id:
        row.updated_by = user_id
    db.commit()
    return steg_karta(db)


# ---------------------------------------------------------------- kön
def koa(db, deal, offert_id: str = "") -> None:
    """Köa affären för Salesforce. Anropas när affären skapas eller ändras; committas med anroparens session."""
    from .crm_models import SalesforceSync
    # en ny rad i samma anrop (offerten startas och steget sätts) är inte skriven än: den ska återanvändas
    r = next((x for x in db.new if isinstance(x, SalesforceSync) and x.deal_id == deal.id), None) \
        or db.get(SalesforceSync, deal.id)
    if r is None:
        r = SalesforceSync(deal_id=deal.id)
        db.add(r)
    if offert_id:
        r.offert_id = offert_id[:64]
    r.status = "väntar"
    r.forsok = 0
    r.andrad = dt.datetime.now(dt.timezone.utc)


def _offert_id(deal, rad) -> str:
    if rad.offert_id:
        return rad.offert_id
    m = re.match(r"^(\d{2}-\d{4,6})\b", deal.title or "")      # offertverktygets ID står först i titeln
    return m.group(1) if m else deal.id


def post_for(db, deal) -> dict[str, Any]:
    """Opportunity-fälten för affären, som de skickas."""
    karta = steg_karta(db)
    stang = deal.close_date or (dt.date.today() + dt.timedelta(days=30))
    return {"Name": (deal.title or "Affär")[:120], "StageName": karta.get(deal.stage, "Prospecting"),
            "Amount": int(deal.value_sek or 0), "CloseDate": stang.isoformat(),
            "Probability": int(deal.probability or 0),
            "Description": f"Registrerad från Dahls CRM. Steg i CRM: {deal.stage}."
                           + (f" Förlustorsak: {deal.lost_reason}." if deal.lost_reason else "")}


class _Klient:
    """En inloggning mot Salesforce och de få anrop registreringen behöver."""

    def __init__(self, c: dict[str, Any], transport: httpx.BaseTransport | None = None):
        self.c = c
        self.http = httpx.Client(timeout=20.0, transport=transport)
        r = self.http.post(c["login_url"] + "/services/oauth2/token",
                           data={"grant_type": "client_credentials", "client_id": c["client_id"],
                                 "client_secret": c["client_secret"]})
        if r.status_code != 200:
            raise RuntimeError(f"inloggningen i Salesforce nekades ({r.status_code}): {_fel(r)}")
        j = r.json()
        self.bas = (j.get("instance_url") or c["login_url"]).rstrip("/") + f"/services/data/{c['api_version']}"
        self.http.headers["Authorization"] = "Bearer " + j["access_token"]

    def konto(self, kundnr: str) -> str:
        if not kundnr:
            return ""
        q = f"SELECT Id FROM Account WHERE {self.c['kundnr_falt']} = '{kundnr.replace(chr(92), '').replace(chr(39), '')}' LIMIT 1"
        r = self.http.get(self.bas + "/query", params={"q": q})
        if r.status_code != 200:
            raise RuntimeError(f"kontot kunde inte slås upp ({r.status_code}): {_fel(r)}")
        rec = r.json().get("records") or []
        return rec[0]["Id"] if rec else ""

    def upsert(self, externt_id: str, falt: dict[str, Any]) -> str:
        from urllib.parse import quote
        url = f"{self.bas}/sobjects/Opportunity/{self.c['externt_id_falt']}/{quote(externt_id, safe='')}"
        r = self.http.patch(url, json=falt)
        if r.status_code not in (200, 201, 204):
            raise RuntimeError(f"affärsmöjligheten kunde inte sparas ({r.status_code}): {_fel(r)}")
        return (r.json().get("id") if r.content else "") or ""

    def close(self):
        self.http.close()


def _fel(r: httpx.Response) -> str:
    try:
        j = r.json()
        if isinstance(j, list) and j:
            return "; ".join(str(x.get("message") or x) for x in j)[:400]
        if isinstance(j, dict):
            return str(j.get("error_description") or j.get("message") or j)[:400]
    except Exception:                                     # noqa: BLE001
        pass
    return (r.text or "")[:400]


def skicka(db, max_rader: int = 25, transport: httpx.BaseTransport | None = None) -> dict[str, int]:
    """Skicka det som väntar. Returnerar hur många som skickades, fick fel eller väntar på anslutning."""
    from .crm_models import CrmCustomer, CrmDeal, SalesforceSync
    rader = (db.query(SalesforceSync).filter(SalesforceSync.status.in_(("väntar", "fel", "ej_ansluten")),
                                             SalesforceSync.forsok < MAX_FORSOK)
             .order_by(SalesforceSync.andrad).limit(max_rader).all())
    ut = {"skickade": 0, "fel": 0, "ej_ansluten": 0, "borttagna": 0}
    if not rader:
        return ut
    if not ansluten():
        for r in rader:
            if r.status != "ej_ansluten":
                r.status = "ej_ansluten"
                r.fel = "Salesforce är inte anslutet: " + ", ".join(saknas()) + " saknas i tjänstens miljövariabler."
            ut["ej_ansluten"] += 1
        db.commit()
        return ut
    try:
        k = _Klient(installning(), transport)
    except Exception as e:                                 # noqa: BLE001 - felet står på raderna
        for r in rader:
            r.status, r.fel, r.forsok = "fel", str(e)[:1000], r.forsok + 1
            ut["fel"] += 1
        db.commit()
        return ut
    try:
        for r in rader:
            deal = db.get(CrmDeal, r.deal_id)
            if deal is None:
                r.status, r.fel = "borttagen", "Affären är borttagen i CRM:et. Posten i Salesforce rörs inte."
                ut["borttagna"] += 1
                continue
            try:
                falt = post_for(db, deal)
                kund = db.get(CrmCustomer, deal.customer_id) if deal.customer_id else None
                konto = ""
                if kund is not None:
                    konto = kund.extern_id if _SF_ID.match(kund.extern_id or "") and (kund.extern_id or "").startswith("001") \
                        else k.konto(kund.motor_customer_id or "")
                if konto:
                    falt["AccountId"] = konto
                r.offert_id = _offert_id(deal, r)
                sf_id = k.upsert(r.offert_id, falt)
                r.sf_id = sf_id or r.sf_id
                r.status, r.fel = "skickad", ("" if konto or kund is None else "Inget konto i Salesforce för kunden - "
                                              "affären skickades utan konto.")
                r.skickat = falt
                r.skickad_at = dt.datetime.now(dt.timezone.utc)
                ut["skickade"] += 1
            except Exception as e:                         # noqa: BLE001
                r.status, r.fel, r.forsok = "fel", str(e)[:1000], r.forsok + 1
                ut["fel"] += 1
        db.commit()
    finally:
        k.close()
    return ut


def lage(db, n: int = 50) -> dict[str, Any]:
    """Det administratören ser: anslutningen, kön och de senaste raderna."""
    from sqlalchemy import func
    from .crm_models import CrmDeal, SalesforceSync
    per = dict(db.query(SalesforceSync.status, func.count()).group_by(SalesforceSync.status).all())
    rader = db.query(SalesforceSync).order_by(SalesforceSync.andrad.desc()).limit(n).all()
    titlar = {d.id: d.title for d in db.query(CrmDeal).filter(CrmDeal.id.in_([r.deal_id for r in rader])).all()} if rader else {}
    c = installning()
    return {"ansluten": ansluten(), "saknas": saknas(), "login_url": c["login_url"], "api_version": c["api_version"],
            "externt_id_falt": c["externt_id_falt"], "kundnr_falt": c["kundnr_falt"],
            "per_status": per, "steg": steg_karta(db), "standard_steg": STEG_STANDARD,
            "rader": [{"deal_id": r.deal_id, "titel": titlar.get(r.deal_id, ""), "offert_id": r.offert_id,
                       "status": r.status, "sf_id": r.sf_id, "fel": r.fel, "forsok": r.forsok,
                       "andrad": r.andrad.isoformat() if r.andrad else None,
                       "skickad_at": r.skickad_at.isoformat() if r.skickad_at else None} for r in rader]}


def igen(db, deal_id: str) -> None:
    from .crm_models import SalesforceSync
    r = db.get(SalesforceSync, deal_id)
    if r is not None:
        r.status, r.forsok, r.andrad = "väntar", 0, dt.datetime.now(dt.timezone.utc)
        db.commit()


# ---------------------------------------------------------------- bakgrundstråden
_trad: threading.Thread | None = None


def starta(session_factory: Callable, intervall_s: float = 30.0) -> None:
    """Skicka kön i bakgrunden. Gör ingenting så länge Salesforce inte är anslutet."""
    global _trad
    if _trad is not None:
        return
    stopp = threading.Event()

    def kor():
        while not stopp.wait(intervall_s):
            if not ansluten():
                continue
            try:
                with session_factory() as db:
                    skicka(db)
            except Exception:                              # noqa: BLE001 - tråden får aldrig dö av ett fel
                log.warning("Salesforce-kön kunde inte skickas", exc_info=True)

    _trad = threading.Thread(target=kor, name="salesforce", daemon=True)
    _trad.start()
