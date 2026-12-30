"""CRM: kundkortet, aktiviteter, kundvård, sökning, dubbletter, import från Salesforce och exempelprojektet.

Det som gör CRM:et användbart i vardagen, utöver pipelinen:

* **Aktiviteter.** Samtal, möten, mejl, besök och anteckningar loggas på kunden (och affären), med en uppföljning
  om man vill. Det är underlaget för "senast kontaktad" och för kundvården.
* **Kundkortet.** Allt om en kund på ett ställe: kontakter, affärer, öppen pipeline, vunnet, hitrate,
  förlustorsaker, aktiviteter och öppna uppgifter.
* **Kundvård.** Kunder som inte har hörts av på länge, och kunder som köpt förut men inte har någon öppen affär.
* **Sökning** över kunder, kontakter, affärer och förfrågningar.
* **Dubbletter** hittas på organisationsnummer och namn, och slås ihop utan att något försvinner.
* **Import från Salesforce** (konton, kontakter, affärsmöjligheter som CSV), med provkörning först.
* **Exempelprojektet**: påhittade kunder och affärer i alla steg, för att se hur allt hänger ihop. Det läggs in
  och tas bort med ett klick och märks som exempel överallt.

Åtkomsten följer resten av CRM:et: säljaren ser kunder i sina egna affärer och kunder utan affär, säljchef,
admin och kalkylator ser alla.
"""
from __future__ import annotations

import csv
import datetime as dt
import io
import re

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import crm_service as svc
from .auth import current_user
from .crm_api import SEES_ALL, _owner_user, _visible_deals, forbid_read_only, role_of
from .crm_models import (CrmActivity, CrmContact, CrmCustomer, CrmDeal, CrmEvent, CrmInquiry, CrmOfferLine,
                         CrmOfferVersion, CrmTask)
from .db import Base, User, _now, get_db

router = APIRouter(prefix="/api/crm", tags=["crm-kundvard"])

TYPER = {"samtal": "Samtal", "mote": "Möte", "mejl": "Mejl", "besok": "Besök", "anteckning": "Anteckning"}
SEGMENT = ("Installatör", "Byggentreprenör", "Fastighetsägare", "Industri", "Offentlig", "Övrigt")
CHEF = {"säljchef", "admin"}
AVSLUTADE = ("Vunnen", "Delvis vunnen", "Förlorad")


def _aware(d: dt.datetime | None) -> dt.datetime | None:
    if d is None:
        return None
    return d if d.tzinfo else d.replace(tzinfo=dt.timezone.utc)


def _namn(db: Session, uid: str) -> str:
    u = db.get(User, uid) if uid else None
    return (u.name or u.email) if u else ""


# ---------------------------------------------------------------- åtkomst
def _synliga_kunder(db: Session, user: User) -> list[CrmCustomer]:
    alla = db.query(CrmCustomer).order_by(CrmCustomer.name).all()
    if role_of(user) in SEES_ALL:
        return alla
    egna = {d.customer_id for d in _visible_deals(db, user).all() if d.customer_id}
    med_affar = {r[0] for r in db.query(CrmDeal.customer_id).filter(CrmDeal.customer_id.isnot(None)).distinct()}
    return [c for c in alla if c.id in egna or c.id not in med_affar or c.ansvarig_id == user.id]


def _kund_or_404(db: Session, user: User, cid: str) -> CrmCustomer:
    c = db.get(CrmCustomer, cid)
    if c is None or c.id not in {k.id for k in _synliga_kunder(db, user)}:
        raise HTTPException(status_code=404, detail="Kunden finns inte")
    return c


# ---------------------------------------------------------------- senast kontaktad
def _senaste_kontakt(db: Session, kund_ids: list[str]) -> dict[str, dt.datetime]:
    """Senaste aktivitet, kommentar eller utskick per kund. Ett stegbyte räknas inte: det är ingen kontakt."""
    ut: dict[str, dt.datetime] = {}
    if not kund_ids:
        return ut
    for cid, at in db.query(CrmActivity.customer_id, CrmActivity.at).filter(CrmActivity.customer_id.in_(kund_ids)):
        at = _aware(at)
        if cid not in ut or at > ut[cid]:
            ut[cid] = at
    rows = (db.query(CrmDeal.customer_id, CrmEvent.created_at, CrmEvent.kind, CrmEvent.text)
            .join(CrmEvent, CrmEvent.deal_id == CrmDeal.id).filter(CrmDeal.customer_id.in_(kund_ids)))
    for cid, at, kind, text in rows:
        # kommentarer och utskick till kunden räknas; stegbyten ("Steg: … → Offert skickad") gör det inte
        if kind != "comment" and not re.search(r"skickad till \d+ mottagare", text or ""):
            continue
        at = _aware(at)
        if cid not in ut or at > ut[cid]:
            ut[cid] = at
    return ut


# ---------------------------------------------------------------- kundkortet
class KortIn(BaseModel):
    segment: str | None = Field(default=None, max_length=64)
    ort: str | None = Field(default=None, max_length=120)
    ansvarig_id: str | None = Field(default=None, max_length=32)
    anteckning: str | None = Field(default=None, max_length=4000)


@router.get("/kundlista")
def kundlista(db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Kunderna med det man behöver för att välja vem man ska ringa: pipeline, vunnet och senast kontaktad."""
    kunder = _synliga_kunder(db, user)
    ids = [c.id for c in kunder]
    deals = _visible_deals(db, user).filter(CrmDeal.customer_id.in_(ids)).all() if ids else []
    per: dict[str, list[CrmDeal]] = {}
    for d in deals:
        per.setdefault(d.customer_id, []).append(d)
    kontakt = _senaste_kontakt(db, ids)
    antal_k = {cid: n for cid, n in _antal_kontakter(db, ids)}
    now = _now()
    ut = []
    for c in kunder:
        ds = per.get(c.id, [])
        vunna = [d for d in ds if d.stage in ("Vunnen", "Delvis vunnen")]
        forl = [d for d in ds if d.stage == "Förlorad"]
        sk = kontakt.get(c.id)
        ut.append({"id": c.id, "name": c.name, "org_no": c.org_no, "motor_customer_id": c.motor_customer_id,
                   "segment": c.segment, "ort": c.ort, "ansvarig": _namn(db, c.ansvarig_id), "ansvarig_id": c.ansvarig_id,
                   "exempel": bool(c.exempel), "kontakter": antal_k.get(c.id, 0), "affarer": len(ds),
                   "oppen_pipeline_sek": sum(d.value_sek for d in ds if d.stage not in AVSLUTADE),
                   "vunnet_sek": sum(d.value_sek for d in vunna),
                   "hitrate_procent": round(100 * len(vunna) / (len(vunna) + len(forl))) if (vunna or forl) else None,
                   "senast_kontakt": sk.isoformat() if sk else None,
                   "dagar_sedan_kontakt": (now - sk).days if sk else None})
    return {"kunder": ut, "segment": list(SEGMENT)}


def _antal_kontakter(db: Session, ids: list[str]):
    from sqlalchemy import func
    if not ids:
        return []
    return db.query(CrmContact.customer_id, func.count(CrmContact.id)).filter(CrmContact.customer_id.in_(ids)).group_by(CrmContact.customer_id).all()


@router.get("/customers/{customer_id}/oversikt")
def oversikt(customer_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    c = _kund_or_404(db, user, customer_id)
    deals = _visible_deals(db, user).filter(CrmDeal.customer_id == c.id).order_by(CrmDeal.updated_at.desc()).all()
    vunna = [d for d in deals if d.stage in ("Vunnen", "Delvis vunnen")]
    forl = [d for d in deals if d.stage == "Förlorad"]
    orsaker: dict[str, int] = {}
    for d in forl:
        k = (d.lost_reason or "okänd").strip().lower()
        orsaker[k] = orsaker.get(k, 0) + 1
    # förlorade positioner i vunna och öppna affärer räknas också: de säger vad kunden köpte någon annanstans
    if deals:
        vids = [v.id for v in db.query(CrmOfferVersion).filter(CrmOfferVersion.deal_id.in_([d.id for d in deals]))]
        if vids:
            for r in db.query(CrmOfferLine).filter(CrmOfferLine.version_id.in_(vids), CrmOfferLine.status == "forlorad"):
                k = (getattr(r, "forlust_orsak", "") or "okänd").strip().lower()
                orsaker[k] = orsaker.get(k, 0) + 1
    akt = (db.query(CrmActivity).filter(CrmActivity.customer_id == c.id).order_by(CrmActivity.at.desc()).limit(50).all())
    kontakter = db.query(CrmContact).filter(CrmContact.customer_id == c.id).order_by(CrmContact.name).all()
    kn = {k.id: k.name for k in kontakter}
    uppg = []
    if deals:
        for t in (db.query(CrmTask).filter(CrmTask.deal_id.in_([d.id for d in deals]), CrmTask.done.is_(False))
                  .order_by(CrmTask.due_at)):
            uppg.append({"id": t.id, "title": t.title, "due_at": t.due_at.isoformat() if t.due_at else None,
                         "affar": next((d.title for d in deals if d.id == t.deal_id), "")})
    sk = _senaste_kontakt(db, [c.id]).get(c.id)
    return {
        "kund": {"id": c.id, "name": c.name, "org_no": c.org_no, "motor_customer_id": c.motor_customer_id,
                 "segment": c.segment, "ort": c.ort, "ansvarig_id": c.ansvarig_id, "ansvarig": _namn(db, c.ansvarig_id),
                 "anteckning": c.anteckning, "distrikt": c.distrikt, "exempel": bool(c.exempel),
                 "created_at": c.created_at.isoformat() if c.created_at else None},
        "nyckeltal": {"oppen_pipeline_sek": sum(d.value_sek for d in deals if d.stage not in AVSLUTADE),
                      "viktad_pipeline_sek": sum(round(d.value_sek * d.probability / 100) for d in deals if d.stage not in AVSLUTADE),
                      "vunnet_sek": sum(d.value_sek for d in vunna), "forlorat_sek": sum(d.value_sek for d in forl),
                      "affarer": len(deals), "vunna": len(vunna), "forlorade": len(forl),
                      "hitrate_procent": round(100 * len(vunna) / (len(vunna) + len(forl))) if (vunna or forl) else None,
                      "senast_kontakt": sk.isoformat() if sk else None,
                      "dagar_sedan_kontakt": (_now() - sk).days if sk else None},
        "kontakter": [{"id": k.id, "name": k.name, "email": k.email, "phone": k.phone, "role": k.role} for k in kontakter],
        "affarer": [{"id": d.id, "title": d.title, "stage": d.stage, "value_sek": d.value_sek, "heat": d.heat,
                     "probability": d.probability, "lost_reason": d.lost_reason, "scope": d.scope,
                     "created_at": d.created_at.isoformat() if d.created_at else None,
                     "decided_at": d.decided_at.isoformat() if d.decided_at else None,
                     "close_date": d.close_date.isoformat() if d.close_date else None,
                     "updated_at": d.updated_at.isoformat() if d.updated_at else None} for d in deals],
        "aktiviteter": [_akt_dict(db, a, kn) for a in akt],
        "uppgifter": uppg,
        "forlustorsaker": sorted(({"orsak": k, "antal": n} for k, n in orsaker.items()), key=lambda x: -x["antal"]),
        "segment": list(SEGMENT),
    }


@router.put("/customers/{customer_id}/kort")
def spara_kort(customer_id: str, body: KortIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    c = _kund_or_404(db, user, customer_id)
    for k, v in body.model_dump(exclude_none=True).items():
        if k == "ansvarig_id" and v and db.get(User, v) is None:
            raise HTTPException(status_code=404, detail="Användaren finns inte")
        setattr(c, k, v.strip() if isinstance(v, str) else v)
    db.commit()
    return {"ok": True}


@router.get("/saljare")
def saljare(db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Vem som kan vara kundansvarig: plattformens användare (inte kundernas konton)."""
    ut = []
    for u in db.query(User).order_by(User.name, User.email).all():
        if (getattr(u, "role", "") or "") in ("kund", "customer"):
            continue
        ut.append({"id": u.id, "name": u.name or u.email})
    return ut


# ---------------------------------------------------------------- aktiviteter
class AktivitetIn(BaseModel):
    customer_id: str
    typ: str = "samtal"
    text: str = Field(default="", max_length=4000)
    utfall: str = Field(default="", max_length=255)
    deal_id: str | None = None
    contact_id: str | None = None
    at: dt.datetime | None = None
    uppfoljning_dagar: int | None = Field(default=None, ge=0, le=365)


def _akt_dict(db: Session, a: CrmActivity, kn: dict | None = None) -> dict:
    kontakt = ""
    if a.contact_id:
        kontakt = (kn or {}).get(a.contact_id) or (db.get(CrmContact, a.contact_id).name if db.get(CrmContact, a.contact_id) else "")
    return {"id": a.id, "typ": a.typ, "typ_namn": TYPER.get(a.typ, a.typ), "text": a.text, "utfall": a.utfall,
            "deal_id": a.deal_id, "contact_id": a.contact_id, "kontakt": kontakt, "av": _namn(db, a.owner_id),
            "at": _aware(a.at).isoformat() if a.at else None}


@router.post("/activities", status_code=201)
def logga(body: AktivitetIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    if body.typ not in TYPER:
        raise HTTPException(status_code=422, detail="Typen ska vara en av: " + ", ".join(TYPER))
    if not body.text.strip() and not body.utfall.strip():
        raise HTTPException(status_code=422, detail="Skriv vad som sades eller hände")
    c = _kund_or_404(db, user, body.customer_id)
    deal = None
    if body.deal_id:
        deal = _visible_deals(db, user).filter(CrmDeal.id == body.deal_id).one_or_none()
        if deal is None or deal.customer_id != c.id:
            raise HTTPException(status_code=404, detail="Affären finns inte hos kunden")
    kontakt = None
    if body.contact_id:
        kontakt = db.get(CrmContact, body.contact_id)
        if kontakt is None or kontakt.customer_id != c.id:
            raise HTTPException(status_code=404, detail="Kontakten finns inte hos kunden")
    a = CrmActivity(customer_id=c.id, deal_id=deal.id if deal else None, contact_id=kontakt.id if kontakt else None,
                    typ=body.typ, text=body.text.strip(), utfall=body.utfall.strip(), owner_id=user.id,
                    at=body.at or _now())
    db.add(a)
    if deal is not None:
        svc.log_event(db, deal, "event", f"{TYPER[body.typ]}" + (f" med {kontakt.name}" if kontakt else "")
                      + f": {(body.text or body.utfall).strip()[:300]}", actor=_owner_user(db, user))
        deal.updated_at = _now()
    uppf = None
    if body.uppfoljning_dagar:
        due = _now() + dt.timedelta(days=body.uppfoljning_dagar)
        uppf = CrmTask(deal_id=deal.id if deal else None, owner_id=user.id, due_at=due,
                       title=f"Följ upp {c.name}" + (f" ({kontakt.name})" if kontakt else "") + f": {(body.text or body.utfall).strip()[:80]}")
        db.add(uppf)
    db.commit()
    return {**_akt_dict(db, a), "uppfoljning": uppf.due_at.isoformat() if uppf else None}


@router.get("/activities")
def aktiviteter(customer_id: str = "", deal_id: str = "", limit: int = 50, db: Session = Depends(get_db),
                user: User = Depends(current_user)):
    q = db.query(CrmActivity)
    if customer_id:
        _kund_or_404(db, user, customer_id)
        q = q.filter(CrmActivity.customer_id == customer_id)
    elif deal_id:
        if _visible_deals(db, user).filter(CrmDeal.id == deal_id).one_or_none() is None:
            raise HTTPException(status_code=404, detail="Affären finns inte")
        q = q.filter(CrmActivity.deal_id == deal_id)
    else:
        q = q.filter(CrmActivity.owner_id == user.id)
    return [_akt_dict(db, a) for a in q.order_by(CrmActivity.at.desc()).limit(max(1, min(limit, 200)))]


@router.delete("/activities/{activity_id}")
def radera_aktivitet(activity_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    a = db.get(CrmActivity, activity_id)
    if a is None:
        raise HTTPException(status_code=404, detail="Aktiviteten finns inte")
    if a.owner_id != user.id and role_of(user) not in CHEF:
        raise HTTPException(status_code=403, detail="Bara den som loggade aktiviteten, säljchef eller admin tar bort den")
    db.delete(a)
    db.commit()
    return {"ok": True}


# ---------------------------------------------------------------- kundvård
@router.get("/kundvard")
def kundvard(dagar: int = 60, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Vem man borde höra av sig till: kunder utan kontakt på länge, och kunder som köpt men saknar öppen affär.

    Bara kunder man har ett ansvar för räknas: säljaren sina egna (kundansvar eller affär), chefen alla.
    Störst först, så att de viktigaste kunderna inte glöms.
    """
    lista = kundlista(db, user)["kunder"]
    if role_of(user) not in SEES_ALL:
        egna = {d.customer_id for d in _visible_deals(db, user).all()}
        lista = [k for k in lista if k["id"] in egna or k["ansvarig_id"] == user.id]
    tyst = [k for k in lista if (k["dagar_sedan_kontakt"] is None or k["dagar_sedan_kontakt"] >= dagar) and k["affarer"]]
    tyst.sort(key=lambda k: (-(k["oppen_pipeline_sek"] + k["vunnet_sek"]), -(k["dagar_sedan_kontakt"] or 9999)))
    vilande = [k for k in lista if k["vunnet_sek"] and not k["oppen_pipeline_sek"]]
    vilande.sort(key=lambda k: -k["vunnet_sek"])
    return {"dagar": dagar, "utan_kontakt": tyst[:25], "vilande": vilande[:25]}


# ---------------------------------------------------------------- sökning
@router.get("/sok")
def sok(q: str = "", db: Session = Depends(get_db), user: User = Depends(current_user)):
    q = q.strip()
    if len(q) < 2:
        return {"q": q, "kunder": [], "kontakter": [], "affarer": [], "forfragningar": []}
    like = f"%{q.lower()}%"
    from sqlalchemy import func, or_
    synliga = {c.id: c for c in _synliga_kunder(db, user)}
    kunder = [c for c in synliga.values()
              if q.lower() in (c.name or "").lower() or q.lower() in (c.org_no or "").lower()
              or q.lower() in (c.motor_customer_id or "").lower() or q.lower() in (c.ort or "").lower()][:8]
    kontakter = (db.query(CrmContact)
                 .filter(or_(func.lower(CrmContact.name).like(like), func.lower(CrmContact.email).like(like),
                             CrmContact.phone.like(f"%{q}%")))
                 .limit(40).all())
    kontakter = [k for k in kontakter if k.customer_id in synliga][:8]
    affarer = _visible_deals(db, user).filter(func.lower(CrmDeal.title).like(like)).limit(8).all()
    ff = []
    for f in (db.query(CrmInquiry).filter(or_(func.lower(CrmInquiry.namn).like(like), func.lower(CrmInquiry.foretag).like(like),
                                              func.lower(CrmInquiry.projekt).like(like))).limit(8)):
        if role_of(user) in SEES_ALL or f.tilldelad_id in ("", user.id):
            ff.append({"id": f.id, "namn": f.namn, "foretag": f.foretag, "projekt": f.projekt, "status": f.status})
    return {"q": q,
            "kunder": [{"id": c.id, "name": c.name, "ort": c.ort, "org_no": c.org_no} for c in kunder],
            "kontakter": [{"id": k.id, "name": k.name, "email": k.email, "phone": k.phone, "role": k.role,
                           "customer_id": k.customer_id, "kund": synliga[k.customer_id].name} for k in kontakter],
            "affarer": [{"id": d.id, "title": d.title, "stage": d.stage, "value_sek": d.value_sek,
                         "kund": synliga[d.customer_id].name if d.customer_id in synliga else ""} for d in affarer],
            "forfragningar": ff}


# ---------------------------------------------------------------- dubbletter
_FORM = re.compile(r"\b(ab|aktiebolag|hb|kb|handelsbolag|i sverige|sverige|sweden|publ)\b")


def namnnyckel(namn: str) -> str:
    """"Rörbolaget i Väst AB", "RÖRBOLAGET I VÄST" och "Rörbolaget i Väst Aktiebolag" är samma kund."""
    t = _FORM.sub(" ", (namn or "").lower())
    return re.sub(r"[^0-9a-zåäöéü]", "", t)


def _orgnr(s: str) -> str:
    d = re.sub(r"\D", "", s or "")
    return d[-10:] if len(d) >= 10 else ""


@router.get("/dubbletter")
def dubbletter(db: Session = Depends(get_db), user: User = Depends(current_user)):
    kunder = _synliga_kunder(db, user)
    grupper: dict[str, list[CrmCustomer]] = {}
    for c in kunder:
        keys = {k for k in (("org:" + _orgnr(c.org_no)) if _orgnr(c.org_no) else "", "namn:" + namnnyckel(c.name)) if k and k != "namn:"}
        for k in keys:
            grupper.setdefault(k, []).append(c)
    sett, ut = set(), []
    for k, cs in grupper.items():
        ids = tuple(sorted(c.id for c in cs))
        if len(ids) < 2 or ids in sett:
            continue
        sett.add(ids)
        ut.append({"grund": "samma organisationsnummer" if k.startswith("org:") else "samma namn",
                   "kunder": [{"id": c.id, "name": c.name, "org_no": c.org_no, "ort": c.ort,
                               "affarer": db.query(CrmDeal).filter(CrmDeal.customer_id == c.id).count(),
                               "kontakter": db.query(CrmContact).filter(CrmContact.customer_id == c.id).count()} for c in cs]})
    return ut


class SlaIhopIn(BaseModel):
    fran_id: str


def _fk_kolumner(tabell: str):
    """Alla kolumner i databasen som pekar på tabell.id, ur modellerna (så att ingen tabell glöms)."""
    for t in Base.metadata.sorted_tables:
        for col in t.columns:
            for fk in col.foreign_keys:
                if fk.column.table.name == tabell and fk.column.name == "id":
                    yield t, col


@router.post("/customers/{customer_id}/sla-ihop")
def sla_ihop(customer_id: str, body: SlaIhopIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Dubbletten (fran_id) slås ihop med kunden: kontakter, affärer, aktiviteter och planer flyttas, tomma fält
    fylls ur dubbletten, och dubbletten tas bort. Bara säljchef och admin."""
    forbid_read_only(user)
    if role_of(user) not in CHEF:
        raise HTTPException(status_code=403, detail="Bara säljchef eller admin slår ihop kunder")
    if body.fran_id == customer_id:
        raise HTTPException(status_code=422, detail="Välj två olika kunder")
    till, fran = db.get(CrmCustomer, customer_id), db.get(CrmCustomer, body.fran_id)
    if till is None or fran is None:
        raise HTTPException(status_code=404, detail="Kunden finns inte")
    flyttat = 0
    for t, col in _fk_kolumner("crm_customers"):
        r = db.execute(t.update().where(col == fran.id).values({col.name: till.id}))
        flyttat += r.rowcount or 0
    for f in ("org_no", "motor_customer_id", "distrikt", "segment", "ort", "ansvarig_id", "extern_id"):
        if not getattr(till, f) and getattr(fran, f):
            setattr(till, f, getattr(fran, f))
    if fran.anteckning:
        till.anteckning = (till.anteckning + "\n" if till.anteckning else "") + fran.anteckning
    namn = fran.name
    db.flush()
    db.delete(fran)
    db.commit()
    return {"ok": True, "flyttade_rader": flyttat, "borttagen": namn}


# ---------------------------------------------------------------- import från Salesforce
SF_KOLUMNER = {
    "konto": {"namn": ["account name", "name", "kontonamn", "företagsnamn", "foretagsnamn"],
              "org": ["organisationsnummer", "org number", "org.nr", "orgnr", "company registration number", "registration number"],
              "ort": ["billing city", "billingcity", "ort", "faktureringsort", "city", "stad"],
              "segment": ["industry", "bransch", "type", "typ", "kontotyp"],
              "id": ["account id", "id", "konto-id", "kontoid"]},
    "kontakt": {"fornamn": ["first name", "firstname", "förnamn", "fornamn"],
                "efternamn": ["last name", "lastname", "efternamn"],
                "namn": ["full name", "name", "namn", "kontaktnamn"],
                "epost": ["email", "e-post", "epost", "e-mail"],
                "telefon": ["phone", "mobile", "mobile phone", "telefon", "mobil", "mobiltelefon"],
                "roll": ["title", "titel", "befattning", "roll"],
                "konto": ["account name", "kontonamn", "account", "företag", "foretag"]},
    "affar": {"namn": ["opportunity name", "name", "affärsmöjlighetsnamn", "affärsmöjlighet", "namn"],
              "konto": ["account name", "kontonamn", "account", "kund"],
              "belopp": ["amount", "belopp", "värde", "varde"],
              "steg": ["stage", "stagename", "fas", "steg"],
              "datum": ["close date", "closedate", "stängningsdatum", "avslutsdatum"],
              "agare": ["opportunity owner", "owner", "ägare", "agare", "owner email"]},
}

SF_STEG = [
    (r"partial(ly)? won|delvis vunnen|delvis", "Delvis vunnen"),
    (r"closed won|stängd vunnen|vunnen|won", "Vunnen"),
    (r"closed lost|stängd förlorad|förlorad|lost", "Förlorad"),
    (r"order received|beställningsunderlag|purchase order|\bpo\b", "Beställningsunderlag inkommet"),
    (r"negotiat|förhandl|review", "Förhandling"),
    (r"proposal|price quote|offert|quote", "Offert skickad"),
    (r"value proposition|decision makers|perception|id\. decision|kalkyl|analys", "Kalkyl pågår"),
    (r"prospect|qualif|needs|förfrågan|kvalific", "Förfrågan"),
]


def _steg_ur_sf(s: str) -> str:
    t = (s or "").strip().lower()
    for pat, steg in SF_STEG:
        if re.search(pat, t):
            return steg
    return "Förfrågan"


def _belopp(s: str) -> int:
    t = re.sub(r"[^\d,.\-]", "", s or "")
    if not t:
        return 0
    if "," in t and "." in t:
        t = t.replace(",", "") if t.rfind(".") > t.rfind(",") else t.replace(".", "").replace(",", ".")
    elif "," in t:
        t = t.replace(",", ".") if len(t.split(",")[-1]) <= 2 else t.replace(",", "")
    elif t.count(".") > 1 or (t.count(".") == 1 and len(t.split(".")[-1]) == 3):
        t = t.replace(".", "")
    try:
        return max(0, int(round(float(t))))
    except ValueError:
        return 0


def _datum(s: str) -> dt.date | None:
    s = (s or "").strip()
    for f in ("%Y-%m-%d", "%Y/%m/%d", "%d/%m/%Y", "%m/%d/%Y", "%d.%m.%Y", "%Y-%m-%d %H:%M:%S"):
        try:
            return dt.datetime.strptime(s[:19], f).date()
        except ValueError:
            continue
    return None


def _las_csv(data: bytes) -> list[dict]:
    text = None
    for enc in ("utf-8-sig", "cp1252", "latin-1"):
        try:
            text = data.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        raise HTTPException(status_code=422, detail="Filen gick inte att läsa som text")
    forsta = text.splitlines()[0] if text else ""
    delim = ";" if forsta.count(";") > forsta.count(",") else ("\t" if forsta.count("\t") > forsta.count(",") else ",")
    return [{(k or "").strip().lower(): (v or "").strip() for k, v in r.items()} for r in csv.DictReader(io.StringIO(text), delimiter=delim)]


def _falt(rad: dict, namn: list[str]) -> str:
    for n in namn:
        if rad.get(n):
            return rad[n]
    return ""


def _hitta_kund(db: Session, namn: str, org: str, index: dict) -> CrmCustomer | None:
    o = _orgnr(org)
    if o and ("org:" + o) in index:
        return index["org:" + o]
    return index.get("namn:" + namnnyckel(namn))


@router.post("/import/salesforce")
async def importera(typ: str = Form(...), dry_run: bool = Form(default=True), fil: UploadFile = File(...),
                    db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Konton, kontakter eller affärsmöjligheter ur Salesforce (Rapporter → Exportera → CSV).

    Kolumnerna känns igen på sina namn på engelska och svenska. Kunder som redan finns (samma organisationsnummer
    eller samma namn) används i stället för att läggas upp igen, och en kontakt med samma e-post hos kunden
    läggs inte upp två gånger. Provkörningen (dry_run) visar vad som skulle hända utan att spara något.
    """
    forbid_read_only(user)
    if role_of(user) not in CHEF:
        raise HTTPException(status_code=403, detail="Bara säljchef eller admin importerar")
    if typ not in SF_KOLUMNER:
        raise HTTPException(status_code=422, detail="Typen ska vara konto, kontakt eller affar")
    data = await fil.read()
    if len(data) > 20 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Filen är större än 20 MB")
    rader = _las_csv(data)
    K = SF_KOLUMNER[typ]
    index: dict[str, CrmCustomer] = {}
    for c in db.query(CrmCustomer).all():
        if _orgnr(c.org_no):
            index["org:" + _orgnr(c.org_no)] = c
        index.setdefault("namn:" + namnnyckel(c.name), c)
    skapade = matchade = 0
    hoppade: list[dict] = []
    exempel: list[str] = []
    anvandare = {(u.email or "").lower(): u for u in db.query(User).all()}
    anvandare.update({(u.name or "").lower(): u for u in db.query(User).all() if u.name})
    for i, r in enumerate(rader, start=2):
        if typ == "konto":
            namn = _falt(r, K["namn"])
            if not namn:
                hoppade.append({"rad": i, "orsak": "saknar kontonamn"}); continue
            c = _hitta_kund(db, namn, _falt(r, K["org"]), index)
            if c is not None:
                matchade += 1
                if not dry_run:
                    c.ort = c.ort or _falt(r, K["ort"]); c.segment = c.segment or _falt(r, K["segment"])[:64]
                    c.org_no = c.org_no or _falt(r, K["org"]); c.extern_id = c.extern_id or _falt(r, K["id"])[:64]
                continue
            skapade += 1
            if len(exempel) < 5:
                exempel.append(namn)
            if not dry_run:
                c = CrmCustomer(name=namn[:255], org_no=_falt(r, K["org"])[:32], ort=_falt(r, K["ort"])[:120],
                                segment=_falt(r, K["segment"])[:64], extern_id=_falt(r, K["id"])[:64])
                db.add(c); db.flush()
            else:
                c = CrmCustomer(name=namn)
            if _orgnr(c.org_no):
                index["org:" + _orgnr(c.org_no)] = c
            index["namn:" + namnnyckel(namn)] = c
        elif typ == "kontakt":
            namn = _falt(r, K["namn"]) or " ".join(x for x in (_falt(r, K["fornamn"]), _falt(r, K["efternamn"])) if x)
            konto = _falt(r, K["konto"])
            if not namn:
                hoppade.append({"rad": i, "orsak": "saknar namn"}); continue
            c = _hitta_kund(db, konto, "", index) if konto else None
            if c is None:
                hoppade.append({"rad": i, "orsak": f"kunden {konto or '(tom)'} finns inte – importera kontona först"}); continue
            epost = _falt(r, K["epost"]).lower()
            if epost and c.id and db.query(CrmContact).filter(CrmContact.customer_id == c.id, CrmContact.email == epost).first():
                matchade += 1; continue
            skapade += 1
            if len(exempel) < 5:
                exempel.append(f"{namn} ({c.name})")
            if not dry_run:
                db.add(CrmContact(customer_id=c.id, name=namn[:255], email=epost[:255], phone=_falt(r, K["telefon"])[:64],
                                  role=_falt(r, K["roll"])[:128]))
                db.flush()
        else:
            namn = _falt(r, K["namn"])
            konto = _falt(r, K["konto"])
            if not namn:
                hoppade.append({"rad": i, "orsak": "saknar namn"}); continue
            c = _hitta_kund(db, konto, "", index) if konto else None
            if konto and c is None:
                hoppade.append({"rad": i, "orsak": f"kunden {konto} finns inte – importera kontona först"}); continue
            if c is not None and c.id and db.query(CrmDeal).filter(CrmDeal.customer_id == c.id, CrmDeal.title == namn).first():
                matchade += 1; continue
            steg = _steg_ur_sf(_falt(r, K["steg"]))
            agare = anvandare.get(_falt(r, K["agare"]).lower()) or user
            skapade += 1
            if len(exempel) < 5:
                exempel.append(f"{namn} · {steg}")
            if not dry_run:
                datum = _datum(_falt(r, K["datum"]))
                d = CrmDeal(owner_id=agare.id, customer_id=c.id if c else None, title=namn[:255], value_sek=_belopp(_falt(r, K["belopp"])),
                            stage=steg, probability=svc.stage_prob(db, steg), close_date=datum,
                            lost_reason="Importerad från Salesforce" if steg == "Förlorad" else "")
                if steg in AVSLUTADE and datum:
                    d.decided_at = dt.datetime.combine(datum, dt.time(12), tzinfo=dt.timezone.utc)
                db.add(d); db.flush()
                svc.log_event(db, d, "event", f"Importerad från Salesforce ({_falt(r, K['steg']) or 'utan steg'})",
                              actor=_owner_user(db, user))
    if dry_run:
        db.rollback()
    else:
        db.commit()
    return {"typ": typ, "dry_run": dry_run, "rader": len(rader), "skapade": skapade, "fanns_redan": matchade,
            "hoppade": hoppade[:50], "antal_hoppade": len(hoppade), "exempel": exempel}


# ---------------------------------------------------------------- exempelprojektet
EX_KUNDER = [
    {"name": "Exempel Rör & Värme AB", "segment": "Installatör", "ort": "Göteborg",
     "kontakter": [("Anna Exempelsson", "Inköpschef", "anna@example.com", "031-000 00 01"),
                   ("Johan Provsson", "Projektledare", "johan@example.com", "031-000 00 02")]},
    {"name": "Exempel Bygg Väst AB", "segment": "Byggentreprenör", "ort": "Borås",
     "kontakter": [("Maria Testberg", "Projektchef", "maria@example.com", "033-000 00 03")]},
    {"name": "Exempel Fastigheter AB", "segment": "Fastighetsägare", "ort": "Alingsås",
     "kontakter": [("Lars Demoström", "Förvaltare", "lars@example.com", "0322-000 00 04")]},
    {"name": "Exempel VVS Montage AB", "segment": "Installatör", "ort": "Kungsbacka",
     "kontakter": [("Eva Provdal", "VD", "eva@example.com", "0300-000 00 05")]},
]

_RADER_VS = [
    {"beskrivning": "Kopparrör 22 mm, värme", "antal": 340, "enhet": "m", "inkop_sek": 95, "marginal_procent": 22, "timmar": 0.25, "kalkylgrupp": "Rör", "fabrikat": ""},
    {"beskrivning": "Pressrör 15 mm, tappvatten", "antal": 520, "enhet": "m", "inkop_sek": 48, "marginal_procent": 24, "timmar": 0.2, "kalkylgrupp": "Rör", "fabrikat": ""},
    {"beskrivning": "Radiator 22-600-1200", "antal": 48, "enhet": "st", "inkop_sek": 1450, "marginal_procent": 26, "timmar": 1.2, "kalkylgrupp": "Radiatorer", "fabrikat": ""},
    {"beskrivning": "Termostatventil med givare", "antal": 48, "enhet": "st", "inkop_sek": 260, "marginal_procent": 30, "timmar": 0.3, "kalkylgrupp": "Ventiler", "fabrikat": ""},
    {"beskrivning": "Rörisolering 22/20", "antal": 340, "enhet": "m", "inkop_sek": 32, "marginal_procent": 28, "timmar": 0.08, "kalkylgrupp": "Isolering", "fabrikat": ""},
]
_RADER_BAD = [
    {"beskrivning": "WC-stol vägghängd", "antal": 24, "enhet": "st", "inkop_sek": 2100, "marginal_procent": 25, "timmar": 1.5, "kalkylgrupp": "Sanitet", "fabrikat": ""},
    {"beskrivning": "Tvättställsblandare", "antal": 24, "enhet": "st", "inkop_sek": 980, "marginal_procent": 28, "timmar": 0.6, "kalkylgrupp": "Blandare", "fabrikat": ""},
    {"beskrivning": "Duschset med termostat", "antal": 24, "enhet": "st", "inkop_sek": 1850, "marginal_procent": 27, "timmar": 1.0, "kalkylgrupp": "Blandare", "fabrikat": ""},
    {"beskrivning": "Golvbrunn med klämring", "antal": 24, "enhet": "st", "inkop_sek": 640, "marginal_procent": 25, "timmar": 0.8, "kalkylgrupp": "Avlopp", "fabrikat": ""},
]
_RADER_PREFAB = [
    {"beskrivning": "Prefabricerad avloppsgroda, typ 1", "antal": 12, "enhet": "st", "inkop_sek": 4200, "marginal_procent": 20, "timmar": 0.5, "kalkylgrupp": "Prefab", "fabrikat": ""},
    {"beskrivning": "Prefabricerad avloppsgroda, typ 3", "antal": 6, "enhet": "st", "inkop_sek": 5100, "marginal_procent": 20, "timmar": 0.6, "kalkylgrupp": "Prefab", "fabrikat": ""},
    {"beskrivning": "PP-rör 110 mm, spillvatten", "antal": 180, "enhet": "m", "inkop_sek": 120, "marginal_procent": 24, "timmar": 0.3, "kalkylgrupp": "Rör", "fabrikat": ""},
]


def _exempel_finns(db: Session) -> bool:
    return db.query(CrmCustomer).filter(CrmCustomer.exempel.is_(True)).first() is not None


@router.get("/exempel")
def exempel_status(db: Session = Depends(get_db), user: User = Depends(current_user)):
    ks = db.query(CrmCustomer).filter(CrmCustomer.exempel.is_(True)).all()
    return {"finns": bool(ks), "kunder": [k.name for k in ks],
            "affarer": db.query(CrmDeal).filter(CrmDeal.customer_id.in_([k.id for k in ks])).count() if ks else 0}


@router.post("/exempel", status_code=201)
def exempel_lagg_in(db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Påhittade kunder och affärer i alla steg, ägda av den som lägger in dem, så att man ser dem direkt."""
    forbid_read_only(user)
    if _exempel_finns(db):
        return {**exempel_status(db, user), "redan": True}
    from .crm_api import OfferIn, create_offer
    from .crm_positioner import AlternativIn, StatusIn, lagg_alternativ, satt_status
    actor = _owner_user(db, user)
    now = _now()
    idag = now.date()
    kunder: dict[str, CrmCustomer] = {}
    kontakter: dict[str, CrmContact] = {}
    for k in EX_KUNDER:
        c = CrmCustomer(name=k["name"], segment=k["segment"], ort=k["ort"], ansvarig_id=user.id, exempel=True,
                        anteckning="Exempelkund. Tas bort med Ta bort exemplet.")
        db.add(c); db.flush()
        kunder[k["name"]] = c
        for namn, roll, epost, tel in k["kontakter"]:
            kk = CrmContact(customer_id=c.id, name=namn, role=roll, email=epost, phone=tel)
            db.add(kk); db.flush()
            kontakter[namn] = kk
    db.commit()

    def affar(titel, kund, varde, heat="kall", scope="VVS", svar=None, close=None):
        d = CrmDeal(owner_id=user.id, customer_id=kunder[kund].id, title=titel, scope=scope, value_sek=varde, heat=heat,
                    stage="Förfrågan", probability=svc.PROBABILITY["Förfrågan"], svarsdatum=svar, close_date=close)
        db.add(d); db.flush()
        svc.log_event(db, d, "event", "Affär skapad (exempel)", actor=actor)
        db.commit()
        return d

    def offert(d, rader, titel):
        body = OfferIn(titel=titel, kund=kunder_namn(d), projekt=d.title,
                       giltig_till=(idag + dt.timedelta(days=30)).isoformat(), rader=rader)
        return create_offer(d.id, body, db, user)

    def kunder_namn(d):
        return next(c.name for c in kunder.values() if c.id == d.customer_id)

    def steg(d, s, orsak=""):
        svc.set_stage(db, d, s, actor=actor, reason=orsak)
        db.commit()

    R, B, F, M = (k["name"] for k in EX_KUNDER)
    d1 = affar("Kv. Eken – VS hela huset", R, 1_250_000, "ljummen", svar=idag + dt.timedelta(days=9), close=idag + dt.timedelta(days=60))
    d2 = affar("Kv. Linden – värme och tappvatten", R, 0, "het", close=idag + dt.timedelta(days=20))
    v2 = offert(d2, _RADER_VS, "Offert Kv. Linden")
    d2.value_sek = 312_000
    rad1 = [r for r in db.query(CrmOfferLine).filter(CrmOfferLine.version_id == v2["id"]).all() if not r.alternativ_till]
    if len(rad1) >= 3:
        try:
            lagg_alternativ(v2["id"], AlternativIn(alternativ_till=rad1[2].pos, beskrivning="Radiator 22-600-1200, prioriterat varumärke",
                                                   grupp="prioriterad", pris_sek=int(rad1[2].pris_sek * 0.94)), db, user)
        except HTTPException:
            pass
    steg(d2, "Offert skickad")
    d3 = affar("Kv. Björken – badrum 24 lägenheter", B, 0, "het", scope="Badrum", close=idag + dt.timedelta(days=12))
    v3 = offert(d3, _RADER_BAD, "Offert Kv. Björken")
    d3.value_sek = 186_000
    steg(d3, "Förhandling")
    d4 = affar("Kv. Granen – prefab avlopp", B, 0, "ljummen", scope="Prefab avlopp", close=idag - dt.timedelta(days=14))
    v4 = offert(d4, _RADER_PREFAB, "Offert Kv. Granen")
    d4.value_sek = 112_000
    steg(d4, "Vunnen")
    for i, r in enumerate(db.query(CrmOfferLine).filter(CrmOfferLine.version_id == v4["id"]).order_by(CrmOfferLine.pos).all()):
        if i < 2:
            satt_status(v4["id"], r.id, StatusIn(status="sald"), db, user)
        else:
            satt_status(v4["id"], r.id, StatusIn(status="forlorad", forlust_orsak="konkurrent", konkurrent="Annan grossist"), db, user)
    # två leveranser per trapphus av det sålda, så att fliken Leverans har något att visa
    try:
        from .crm_leverans import LeveransIn, RadIn, skapa as skapa_leverans
        salda = [r for r in db.query(CrmOfferLine).filter(CrmOfferLine.version_id == v4["id"]).order_by(CrmOfferLine.pos).all()
                 if r.status == "sald"]
        for r in salda:
            r.vald, r.vald_av = True, "kund"
        db.commit()
        if salda:
            for namn, dagar, andel in (("Trapphus A", 10, 0.5), ("Trapphus B", 24, 0.5)):
                skapa_leverans(v4["id"], LeveransIn(namn=namn, datum=idag + dt.timedelta(days=dagar), adress="Exempelgatan 1, Borås",
                                                    mottagare="Maria Testberg", markning="per våning", anvisning="Lossas med bakgavellyft",
                                                    rader=[RadIn(line_id=r.id, antal=round(r.antal * andel, 2)) for r in salda if r.antal]), db, user)
    except HTTPException:
        db.rollback()
    d5 = affar("Kv. Aspen – stambyte", F, 2_400_000, "kall", close=idag - dt.timedelta(days=40))
    steg(d5, "Förlorad", "pris")
    d6 = affar("Kv. Rönnen – ventilation och kyla", F, 680_000, "kall", scope="Ventilation")
    steg(d6, "Kalkyl pågår")
    # en kund som köpt förut men inte har något på gång: syns i kundvården som "nästa projekt?"
    d7 = affar("Kv. Almen – VS radhus", M, 540_000, "kall", close=idag - dt.timedelta(days=200))
    steg(d7, "Vunnen")
    d7.decided_at = now - dt.timedelta(days=200)
    db.commit()

    # datum bakåt i tiden, så att kundresan på kundkortet blir en riktig historia
    for d, skapad, beslut in ((d1, 8, None), (d2, 21, None), (d3, 34, None), (d4, 95, 14), (d5, 130, 40), (d6, 12, None), (d7, 260, 200)):
        d.created_at = now - dt.timedelta(days=skapad)
        if beslut is not None:
            d.decided_at = now - dt.timedelta(days=beslut)
    for c, dagar in zip(kunder.values(), (400, 300, 500, 700)):
        c.created_at = now - dt.timedelta(days=dagar)
    db.commit()

    def akt(kund, typ, text, dagar, kontakt=None, deal=None, utfall=""):
        db.add(CrmActivity(customer_id=kunder[kund].id, deal_id=deal.id if deal else None,
                           contact_id=kontakter[kontakt].id if kontakt else None, typ=typ, text=text, utfall=utfall,
                           owner_id=user.id, at=now - dt.timedelta(days=dagar)))
    akt(R, "samtal", "Gick igenom offerten för Kv. Linden. Vill se ett alternativ på radiatorerna.", 2, "Anna Exempelsson", d2, "Alternativ inlagt")
    akt(R, "mote", "Platsbesök Kv. Eken, ritningar och tidplan.", 6, "Johan Provsson", d1)
    akt(B, "mejl", "Skickade reviderad offert för badrummen.", 4, "Maria Testberg", d3)
    akt(B, "mote", "Startmöte Kv. Granen, genomgång av grodorna per trapphus.", 92, "Maria Testberg", d4, "Vill ha prefab")
    akt(R, "besok", "Första besöket, presenterade prefab och Smart Hangers.", 30, "Anna Exempelsson", None, "Intresserad")
    akt(B, "besok", "Leveransgenomgång prefab, pall per trapphus.", 18, "Maria Testberg", d4)
    akt(F, "samtal", "Stambytet gick till annan leverantör på pris.", 75, "Lars Demoström", d5, "Förlorad: pris")
    akt(M, "besok", "Slutbesiktning Kv. Almen, nöjda med leveranserna.", 120, "Eva Provdal", d7, "Frågar om nästa etapp i höst")
    for titel, dagar, d in (("Ring Anna om alternativet på radiatorerna", 1, d2), ("Skicka tidplan för Kv. Eken", 3, d1),
                            ("Boka uppföljning med Exempel Fastigheter", 7, d6)):
        db.add(CrmTask(deal_id=d.id, owner_id=user.id, title=titel, due_at=now + dt.timedelta(days=dagar)))
    db.add(CrmInquiry(namn="Lars Demoström", foretag=F, epost="lars@example.com", ort="Alingsås",
                      omfattning="Exempel: VS för 40 lägenheter, kv. Hasseln", projekt="Kv. Hasseln (exempel)",
                      varde_hint_sek=900_000, kalla="webb", svarsdatum=idag + dt.timedelta(days=14)))
    db.commit()
    return {**exempel_status(db, user), "redan": False}


def _radera_kaskad(db: Session, tabell, ids: list[str], djup: int = 0) -> int:
    """Raderar raderna och allt som pekar på dem, nedåt genom alla främmande nycklar."""
    if not ids or djup > 6:
        return 0
    n = 0
    for t in Base.metadata.sorted_tables:
        if t.name == "users":
            continue
        for col in t.columns:
            for fk in col.foreign_keys:
                if fk.column.table is tabell and fk.column.name == "id":
                    barn = [r[0] for r in db.execute(select(t.c.id).where(col.in_(ids)))] if "id" in t.c else []
                    n += _radera_kaskad(db, t, barn, djup + 1)
                    n += db.execute(t.delete().where(col.in_(ids))).rowcount or 0
    n += db.execute(tabell.delete().where(tabell.c.id.in_(ids))).rowcount or 0
    return n


@router.delete("/exempel")
def exempel_ta_bort(db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    ks = db.query(CrmCustomer).filter(CrmCustomer.exempel.is_(True)).all()
    namn = [k.name for k in ks]
    # uppgifter utan affär och förfrågningar har ingen nyckel till kunden: de känns igen på exemplets namn
    if namn:
        db.query(CrmInquiry).filter(CrmInquiry.foretag.in_(namn)).delete(synchronize_session=False)
    n = _radera_kaskad(db, CrmCustomer.__table__, [k.id for k in ks])
    db.commit()
    return {"ok": True, "borttagna_rader": n, "kunder": namn}
