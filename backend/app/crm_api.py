"""CRM Fas 1: HTTP-yta. `/api/crm/*` kräver inloggning; `/api/public/o/*` är kundsidan och kräver bara länken.

Routrarna gör inga affärsbeslut. De anropar crm_service, som är den enda platsen där regler gäller.
Svar på kundsidan byggs från `snapshot_json` och inget annat; `internal_json` finns inte med i någon publik väg.
"""
from __future__ import annotations

import datetime as dt
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from . import crm_service as svc
from .auth import current_admin, current_user
from .crm_models import (
    CrmComment, CrmContact, CrmCustomer, CrmDeal, CrmEvent, CrmOfferVersion, CrmOrder, CrmShareLink, CrmTask, CrmUpload,
)
from .db import User, _now, get_db

router = APIRouter(prefix="/api/crm", tags=["crm"])
public = APIRouter(prefix="/api/public/o", tags=["crm-public"])


# ---------------------------------------------------------------- scheman
class DealIn(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    customer: str = Field(default="", max_length=255)
    scope: str = Field(default="", max_length=64)
    value_sek: int = Field(default=0, ge=0)
    heat: str = "kall"
    svarsdatum: dt.date | None = None


class DealPatch(BaseModel):
    stage: str | None = None
    lost_reason: str | None = None
    heat: str | None = None
    value_sek: int | None = Field(default=None, ge=0)
    title: str | None = None
    svarsdatum: dt.date | None = None
    owner_id: str | None = None                  # 07.03: flytta affären till en annan säljare
    kundanpassad_logistik: str | None = None     # 08.09: "ja" | "nej"


class CommentIn(BaseModel):
    text: str = Field(min_length=1, max_length=4000)


class TaskIn(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    due_at: dt.datetime | None = None


class TaskPatch(BaseModel):
    done: bool | None = None
    title: str | None = None


class OfferLine(BaseModel):
    beskrivning: str = ""
    rsk: str = ""                 # Dahls artikelnummer; kundsäkert och behövs i beställningsunderlaget
    antal: float = 0
    enhet: str = "st"
    inkop_sek: float = 0          # internt
    marginal_procent: float = 0   # internt
    timmar: float = 0             # internt
    kalkylgrupp: str = ""        # varugrupp för hitrate per varugrupp (internt)
    fabrikat: str = ""           # varumärke för hitrate per varumärke


class OfferIn(BaseModel):
    titel: str = ""
    kund: str = ""
    projekt: str = ""
    giltig_till: str = ""
    villkor: str = ""
    internt: str = ""
    rader: list[OfferLine] = []
    optioner: list[dict] = []     # [{id, namn, pris_sek}] - kundsynliga, valbara på kundsidan


class UploadInit(BaseModel):
    filename: str
    size_bytes: int = Field(gt=0)
    part_size: int = Field(default=64 * 1024 ** 2, gt=0)
    deal_id: str | None = None


class Heartbeat(BaseModel):
    session_id: str | None = None
    visible_ms: int = 0
    interaction: str | None = None


DECLINE_REASONS = ("pris", "tidplan", "annan leverantör", "projektet stoppat", "annat")


class DecisionIn(BaseModel):
    snapshot_sha256: str = Field(default="", max_length=64)
    reason: str = Field(default="", max_length=500)
    note: str = Field(default="", max_length=500)


# ---------------------------------------------------------------- hjälp: synlighet och serialisering
ROLES = {"säljare", "kalkylator", "säljchef", "admin"}
SEES_ALL = {"säljchef", "admin", "kalkylator"}       # kalkylatorn läser allt men ändrar inte steg, skickar inte, godkänner inte
WRITES = {"säljare", "säljchef", "admin", "member"}  # "member" är äldre standardvärde och behandlas som säljare


def role_of(user: User) -> str:
    r = user.role or "member"
    return "säljare" if r == "member" else r


def spärr_last_mangd(deal: CrmDeal, user: User) -> None:
    """06.24: en tilldelad offert är låst för mängd och artikel tills säljaren lämnar tillbaka den."""
    if deal.last_mangd and role_of(user) == "säljare":
        raise HTTPException(status_code=409, detail="Offerten är tilldelad och låst för mängd och artikel. "
                                                    "Lämna tillbaka den till projektkontoret för att ändra.")


def forbid_read_only(user: User) -> None:
    if role_of(user) == "kalkylator":
        raise HTTPException(status_code=403, detail="Kalkylatorn kan läsa och bygga offerter, men inte ändra affärer eller skicka")


def _visible_deals(db: Session, user: User):
    q = db.query(CrmDeal)
    if role_of(user) not in SEES_ALL:
        q = q.filter(CrmDeal.owner_id == user.id)
    return q


def _deal_or_404(db: Session, user: User, deal_id: str) -> CrmDeal:
    deal = _visible_deals(db, user).filter(CrmDeal.id == deal_id).one_or_none()
    if deal is None:
        raise HTTPException(status_code=404, detail="Affären finns inte")
    return deal


def _customer_name(db: Session, deal: CrmDeal) -> str:
    cust = db.get(CrmCustomer, deal.customer_id) if deal.customer_id else None
    return cust.name if cust else ""


def _deal_dict(db: Session, deal: CrmDeal) -> dict:
    cust = db.get(CrmCustomer, deal.customer_id) if deal.customer_id else None
    return {
        "id": deal.id, "title": deal.title, "scope": deal.scope,
        "customer": cust.name if cust else "", "customer_id": deal.customer_id or "",
        "value_sek": deal.value_sek,
        "probability": deal.probability, "stage": deal.stage, "heat": deal.heat,
        "lost_reason": deal.lost_reason, "created_at": deal.created_at.isoformat(),
        "updated_at": deal.updated_at.isoformat(), "stage_changed_at": deal.stage_changed_at.isoformat(),
        "weighted_sek": round(deal.value_sek * deal.probability / 100),
        "svarsdatum": deal.svarsdatum.isoformat() if deal.svarsdatum else None,
        "owner_id": deal.owner_id, "agare": _agare_namn(db, deal.owner_id),
        "last_mangd": bool(deal.last_mangd), "tilldelad_av": deal.tilldelad_av or "",
        "kundanpassad_logistik": deal.kundanpassad_logistik or "",
    }


def _agare_namn(db: Session, uid: str) -> str:
    u = db.get(User, uid) if uid else None
    return (u.name or u.email) if u else ""


def _version_dict(v: CrmOfferVersion, *, internal: bool) -> dict:
    out = {
        "id": v.id, "number": v.number, "status": v.status, "snapshot": v.snapshot_json,
        "snapshot_sha256": v.snapshot_sha256,
        "sent_at": v.sent_at.isoformat() if v.sent_at else None,
        "decided_at": v.decided_at.isoformat() if v.decided_at else None,
    }
    if internal:
        out["internal"] = v.internal_json          # bara inloggad personal ser detta
    return out


def _owner_user(db: Session, user: User) -> str:
    return user.name or user.email


# ---------------------------------------------------------------- affärer
@router.get("/deals")
def list_deals(stage: str | None = None, db: Session = Depends(get_db), user: User = Depends(current_user)):
    q = _visible_deals(db, user)
    if stage:
        q = q.filter(CrmDeal.stage == stage)
    return [_deal_dict(db, d) for d in q.order_by(CrmDeal.updated_at.desc()).all()]


@router.post("/deals", status_code=201)
def create_deal(body: DealIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if body.heat not in svc.HEATS:
        raise HTTPException(status_code=422, detail="Ogiltig värme")
    cust = svc.ensure_customer(db, body.customer) if body.customer.strip() else None
    deal = CrmDeal(owner_id=user.id, customer_id=cust.id if cust else None, title=body.title, scope=body.scope,
                   value_sek=body.value_sek, heat=body.heat, stage="Förfrågan", probability=svc.PROBABILITY["Förfrågan"],
                   svarsdatum=body.svarsdatum)
    db.add(deal)
    db.flush()
    svc.log_event(db, deal, "event", "Affär skapad", actor=_owner_user(db, user))
    from . import salesforce
    salesforce.koa(db, deal)
    db.commit()
    return _deal_dict(db, deal)


@router.get("/deals/{deal_id}")
def get_deal(deal_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    deal = _deal_or_404(db, user, deal_id)
    events = db.query(CrmEvent).filter(CrmEvent.deal_id == deal.id).order_by(CrmEvent.created_at).all()
    tasks = db.query(CrmTask).filter(CrmTask.deal_id == deal.id).order_by(CrmTask.created_at).all()
    versions = db.query(CrmOfferVersion).filter(CrmOfferVersion.deal_id == deal.id).order_by(CrmOfferVersion.number).all()
    uploads = db.query(CrmUpload).filter(CrmUpload.deal_id == deal.id).all()
    return {
        **_deal_dict(db, deal),
        "timeline": [{"id": e.id, "kind": e.kind, "actor": e.actor, "text": e.text, "at": e.created_at.isoformat()} for e in events],
        "tasks": [{"id": t.id, "title": t.title, "done": t.done, "rule": t.rule,
                   "due_at": t.due_at.isoformat() if t.due_at else None} for t in tasks],
        "offers": [_version_dict(v, internal=True) for v in versions],
        "files": [{"id": u.id, "filename": u.filename, "size_bytes": u.size_bytes, "sha256": u.sha256} for u in uploads if u.status == "klar"],
    }


@router.patch("/deals/{deal_id}")
def patch_deal(deal_id: str, body: DealPatch, db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    deal = _deal_or_404(db, user, deal_id)
    actor = _owner_user(db, user)
    if body.stage is not None:
        svc.set_stage(db, deal, body.stage, actor=actor, reason=body.lost_reason or "")
    if body.heat is not None:
        if body.heat not in svc.HEATS:
            raise HTTPException(status_code=422, detail="Ogiltig värme")
        deal.heat = body.heat
    if body.value_sek is not None:
        deal.value_sek = body.value_sek
    if body.title is not None:
        deal.title = body.title
    if body.svarsdatum is not None:
        deal.svarsdatum = body.svarsdatum
    if body.kundanpassad_logistik is not None:
        if body.kundanpassad_logistik not in ("ja", "nej", ""):
            raise HTTPException(status_code=422, detail="Svara ja eller nej")
        deal.kundanpassad_logistik = body.kundanpassad_logistik
        svc.log_event(db, deal, "event", f"Kundanpassad logistik: {body.kundanpassad_logistik or 'obesvarad'}", actor=actor)
    if body.owner_id is not None and body.owner_id != deal.owner_id:
        # 07.03: vid frånvaro flyttas affären; historiken ligger på affären och följer med
        if role_of(user) not in ("säljchef", "admin"):
            raise HTTPException(status_code=403, detail="Bara säljchef eller administratör flyttar en affär")
        ny = db.get(User, body.owner_id)
        if ny is None:
            raise HTTPException(status_code=404, detail="Användaren finns inte")
        fore = _agare_namn(db, deal.owner_id)
        deal.owner_id = ny.id
        for t in db.query(CrmTask).filter(CrmTask.deal_id == deal.id, CrmTask.done.is_(False)).all():
            t.owner_id = ny.id
        svc.log_event(db, deal, "event", f"Affären flyttad från {fore} till {ny.name or ny.email}", actor=actor)
    deal.updated_at = _now()
    from . import salesforce
    salesforce.koa(db, deal)
    db.commit()
    return _deal_dict(db, deal)


@router.delete("/deals/{deal_id}")
def delete_deal(deal_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Ta bort en affär. Säljchef och administratör tar bort vilken som helst. Säljaren tar bort sin egen så
    länge den inte gått till kunden (Förfrågan eller Kalkyl pågår) och inte blivit order - en felregistrerad
    eller en provaffär. Det som är affärens eget tas bort med den."""
    forbid_read_only(user)
    deal = _deal_or_404(db, user, deal_id)
    if role_of(user) not in ("säljchef", "admin"):
        if deal.owner_id != user.id:
            raise HTTPException(status_code=403, detail="Bara affärens ägare, en säljchef eller en administratör tar bort den")
        if deal.stage not in svc.TIDIGA_STEG:
            raise HTTPException(status_code=409, detail=f"Affären står i {deal.stage} och har gått till kunden. "
                                                         "Sätt den som förlorad, eller be en säljchef ta bort den.")
        if db.query(CrmOrder).filter(CrmOrder.deal_id == deal.id).first():
            raise HTTPException(status_code=409, detail="Affären har en order. Be en säljchef ta bort den.")
    titel = deal.title
    n = svc.radera_affar(db, deal)
    import logging
    logging.getLogger("vvs.crm").info("affären %s (%s) togs bort av %s, %d rader", deal_id, titel, user.email, n)
    db.commit()
    return {"raderad": deal_id, "titel": titel, "rader": n}


@router.post("/deals/{deal_id}/comments", status_code=201)
def add_comment(deal_id: str, body: CommentIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    deal = _deal_or_404(db, user, deal_id)
    svc.log_event(db, deal, "comment", body.text, actor=_owner_user(db, user))
    # En kommentar från kunden eller säljaren på en öppen affär flyttar den till Förhandling, aldrig bakåt.
    svc.on_comment_or_new_version(db, deal)
    db.commit()
    return {"ok": True}


@router.post("/deals/{deal_id}/tasks", status_code=201)
def add_task(deal_id: str, body: TaskIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    deal = _deal_or_404(db, user, deal_id)
    t = CrmTask(deal_id=deal.id, owner_id=user.id, title=body.title, due_at=body.due_at)
    db.add(t)
    db.commit()
    return {"id": t.id}


@router.patch("/tasks/{task_id}")
def patch_task(task_id: str, body: TaskPatch, db: Session = Depends(get_db), user: User = Depends(current_user)):
    task = db.get(CrmTask, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="Uppgiften finns inte")
    # Hör uppgiften till en affär gäller affärens synlighet; en egen uppgift är sin ägares.
    if task.deal_id:
        _deal_or_404(db, user, task.deal_id)
    elif task.owner_id != user.id:
        raise HTTPException(status_code=404, detail="Uppgiften finns inte")
    if body.done is not None:
        task.done = body.done
    if body.title is not None:
        task.title = body.title
    db.commit()
    return {"id": task.id, "done": task.done}


@router.get("/my-day")
def my_day(db: Session = Depends(get_db), user: User = Depends(current_user)):
    deals = _visible_deals(db, user).filter(CrmDeal.stage.notin_(list(svc.TERMINAL))).all()
    now = _now()
    # Uppgifter på öppna affärer, plus säljarens egna uppgifter som inte hör till någon affär.
    tasks = (db.query(CrmTask)
             .filter(CrmTask.done.is_(False), CrmTask.deal_id.in_([d.id for d in deals])).all()) if deals else []
    tasks += (db.query(CrmTask)
              .filter(CrmTask.done.is_(False), CrmTask.deal_id.is_(None), CrmTask.owner_id == user.id).all())
    by_id = {d.id: d for d in deals}
    versions = (db.query(CrmOfferVersion).filter(CrmOfferVersion.deal_id.in_(list(by_id)))
                .all()) if by_id else []

    # Olästa kommentarer: kundens kommentarer som ingen svarat på ännu.
    olasta = []
    if versions:
        vmap = {v.id: v for v in versions}
        rows = (db.query(CrmComment)
                .filter(CrmComment.offer_version_id.in_(list(vmap)),
                        CrmComment.author_type == "customer",
                        CrmComment.resolved_at.is_(None)).all())
        for c in rows:
            d = by_id.get(vmap[c.offer_version_id].deal_id)
            if d is None:
                continue
            olasta.append({"id": c.id, "deal_id": d.id, "affar": d.title, "av": c.author_name,
                           "text": c.body[:200], "nar": c.created_at.isoformat()})
        olasta.sort(key=lambda r: r["nar"], reverse=True)

    # Offerter som går ut inom 7 dagar, och som ännu inte är avgjorda.
    gar_ut, ej_oppnade = [], []
    for v in versions:
        d = by_id.get(v.deal_id)
        if d is None or v.status not in ("skickad",):
            continue
        slut = svc._valid_until(v)
        if slut is not None and now <= slut <= now + dt.timedelta(days=7):
            gar_ut.append({"deal_id": d.id, "affar": d.title, "kund": _customer_name(db, d),
                           "version": v.number, "giltig_till": slut.date().isoformat(),
                           "dagar_kvar": (slut.date() - now.date()).days})
        # Inte öppnad av en människa tre arbetsdagar efter utskicket.
        skickad = svc._aware(v.sent_at)
        if skickad is not None and d.stage == "Offert skickad" and svc.add_workdays(skickad, 3) <= now:
            ej_oppnade.append({"deal_id": d.id, "affar": d.title, "kund": _customer_name(db, d),
                               "version": v.number, "skickad": skickad.date().isoformat()})
    gar_ut.sort(key=lambda r: r["dagar_kvar"])

    # 01.03, 07.01: kunden väntar på svar - affärer med svarsdatum inom sju dagar eller passerat
    svar = []
    for d in deals:
        if d.svarsdatum and d.stage in ("Förfrågan", "Kalkyl pågår") and (d.svarsdatum - now.date()).days <= 7:
            svar.append({"deal_id": d.id, "affar": d.title, "kund": _customer_name(db, d),
                         "svarsdatum": d.svarsdatum.isoformat(), "dagar_kvar": (d.svarsdatum - now.date()).days})
    svar.sort(key=lambda r: r["dagar_kvar"])

    return {
        "svar_inom_7_dagar": svar,
        "oppna_affarer": len(deals),
        "viktad_pipeline_sek": sum(round(d.value_sek * d.probability / 100) for d in deals),
        "heta": [_deal_dict(db, d) for d in deals if d.heat == "het"],
        "uppgifter": [{"id": t.id, "title": t.title, "deal_id": t.deal_id, "rule": t.rule} for t in tasks],
        "olasta_kommentarer": olasta,
        "gar_ut_inom_7_dagar": gar_ut,
        "ej_oppnade_efter_3_arbetsdagar": ej_oppnade,
        "genererad": now.isoformat(),
    }


@router.get("/pipeline")
def pipeline(db: Session = Depends(get_db), user: User = Depends(current_user)):
    deals = _visible_deals(db, user).all()
    cols = []
    for name, _std in svc.STAGES:
        prob = svc.stage_prob(db, name)
        items = [d for d in deals if d.stage == name]
        cols.append({"stage": name, "probability": prob, "count": len(items),
                     "value_sek": sum(d.value_sek for d in items),
                     "deals": [_deal_dict(db, d) for d in items]})
    return {"columns": cols}


@router.get("/reports")
def reports(db: Session = Depends(get_db), user: User = Depends(current_user)):
    deals = _visible_deals(db, user).all()
    won = [d for d in deals if d.stage in ("Vunnen", "Delvis vunnen")]
    lost = [d for d in deals if d.stage == "Förlorad"]
    decided = won + lost
    reasons: dict[str, int] = {}
    for d in lost:
        reasons[d.lost_reason or "Ej angiven"] = reasons.get(d.lost_reason or "Ej angiven", 0) + 1
    day_to_decision = [((_aware(d.decided_at) - _aware(d.created_at)).days) for d in decided if d.decided_at]
    return {
        "vinstandel_antal_pct": round(100 * len(won) / len(decided), 1) if decided else None,
        "vinstandel_varde_pct": round(100 * sum(d.value_sek for d in won) / max(1, sum(d.value_sek for d in decided)), 1) if decided else None,
        "dagar_till_beslut_snitt": round(sum(day_to_decision) / len(day_to_decision), 1) if day_to_decision else None,
        "forlustorsaker": reasons,
        "pipeline_per_steg": [{"stage": n, "value_sek": sum(d.value_sek for d in deals if d.stage == n)} for n, _ in svc.STAGES],
    }


def _aware(d: dt.datetime) -> dt.datetime:
    return d if d.tzinfo else d.replace(tzinfo=dt.timezone.utc)


@router.get("/customers")
def customers(db: Session = Depends(get_db), user: User = Depends(current_user)):
    out = []
    ser_alla = role_of(user) in SEES_ALL
    for c in db.query(CrmCustomer).order_by(CrmCustomer.name).all():
        deals = _visible_deals(db, user).filter(CrmDeal.customer_id == c.id).all()
        # 01.23: säljaren ser kunder i sina egna affärer, och nya kunder som ännu inte har någon affär
        if not ser_alla and not deals and db.query(CrmDeal).filter(CrmDeal.customer_id == c.id).first():
            continue
        contacts = db.query(CrmContact).filter(CrmContact.customer_id == c.id).all()
        offererat = sum(d.value_sek for d in deals if d.stage not in ("Förfrågan", "Kalkyl pågår"))
        vunnet = sum(d.value_sek for d in deals if d.stage in ("Vunnen", "Delvis vunnen"))
        out.append({"id": c.id, "name": c.name, "org_no": c.org_no, "motor_customer_id": c.motor_customer_id,
                    "contacts": [{"id": k.id, "name": k.name, "email": k.email, "role": k.role} for k in contacts],
                    "affarer": len(deals), "offererat_sek": offererat, "vunnet_sek": vunnet})
    return out


# ---------------------------------------------------------------- offerter
@router.post("/deals/{deal_id}/offers", status_code=201)
def create_offer(deal_id: str, body: OfferIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    deal = _deal_or_404(db, user, deal_id)
    spärr_last_mangd(deal, user)
    payload = body.model_dump()
    snapshot, internal = svc.build_snapshot_and_internal(payload)
    try:
        svc.assert_snapshot_clean(snapshot)
    except ValueError as exc:
        raise HTTPException(status_code=500, detail=f"Vitlistekontrollen stoppade sparandet: {exc}")
    number = svc.next_version_number(db, deal.id)
    v = CrmOfferVersion(deal_id=deal.id, number=number, status="utkast", snapshot_json=snapshot,
                        internal_json=internal, snapshot_sha256=svc.sha256_of(snapshot),
                        handlaggare=user.email or "")
    db.add(v)
    db.flush()
    # Positionerna speglas till egna poster: snapshotet är fruset, men vad som händer med
    # varje position - kryssas, säljs, förloras - lever vidare bredvid det.
    from . import crm_positioner
    crm_positioner.skapa_rader(db, v)
    if number > 1:
        svc.on_comment_or_new_version(db, deal)        # ny version på en pågående affär = Förhandling
    svc.log_event(db, deal, "event", f"Offertversion {number} skapad", actor=_owner_user(db, user))
    db.commit()
    return _version_dict(v, internal=True)


class SendIn(BaseModel):
    kontakt_ids: list[str] | None = None
    amne: str = Field(default="", max_length=255)
    text: str = Field(default="", max_length=4000)
    giltig_till: str = Field(default="", max_length=32)
    bifoga_pdf: bool = True


@router.post("/offers/{version_id}/send")
def send_offer(version_id: str, body: SendIn | None = None, db: Session = Depends(get_db), user: User = Depends(current_user)):
    forbid_read_only(user)
    from .crm_fas1_api import send_to_contacts
    v = db.get(CrmOfferVersion, version_id)
    if v is None:
        raise HTTPException(status_code=404, detail="Offerten finns inte")
    deal = _deal_or_404(db, user, v.deal_id)
    # 07.10: en offert vars prisanpassning väntar på godkännande går inte att skicka
    from .crm_models import CrmPriceAdjustment
    if db.query(CrmPriceAdjustment).filter(CrmPriceAdjustment.deal_id == deal.id,
                                           CrmPriceAdjustment.status == "vantar").first():
        raise HTTPException(status_code=409, detail="En prisanpassning väntar på godkännande. Offerten kan skickas när den är avgjord.")
    # 07.14, 01.08: det som skickas är låst. Giltighetsdatumet får sättas så länge versionen är ett utkast,
    # och hashen räknas om så att den alltid gäller exakt det kunden får; en skickad version ändras aldrig.
    if body and body.giltig_till.strip() and body.giltig_till.strip() != (v.snapshot_json or {}).get("giltig_till", ""):
        if v.status != "utkast":
            raise HTTPException(status_code=409, detail="Versionen är redan skickad och låst. Skapa en ny version för att ändra giltighetstiden.")
        snap = dict(v.snapshot_json or {})
        snap["giltig_till"] = body.giltig_till.strip()
        v.snapshot_json = snap
        v.snapshot_sha256 = svc.sha256_of(snap)
    v.status = "skickad"
    v.sent_at = _now()
    db.flush()
    svc.on_offer_sent(db, deal)
    recipients = send_to_contacts(db, v, deal, (body.kontakt_ids if body else None),
                                  amne=(body.amne if body else ""), text=(body.text if body else ""),
                                  bifoga_pdf=(body.bifoga_pdf if body else True))
    svc.log_event(db, deal, "event", f"Offertversion {v.number} skickad till {len(recipients)} mottagare", actor=_owner_user(db, user))
    db.commit()
    # Klartexten visas bara här, en gång. Servern sparar enbart hashen.
    first = recipients[0]["url_path"] if recipients else None
    return {"url_path": first, "mottagare": recipients, "version": _version_dict(v, internal=True)}


@router.get("/offers/{version_id}/views")
def offer_views(version_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    v = db.get(CrmOfferVersion, version_id)
    if v is None:
        raise HTTPException(status_code=404, detail="Offerten finns inte")
    _deal_or_404(db, user, v.deal_id)
    links = db.query(CrmShareLink).filter(CrmShareLink.offer_version_id == v.id).all()
    totals = {"sessioner": 0, "mänskliga": 0, "robotar": 0}
    for link in links:
        c = svc.count_views(db, link)
        for k in totals:
            totals[k] += c[k]
    return totals


# ---------------------------------------------------------------- uppladdning i delar (stora filer)
@router.post("/uploads", status_code=201)
def init_upload(body: UploadInit, db: Session = Depends(get_db), user: User = Depends(current_user)):
    deal = _deal_or_404(db, user, body.deal_id) if body.deal_id else None
    up = svc.init_upload(db, user.id, body.filename, body.size_bytes, body.part_size, deal.id if deal else None)
    db.commit()
    return {"id": up.id, "total_parts": up.total_parts, "part_size": up.part_size, "size_bytes": up.size_bytes}


@router.put("/uploads/{upload_id}/parts/{n}")
async def put_part(upload_id: str, n: int, request: Request, db: Session = Depends(get_db), user: User = Depends(current_user)):
    up = db.get(CrmUpload, upload_id)
    if up is None or up.owner_id != user.id:
        raise HTTPException(status_code=404, detail="Uppladdningen finns inte")
    # En del är högst part_size byte, så den får läsas i minnet; hela filen gör det aldrig. Innehållslängden
    # kontrolleras först, så att en felaktig klient inte kan skicka en oändlig kropp.
    limit = svc.expected_part_len(up, n) if 0 <= n < up.total_parts else 0
    declared = request.headers.get("content-length")
    if declared is not None and declared.isdigit() and int(declared) != limit:
        raise HTTPException(status_code=422, detail="Delen har fel storlek")
    body = await request.body()
    svc.store_part(db, up, n, [body] if body else [])
    db.commit()
    return {"parts_received": up.parts_received, "total_parts": up.total_parts}


@router.post("/uploads/{upload_id}/complete")
def complete_upload(upload_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    up = db.get(CrmUpload, upload_id)
    if up is None or up.owner_id != user.id:
        raise HTTPException(status_code=404, detail="Uppladdningen finns inte")
    deal = _deal_or_404(db, user, up.deal_id) if up.deal_id else None
    svc.complete_upload(db, up, deal)
    db.commit()
    return {"id": up.id, "status": up.status, "sha256": up.sha256, "size_bytes": up.size_bytes}


@router.get("/uploads/{upload_id}")
def upload_status(upload_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    up = db.get(CrmUpload, upload_id)
    if up is None or up.owner_id != user.id:
        raise HTTPException(status_code=404, detail="Uppladdningen finns inte")
    return {"id": up.id, "status": up.status, "parts_received": up.parts_received, "total_parts": up.total_parts}


# ---------------------------------------------------------------- regeljobb (admin)
@router.post("/rules/run")
def run_rules(db: Session = Depends(get_db), _: User = Depends(current_admin)):
    return svc.run_fixed_rules(db)


# ---------------------------------------------------------------- publik kundsida
def _public_view(version: CrmOfferVersion) -> dict[str, Any]:
    """Det enda som kunden ser. Internt fält finns inte med, även om någon skulle lägga dem i snapshot."""
    return {"id": version.id, "number": version.number, "status": version.status, "snapshot": version.snapshot_json,
            "snapshot_sha256": version.snapshot_sha256}


@public.get("/{token}")
def public_offer(token: str, db: Session = Depends(get_db)):
    link = svc.resolve_link(db, token)
    v = db.get(CrmOfferVersion, link.offer_version_id)
    newest = db.query(CrmOfferVersion.number).filter(CrmOfferVersion.deal_id == v.deal_id).order_by(CrmOfferVersion.number.desc()).first()
    ny = newest[0] if newest and newest[0] > v.number else None
    return {**_public_view(v), "expires_at": link.expires_at.isoformat(), "ny_version_nummer": ny,
            "mottagare": link.recipient_name or None}


@public.post("/{token}/heartbeat")
def public_heartbeat(token: str, body: Heartbeat, request: Request, db: Session = Depends(get_db)):
    link = svc.resolve_link(db, token)
    ua = request.headers.get("user-agent", "")
    sess, became_human = svc.record_heartbeat(db, link, body.session_id, body.visible_ms, body.interaction, ua)
    db.commit()
    return {"session_id": sess.id, "human": sess.human, "became_human": became_human}


@public.post("/{token}/approve")
def public_approve(token: str, body: DecisionIn, db: Session = Depends(get_db)):
    link = svc.resolve_link(db, token)
    v = db.get(CrmOfferVersion, link.offer_version_id)
    if v.status == "godkand":
        return {"status": "godkand"}
    if v.status != "skickad":
        raise HTTPException(status_code=409, detail="Offerten kan inte godkännas i sitt nuvarande läge")
    # Godkännandet binds till exakt det kunden såg: fel hash betyder att underlaget ändrats sedan dess.
    if body.snapshot_sha256 != v.snapshot_sha256:
        raise HTTPException(status_code=409, detail="Offerten har ändrats sedan du öppnade den, ladda om sidan")
    v.status = "godkand"
    v.decided_at = _now()
    v.decided_by = "kund (via länk)"
    deal = db.get(CrmDeal, v.deal_id)
    svc.on_approved(db, deal)
    svc.log_event(db, deal, "event", f"Offertversion {v.number} godkänd av kunden", actor="kund")
    db.commit()
    return {"status": "godkand", "snapshot_sha256": v.snapshot_sha256}


@public.post("/{token}/decline")
def public_decline(token: str, body: DecisionIn, db: Session = Depends(get_db)):
    if body.reason not in DECLINE_REASONS:
        raise HTTPException(status_code=422, detail="Välj en orsak i listan")
    link = svc.resolve_link(db, token)
    v = db.get(CrmOfferVersion, link.offer_version_id)
    if v.status != "skickad":
        raise HTTPException(status_code=409, detail="Offerten kan inte besvaras i sitt nuvarande läge")
    v.status = "nekad"
    v.decided_at = _now()
    v.decided_by = "kund (via länk)"
    deal = db.get(CrmDeal, v.deal_id)
    reason_text = body.reason + (f" – {body.note.strip()}" if body.note.strip() else "")
    svc.on_declined(db, deal, reason_text)
    svc.log_event(db, deal, "event", f"Offertversion {v.number} tackades nej: {reason_text}", actor="kund")
    db.commit()
    return {"status": "nekad"}


class RoleIn(BaseModel):
    role: str


@router.put("/users/{user_id}/role")
def set_role(user_id: str, body: RoleIn, db: Session = Depends(get_db), admin: User = Depends(current_admin)):
    if body.role not in ROLES:
        raise HTTPException(status_code=422, detail="Okänd roll")
    target = db.get(User, user_id)
    if target is None:
        raise HTTPException(status_code=404, detail="Användaren finns inte")
    target.role = body.role
    db.commit()
    return {"id": target.id, "role": target.role}
