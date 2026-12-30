"""CRM Fas 2 (det som går utan externa konton): redigerbara regler, påminnelse till kund, månadsprognos,
egna rapporter med Excel-export och Teams-notiser via webhook. Microsoft Graph, BankID och Salesforce-synk
kräver konton som saknas och byggs inte här."""
from __future__ import annotations

import datetime as dt
import io
import os

import httpx
from fastapi import APIRouter, Depends, HTTPException, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from . import crm_service as svc
from .auth import current_admin, current_user
from .crm_models import CrmContact, CrmCustomer, CrmDeal, CrmOfferVersion, CrmRuleSetting, CrmShareLink, CrmViewSession, CrmOutbox
from .db import User, _now, get_db

router = APIRouter(prefix="/api/crm", tags=["crm-fas2"])

DEFAULT_RULES = {
    "ej_oppnad": {"dagar": 3, "titel": "Ring och kontrollera att offerten kommit fram", "aktiv": True},
    "het_utan_beslut": {"dagar": 0, "titel": "Ring, kunden läser offerten nu", "aktiv": True},
    "kommentar": {"dagar": 1, "titel": "Svara kunden", "aktiv": True},
    "gar_ut_snart": {"dagar": 5, "titel": "Följ upp innan offerten går ut", "aktiv": True},
    "paminnelse_kund": {"dagar": 7, "titel": "Automatisk påminnelse till kund (mejl)", "aktiv": False},
}


def load_rules(db: Session) -> dict:
    """Returnerar aktiva inställningar. Saknas en rad i databasen används standardvärdet."""
    out = {k: dict(v) for k, v in DEFAULT_RULES.items()}
    for row in db.query(CrmRuleSetting).all():
        if row.key in out:
            out[row.key] = {"dagar": row.dagar, "titel": row.titel or out[row.key]["titel"], "aktiv": row.aktiv}
    return out


class RuleIn(BaseModel):
    aktiv: bool
    dagar: int = Field(ge=0, le=60)
    titel: str = Field(min_length=1, max_length=255)


@router.get("/rules")
def get_rules(db: Session = Depends(get_db), _: User = Depends(current_admin)):
    return load_rules(db)


@router.put("/rules/{key}")
def put_rule(key: str, body: RuleIn, db: Session = Depends(get_db), _: User = Depends(current_admin)):
    if key not in DEFAULT_RULES:
        raise HTTPException(status_code=404, detail="Okänd regel")
    row = db.get(CrmRuleSetting, key) or CrmRuleSetting(key=key)
    row.aktiv, row.dagar, row.titel = body.aktiv, body.dagar, body.titel
    db.merge(row)
    db.commit()
    return load_rules(db)[key] | {"key": key}


def month_key(d: dt.date) -> str:
    return f"{d.year:04d}-{d.month:02d}"


def monthly_forecast(deals: list[CrmDeal]) -> dict:
    """Viktad prognos per månad: offertvärde gånger sannolikhet, per förväntat avslutsdatum. Utan datum: egen rad."""
    rows: dict[str, dict] = {}
    for d in deals:
        if d.stage in ("Vunnen", "Delvis vunnen", "Förlorad"):
            continue
        key = month_key(d.close_date) if d.close_date else "utan datum"
        r = rows.setdefault(key, {"månad": key, "antal": 0, "värde_sek": 0, "viktat_sek": 0})
        r["antal"] += 1
        r["värde_sek"] += d.value_sek
        r["viktat_sek"] += round(d.value_sek * d.probability / 100)
    return {"månader": [rows[k] for k in sorted(rows)]}


@router.get("/forecast/monthly")
def forecast_monthly(db: Session = Depends(get_db), user: User = Depends(current_user)):
    from .crm_api import _visible_deals
    return monthly_forecast(_visible_deals(db, user).all())


@router.get("/reports/custom")
def custom_report(frm: dt.date | None = None, till: dt.date | None = None, owner: str | None = None,
                  format: str = "json", db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Egen rapport per säljare och månad: antal och värde av vunna och förlorade affärer, filtrerat på period och säljare."""
    from .crm_api import _visible_deals
    deals = _visible_deals(db, user).all()
    rows: dict[tuple[str, str], dict] = {}
    for d in deals:
        if d.stage not in ("Vunnen", "Delvis vunnen", "Förlorad") or not d.decided_at:
            continue
        day = d.decided_at.date()
        if (frm and day < frm) or (till and day > till):
            continue
        if owner and d.owner_id != owner:
            continue
        key = (d.owner_id, month_key(day))
        r = rows.setdefault(key, {"säljare": d.owner_id, "månad": key[1], "vunna": 0, "vunnet_sek": 0, "förlorade": 0, "förlorat_sek": 0})
        if d.stage in ("Vunnen", "Delvis vunnen"):
            r["vunna"] += 1
            r["vunnet_sek"] += d.value_sek
        else:
            r["förlorade"] += 1
            r["förlorat_sek"] += d.value_sek
    data = [rows[k] for k in sorted(rows)]
    if format == "xlsx":
        return _xlsx(data)
    return {"rader": data}


def _xlsx(rows: list[dict]) -> Response:
    from openpyxl import Workbook
    wb = Workbook()
    ws = wb.active
    ws.title = "Egen rapport"
    headers = ["säljare", "månad", "vunna", "vunnet_sek", "förlorade", "förlorat_sek"]
    ws.append(headers)
    for r in rows:
        ws.append([r[h] for h in headers])
    buf = io.BytesIO()
    wb.save(buf)
    return Response(buf.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"content-disposition": 'attachment; filename="crm-rapport.xlsx"'})


def teams_notify(db: Session, text: str) -> str:
    """Skickar en notis till Teams via webhook (TEAMS_WEBHOOK_URL). Utan webhook köas den i crm_outbox."""
    url = os.environ.get("TEAMS_WEBHOOK_URL", "")
    if not url:
        db.add(CrmOutbox(to="teams", subject="Notis", body=text, provider="teams-köad"))
        return "köad"
    try:
        r = httpx.post(url, json={"text": text}, timeout=5)
        return "skickad" if r.status_code < 300 else f"fel {r.status_code}"
    except httpx.HTTPError:
        db.add(CrmOutbox(to="teams", subject="Notis", body=text, provider="teams-fel"))
        return "fel"


def reminder_for_unopened(db: Session, now: dt.datetime) -> int:
    """Påminnelse till kund (av som standard): offert skickad men ej öppnad efter N dagar, mejl till kontakten."""
    rules = load_rules(db)["paminnelse_kund"]
    if not rules["aktiv"]:
        return 0
    created = 0
    for v in db.query(CrmOfferVersion).filter(CrmOfferVersion.status == "skickad").all():
        if not v.sent_at or svc._aware(v.sent_at) + dt.timedelta(days=rules["dagar"]) > now:
            continue
        opened = db.query(CrmViewSession).join(CrmShareLink, CrmViewSession.share_link_id == CrmShareLink.id) \
            .filter(CrmShareLink.offer_version_id == v.id, CrmViewSession.human.is_(True)).first()
        if opened:
            continue
        for link in db.query(CrmShareLink).filter(CrmShareLink.offer_version_id == v.id, CrmShareLink.revoked_at.is_(None)).all():
            if not link.recipient_email or link.recipient_email == "raderad":
                continue
            already = db.query(CrmOutbox).filter(CrmOutbox.to == link.recipient_email, CrmOutbox.subject == "Påminnelse: offert").first()
            if already:
                continue
            svc.email_provider().send(db, link.recipient_email, "Påminnelse: offert",
                                      f"Hej {link.recipient_name}, vi vill säkerställa att offerten kommit fram.", None)
            created += 1
    return created


@router.get("/reports/losses")
def loss_analysis(db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Fas 3 utan AI: förlorade affärer grupperade på orsak, bransch (scope) och säljare, med värde."""
    from .crm_api import _visible_deals
    lost = [d for d in _visible_deals(db, user).all() if d.stage == "Förlorad"]
    by_reason: dict[str, dict] = {}
    by_scope: dict[str, dict] = {}
    for d in lost:
        for table, key in ((by_reason, d.lost_reason or "Ej angiven"), (by_scope, d.scope or "Ej angiven")):
            r = table.setdefault(key, {"antal": 0, "värde_sek": 0})
            r["antal"] += 1
            r["värde_sek"] += d.value_sek
    return {"totalt_antal": len(lost), "per_orsak": by_reason, "per_omrade": by_scope}


@router.get("/customers/{customer_id}/kam")
def customer_kam(customer_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Kopplingen mot KAM: kundplanen hör till motorns kundnummer, och KAM-vyn öppnas för samma kund."""
    from .crm_models import CrmCustomer
    cust = db.get(CrmCustomer, customer_id)
    if cust is None:
        raise HTTPException(status_code=404, detail="Kunden finns inte")
    return {"kundnamn": cust.name, "motor_customer_id": cust.motor_customer_id,
            "kam_lank": f"#kam?kund={cust.motor_customer_id}" if cust.motor_customer_id else None}


@router.put("/customers/{customer_id}/motor-id")
def set_motor_id(customer_id: str, body: dict, db: Session = Depends(get_db), _: User = Depends(current_admin)):
    from .crm_models import CrmCustomer
    cust = db.get(CrmCustomer, customer_id)
    if cust is None:
        raise HTTPException(status_code=404, detail="Kunden finns inte")
    cust.motor_customer_id = str(body.get("motor_customer_id", ""))[:64]
    db.commit()
    return {"motor_customer_id": cust.motor_customer_id}


@router.get("/stream")
def notifications_stream(token: str, db: Session = Depends(get_db)):
    """Realtidsnotiser som Server-Sent Events. Token i frågesträngen, eftersom EventSource inte kan skicka huvuden."""
    import jwt as _jwt
    from .config import settings as _settings
    from .crm_notify import stream
    try:
        payload = _jwt.decode(token, _settings.secret_key, algorithms=["HS256"])
    except _jwt.PyJWTError:
        raise HTTPException(status_code=401, detail="Ogiltig inloggning")
    user = db.get(User, payload.get("sub"))
    if user is None:
        raise HTTPException(status_code=401, detail="Okänd användare")
    return StreamingResponse(stream(user.id), media_type="text/event-stream",
                             headers={"cache-control": "no-store", "x-accel-buffering": "no"})
