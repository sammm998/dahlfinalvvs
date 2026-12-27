"""CRM Fas 1 (infrastrukturfritt): godkännande med namn och villkor, optioner, kommentarstråd, spårningsbatch
och personlig länk per kontakt. Affärsregler ligger i crm_service; här är HTTP-ytan."""
from __future__ import annotations

import datetime as dt
import re

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from . import crm_service as svc
from .auth import current_user
from .crm_api import _deal_or_404
from .crm_models import (CrmAcceptance, CrmComment, CrmContact, CrmCustomer, CrmDeal, CrmEngagementEvent,
                         CrmOfferVersion, CrmShareLink, CrmViewSession)
from .db import User, _now, get_db

router = APIRouter(prefix="/api/crm", tags=["crm-fas1"])
public = APIRouter(prefix="/api/public/o", tags=["crm-fas1-public"])

EVENT_TYPES = {"section_viewed", "model_interacted", "line_focused", "option_toggled", "pdf_downloaded", "heartbeat"}
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
DECLINE_REASONS = {"pris", "tidplan", "annan leverantör", "projektet stoppat", "annat"}


class AcceptIn(BaseModel):
    snapshot_sha256: str = Field(min_length=64, max_length=64)
    namn: str = Field(min_length=2, max_length=255)
    titel: str = Field(default="", max_length=255)
    email: str = Field(max_length=255)
    options: list[str] = []
    terms: bool = False


class EventIn(BaseModel):
    session_id: str | None = None
    visible_ms: int = 0
    events: list[dict] = Field(default_factory=list, max_length=100)


class CommentIn(BaseModel):
    body: str = Field(min_length=1, max_length=4000)
    line_id: str = Field(default="", max_length=64)
    parent_id: str | None = None
    author_name: str = Field(default="", max_length=255)


class ReplyIn(BaseModel):
    body: str = Field(min_length=1, max_length=4000)
    parent_id: str | None = None


def _ip_truncated(request: Request) -> str:
    ip = (request.client.host if request.client else "") or ""
    if ":" in ip:
        return ":".join(ip.split(":")[:4]) + "::"
    return ".".join(ip.split(".")[:3]) + ".0" if ip.count(".") == 3 else ""


def _version_for_token(db: Session, token: str) -> tuple[CrmShareLink, CrmOfferVersion]:
    link = svc.resolve_link(db, token)
    v = db.get(CrmOfferVersion, link.offer_version_id)
    return link, v


def _check_not_expired_offer(v: CrmOfferVersion) -> None:
    valid = svc._valid_until(v)
    if valid and svc._aware(valid) + dt.timedelta(days=1) < _now():
        raise HTTPException(status_code=410, detail={"utgangen": True, "text": "Offerten har gått ut. Be säljaren om en förnyad offert."})


# ---------------------------------------------------------------- personlig länk per kontakt
def offer_mail(version: CrmOfferVersion, deal: CrmDeal, kontakt: str, lank: str, *,
               amne: str = "", text: str = "", bifoga_pdf: bool = True) -> tuple[str, str]:
    """Mejlets ämne och text. Säljaren kan skriva egna; annars används mallen. Samma text visas i förhandsgranskningen."""
    titel = (version.snapshot_json or {}).get("titel") or deal.title
    giltig = (version.snapshot_json or {}).get("giltig_till") or ""
    a = amne.strip() or f"Offert: {titel}"
    if text.strip():
        b = text.strip()
    else:
        b = (f"Hej {kontakt},\n\nHär är vår offert för {titel}."
             + (f" Offerten gäller till {giltig}." if giltig else "")
             + f"\n\nÖppna offerten här: {lank}\n"
             + ("Offerten finns också som PDF i det här mejlet.\n" if bifoga_pdf else "")
             + "\nHör av dig om du har frågor.")
    return a, b


def send_to_contacts(db: Session, version: CrmOfferVersion, deal: CrmDeal, contact_ids: list[str] | None,
                     *, amne: str = "", text: str = "", bifoga_pdf: bool = True) -> list[dict]:
    """Skapar en länk per kontakt (en quote_recipient). Utan kontakter skapas en generell länk."""
    contacts = []
    if deal.customer_id:
        q = db.query(CrmContact).filter(CrmContact.customer_id == deal.customer_id)
        if contact_ids:
            q = q.filter(CrmContact.id.in_(contact_ids))
        contacts = q.all()
    out = []
    if not contacts:
        token, link = svc.issue_share_link(db, version)
        out.append({"url_path": f"/o/{token}", "kontakt": None})
        return out
    for c in contacts:
        if not c.email:
            continue
        token, link = svc.issue_share_link(db, version)
        link.contact_id = c.id
        link.recipient_name = c.name
        link.recipient_email = c.email
        db.flush()                                    # link.id sätts först vid flush
        pixel = f'<img src="/api/public/px/{link.id}.gif" width="1" height="1" alt="">'
        a, b = offer_mail(version, deal, c.name, f"/o/{token}", amne=amne, text=text, bifoga_pdf=bifoga_pdf)
        svc.email_provider().send(db, c.email, a, b + "\n" + pixel, deal.id)
        out.append({"url_path": f"/o/{token}", "kontakt": c.name, "email": c.email, "amne": a})
    return out


# ---------------------------------------------------------------- godkännande
@public.post("/{token}/accept")
def accept(token: str, body: AcceptIn, request: Request, db: Session = Depends(get_db)):
    link, v = _version_for_token(db, token)
    _check_not_expired_offer(v)
    if not body.terms:
        raise HTTPException(status_code=422, detail="Villkoren måste godkännas")
    if not EMAIL_RE.match(body.email):
        raise HTTPException(status_code=422, detail="Ogiltig e-postadress")
    if v.status == "godkand":
        acc = db.query(CrmAcceptance).filter(CrmAcceptance.offer_version_id == v.id).one()
        return {"status": "godkand", "total_sek": acc.total_sek, "snapshot_sha256": acc.snapshot_sha256}
    if v.status != "skickad":
        raise HTTPException(status_code=409, detail="Offerten kan inte godkännas i sitt nuvarande läge")
    if body.snapshot_sha256 != v.snapshot_sha256:
        raise HTTPException(status_code=409, detail="Offerten har ändrats sedan du öppnade den, ladda om sidan")
    options = {str(o.get("id")): o for o in (v.snapshot_json.get("optioner") or [])}
    unknown = [o for o in body.options if o not in options]
    if unknown:
        raise HTTPException(status_code=422, detail="Okänd option")
    total = v.snapshot_json.get("total_sek", 0) + sum(int(options[o]["pris_sek"]) for o in body.options)
    moms = round(total * 0.25)
    acc = CrmAcceptance(offer_version_id=v.id, snapshot_sha256=v.snapshot_sha256, name=body.namn.strip(),
                        title=body.titel.strip(), email=body.email.strip(), selected_options=list(body.options),
                        total_sek=total, ip_truncated=_ip_truncated(request),
                        user_agent=request.headers.get("user-agent", "")[:255], method="kryssruta", accepted_at=_now())
    db.add(acc)
    v.status = "godkand"
    v.decided_at = _now()
    v.decided_by = f"{acc.name} ({acc.email})"
    deal = db.get(CrmDeal, v.deal_id)
    svc.on_approved(db, deal)
    svc.log_event(db, deal, "event", f"Offertversion {v.number} godkänd av {acc.name}, totalt {total} kr exkl. moms", actor="kund",
                  data={"total_sek": total, "moms_sek": moms, "options": body.options})
    # 07.25, 08.02: kundens godkännande är inte en order. Kunden får ett kvitto på att godkännandet tagits emot;
    # orderbekräftelsen skickar säljaren när beställningen är granskad. (Köas tills e-postleverantör är vald.)
    svc.email_provider().send(db, acc.email, "Vi har tagit emot ditt godkännande",
                              f"Tack {acc.name}. Vi har tagit emot ditt godkännande av offerten, totalt {total} kr exkl. moms. "
                              "Säljaren går igenom beställningen och skickar orderbekräftelsen.", deal.id)
    owner = db.get(User, deal.owner_id)
    if owner is not None and owner.email:
        svc.email_provider().send(db, owner.email, "Offert godkänd", f"{acc.name} godkände {v.snapshot_json.get('titel', '')}.", deal.id)
    db.commit()
    return {"status": "godkand", "total_sek": total, "snapshot_sha256": v.snapshot_sha256}


# ---------------------------------------------------------------- kommentarer
@public.get("/{token}/positioner")
def publika_positioner(token: str, db: Session = Depends(get_db)):
    """Steg 16A: positionerna kunden kan kryssa i, med sina alternativ under sig.

    Bara kundsäkra fält lämnar tjänsten: inget inköpspris, ingen marginal, ingen intern status.
    """
    from .crm_positioner import _trad
    from .crm_models import CrmOfferLine
    link, v = _version_for_token(db, token)
    _check_not_expired_offer(v)
    rader = db.query(CrmOfferLine).filter(CrmOfferLine.version_id == v.id).all()
    def kundsakert(d: dict) -> dict:
        ut = {k: d[k] for k in ("id", "pos", "rsk", "beskrivning", "antal", "enhet",
                                "pris_sek", "alternativ_till", "fabrikat", "vald")}
        if "alternativ" in d:
            ut["alternativ"] = [kundsakert(a) for a in d["alternativ"]]
        return ut
    poster = [kundsakert(p) for p in _trad(rader)]
    valda = [r for r in rader if r.vald]
    return {"poster": poster, "antal_valda": len(valda),
            "valt_belopp_sek": sum(r.pris_sek for r in valda),
            "last": v.status in ("godkand", "nekad", "tillbakadragen")}


@public.post("/{token}/positioner/{line_id}")
def publikt_val(token: str, line_id: str, body: dict, db: Session = Depends(get_db)):
    """Kunden kryssar i eller ur en position. Det föreskrivna och dess alternativ utesluter varandra."""
    from .crm_positioner import valj, _trad
    from .crm_models import CrmOfferLine
    link, v = _version_for_token(db, token)
    _check_not_expired_offer(v)
    if v.status in ("godkand", "nekad", "tillbakadragen"):
        raise HTTPException(status_code=409, detail="Offerten är redan avgjord och går inte att ändra.")
    rader = db.query(CrmOfferLine).filter(CrmOfferLine.version_id == v.id).all()
    rad = next((r for r in rader if r.id == line_id), None)
    if rad is None:
        raise HTTPException(status_code=404, detail="Positionen finns inte")
    valj(db, rader, rad, bool(body.get("vald")), "kund")
    db.commit()
    valda = [r for r in rader if r.vald]
    return {"antal_valda": len(valda), "valt_belopp_sek": sum(r.pris_sek for r in valda)}


@public.get("/{token}/comments")
def customer_thread(token: str, db: Session = Depends(get_db)):
    """Kundsynlig tråd: bara kommentarer och svar, inga interna fält."""
    _link, v = _version_for_token(db, token)
    rows = db.query(CrmComment).filter(CrmComment.offer_version_id == v.id).order_by(CrmComment.created_at).all()
    return [{"id": c.id, "parent_id": c.parent_id, "line_id": c.line_id, "author_type": c.author_type,
             "author_name": c.author_name, "body": c.body, "at": c.created_at.isoformat()} for c in rows]


@public.post("/{token}/comments", status_code=201)
def customer_comment(token: str, body: CommentIn, db: Session = Depends(get_db)):
    link, v = _version_for_token(db, token)
    if body.parent_id and db.get(CrmComment, body.parent_id) is None:
        raise HTTPException(status_code=422, detail="Svarar på en kommentar som inte finns")
    c = CrmComment(offer_version_id=v.id, parent_id=body.parent_id, line_id=body.line_id,
                   author_type="customer", author_name=body.author_name or "kund", body=body.body)
    db.add(c)
    deal = db.get(CrmDeal, v.deal_id)
    svc.on_comment_or_new_version(db, deal)
    svc.log_event(db, deal, "comment", body.body, actor="kund", data={"line_id": body.line_id})
    db.commit()
    return {"id": c.id}


@router.get("/offers/{version_id}/comments")
def list_comments(version_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    v = db.get(CrmOfferVersion, version_id)
    if v is None:
        raise HTTPException(status_code=404, detail="Offerten finns inte")
    _deal_or_404(db, user, v.deal_id)
    rows = db.query(CrmComment).filter(CrmComment.offer_version_id == v.id).order_by(CrmComment.created_at).all()
    return [{"id": c.id, "parent_id": c.parent_id, "line_id": c.line_id, "author_type": c.author_type,
             "author_name": c.author_name, "body": c.body, "resolved": c.resolved_at is not None,
             "at": c.created_at.isoformat()} for c in rows]


@router.post("/offers/{version_id}/comments", status_code=201)
def reply(version_id: str, body: ReplyIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    v = db.get(CrmOfferVersion, version_id)
    if v is None:
        raise HTTPException(status_code=404, detail="Offerten finns inte")
    deal = _deal_or_404(db, user, v.deal_id)
    parent = db.get(CrmComment, body.parent_id) if body.parent_id else None
    if body.parent_id and (parent is None or parent.offer_version_id != v.id):
        raise HTTPException(status_code=422, detail="Svarar på en kommentar som inte finns")
    c = CrmComment(offer_version_id=v.id, parent_id=body.parent_id, line_id=parent.line_id if parent else "",
                   author_type="user", author_name=user.name or user.email, body=body.body)
    db.add(c)
    if parent is not None:
        parent.resolved_at = _now()
    svc.log_event(db, deal, "comment", body.body, actor=user.name or user.email)
    db.commit()
    return {"id": c.id}


# ---------------------------------------------------------------- spårning (batch)
@public.post("/{token}/events", status_code=202)
def events(token: str, body: EventIn, db: Session = Depends(get_db)):
    link = svc.resolve_link(db, token)
    sess, became_human = svc.record_heartbeat(db, link, body.session_id, body.visible_ms, None, "")
    accepted = 0
    for e in body.events:
        etype = str(e.get("type", ""))
        if etype not in EVENT_TYPES:
            continue
        db.add(CrmEngagementEvent(share_link_id=link.id, session_id=sess.id, type=etype,
                                  payload={k: v for k, v in (e.get("payload") or {}).items() if isinstance(v, (str, int, float, bool))}))
        accepted += 1
        if etype != "heartbeat" and not sess.human:
            sess.interactions += 1
            sess.human = True
    v = db.get(CrmOfferVersion, link.offer_version_id)
    deal = db.get(CrmDeal, v.deal_id)
    svc.refresh_heat(db, deal)
    db.commit()
    return {"accepted": accepted, "session_id": sess.id, "human": sess.human, "heat": deal.heat}


# ---------------------------------------------------------------- utgången offert: be om en ny
@public.post("/{token}/request-new", status_code=201)
def request_new(token: str, db: Session = Depends(get_db)):
    row = db.query(CrmShareLink).filter(CrmShareLink.token_hash == svc.hash_token(token)).one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Länken finns inte")
    v = db.get(CrmOfferVersion, row.offer_version_id)
    deal = db.get(CrmDeal, v.deal_id)
    owner = db.get(User, deal.owner_id)
    svc.log_event(db, deal, "event", "Kunden begär en förnyad offert", actor="kund")
    from .crm_models import CrmTask
    db.add(CrmTask(deal_id=deal.id, owner_id=deal.owner_id, title="Kunden begär förnyad offert", rule="", created_at=_now(), due_at=_now()))
    db.commit()
    return {"ok": True, "till": owner.email if owner else None}


# ---------------------------------------------------------------- spårningsbild i mejlet
# En 1×1 GIF. Apple Mail och andra klienter hämtar bilder i förväg, så den är bara en ledtråd: händelsen säger "troligen".
_PIXEL = bytes.fromhex("47494638396101000100800000000000ffffff21f90401000000002c00000000010001000002024401003b")
pixel = APIRouter(tags=["crm-px"])


@pixel.get("/api/public/px/{link_id}.gif")
def email_pixel(link_id: str, db: Session = Depends(get_db)):
    from fastapi.responses import Response as _Resp
    link = db.get(CrmShareLink, link_id)
    if link is not None and link.contact_id:
        version = db.get(CrmOfferVersion, link.offer_version_id)
        deal = db.get(CrmDeal, version.deal_id) if version else None
        if deal is not None:
            already = db.query(CrmEngagementEvent).filter(CrmEngagementEvent.share_link_id == link.id,
                                                          CrmEngagementEvent.type == "email_opened").first()
            if already is None:
                db.add(CrmEngagementEvent(share_link_id=link.id, type="email_opened",
                                          payload={"kontakt": link.recipient_name, "osäkert": True}))
                svc.log_event(db, deal, "event",
                              f"{link.recipient_name} har troligen öppnat mejlet (osäkert: mejlklienter hämtar bilder i förväg)",
                              actor="mejl")
                db.commit()
    return _Resp(content=_PIXEL, media_type="image/gif",
                 headers={"cache-control": "no-store", "x-robots-tag": "noindex, nofollow"})

