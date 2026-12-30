"""CRM: de delar som saknades helt. Jämförelse av offertversioner rad för rad, återkallande av en utskickad länk,
säljchefens sannolikhet per steg, filer per affär, teamets uppgifter, förhandsgranskning av offertmejlet och
rapport per säljare och månad. Affärsreglerna ligger kvar i crm_service; här är HTTP-ytan."""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import and_, or_
from sqlalchemy.orm import Session

from . import crm_service as svc
from .auth import current_user
from .crm_api import SEES_ALL, _deal_or_404, _visible_deals, forbid_read_only, role_of
from .crm_models import (CrmComment, CrmContact, CrmDeal, CrmOfferVersion, CrmShareLink, CrmStageSetting,
                         CrmTask, CrmUpload)
from .config import settings
from .db import User, _now, get_db

router = APIRouter(prefix="/api/crm", tags=["crm-fas3"])


# ---------------------------------------------------------------- jämförelse av två offertversioner
def _rows(v: CrmOfferVersion) -> dict:
    return {str(r.get("post")): r for r in (v.snapshot_json or {}).get("rader", [])}


@router.get("/offers/{version_id}/compare/{other_id}")
def compare(version_id: str, other_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Rad för rad mellan två versioner av samma affär: tillagda, borttagna, ändrade och oförändrade."""
    a, b = db.get(CrmOfferVersion, version_id), db.get(CrmOfferVersion, other_id)
    if a is None or b is None:
        raise HTTPException(status_code=404, detail="Offertversionen finns inte")
    if a.deal_id != b.deal_id:
        raise HTTPException(status_code=422, detail="Versionerna hör till olika affärer")
    _deal_or_404(db, user, a.deal_id)
    ra, rb = _rows(a), _rows(b)
    rader = []
    for post in sorted(set(ra) | set(rb), key=lambda p: (len(p), p)):
        x, y = ra.get(post), rb.get(post)
        if x and not y:
            rader.append({"post": post, "status": "borttagen", "fran": x, "till": None})
        elif y and not x:
            rader.append({"post": post, "status": "tillagd", "fran": None, "till": y})
        else:
            andrat = {k: [x.get(k), y.get(k)] for k in ("beskrivning", "antal", "enhet", "pris_sek")
                      if x.get(k) != y.get(k)}
            rader.append({"post": post, "status": "ändrad" if andrat else "oförändrad",
                          "fran": x, "till": y, "andrat": andrat})
    ta = (a.snapshot_json or {}).get("total_sek", 0)
    tb = (b.snapshot_json or {}).get("total_sek", 0)
    return {"fran": {"id": a.id, "nummer": a.number, "total_sek": ta},
            "till": {"id": b.id, "nummer": b.number, "total_sek": tb},
            "skillnad_sek": tb - ta, "rader": rader}


# ---------------------------------------------------------------- återkalla en utskickad länk
@router.post("/links/{link_id}/revoke")
def revoke_link(link_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Stänger en personlig länk. Kunden får 404 efteråt. Går inte att ångra; skicka en ny version i stället."""
    forbid_read_only(user)
    link = db.get(CrmShareLink, link_id)
    if link is None:
        raise HTTPException(status_code=404, detail="Länken finns inte")
    version = db.get(CrmOfferVersion, link.offer_version_id)
    deal = _deal_or_404(db, user, version.deal_id)
    if link.revoked_at is not None:
        return {"status": "redan återkallad", "revoked_at": link.revoked_at.isoformat()}
    link.revoked_at = _now()
    svc.log_event(db, deal, "event",
                  f"Länken till {link.recipient_name or 'mottagaren'} återkallades", actor=user.name or user.email)
    db.commit()
    return {"status": "återkallad", "revoked_at": link.revoked_at.isoformat()}


@router.get("/offers/{version_id}/links")
def list_links(version_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    v = db.get(CrmOfferVersion, version_id)
    if v is None:
        raise HTTPException(status_code=404, detail="Offerten finns inte")
    _deal_or_404(db, user, v.deal_id)
    rows = db.query(CrmShareLink).filter(CrmShareLink.offer_version_id == v.id).all()
    return [{"id": l.id, "mottagare": l.recipient_name, "email": l.recipient_email,
             "gar_ut": l.expires_at.isoformat() if l.expires_at else None,
             "aterkallad": l.revoked_at.isoformat() if l.revoked_at else None} for l in rows]


# ---------------------------------------------------------------- sannolikhet per steg
class StageIn(BaseModel):
    probability: int = Field(ge=0, le=100)


@router.get("/stages")
def stages(db: Session = Depends(get_db), user: User = Depends(current_user)):
    return svc.stage_table(db)


@router.put("/stages/{stage}")
def set_stage_probability(stage: str, body: StageIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Bara säljchef och admin ändrar sannolikheter. Befintliga affärer får det nya värdet vid nästa stegbyte."""
    if role_of(user) not in ("säljchef", "admin"):
        raise HTTPException(status_code=403, detail="Bara säljchef och admin ändrar sannolikheter")
    if stage not in svc.STAGE_RANK:
        raise HTTPException(status_code=422, detail=f"Okänt steg: {stage}")
    row = db.get(CrmStageSetting, stage)
    if row is None:
        row = CrmStageSetting(stage=stage, probability=body.probability)
        db.add(row)
    else:
        row.probability = body.probability
    db.commit()
    return {"stage": stage, "probability": body.probability}


# ---------------------------------------------------------------- filer per affär
@router.get("/deals/{deal_id}/files")
def deal_files(deal_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    deal = _deal_or_404(db, user, deal_id)
    rows = db.query(CrmUpload).filter(CrmUpload.deal_id == deal.id).order_by(CrmUpload.created_at.desc()).all()
    return [{"id": u.id, "filnamn": u.filename, "storlek_bytes": u.size_bytes, "status": u.status,
             "delar": f"{len(u.parts_received or [])}/{u.total_parts}", "sha256": u.sha256,
             "skapad": u.created_at.isoformat()} for u in rows]


# ---------------------------------------------------------------- uppgifter: mina och teamets
@router.get("/tasks")
def tasks(scope: str = Query("mine", pattern="^(mine|team)$"), db: Session = Depends(get_db),
          user: User = Depends(current_user)):
    """mine = uppgifter på mina affärer. team = hela teamets, bara för säljchef och admin."""
    if scope == "team" and role_of(user) not in SEES_ALL:
        raise HTTPException(status_code=403, detail="Bara säljchef och admin ser teamets uppgifter")
    ids = [d.id for d in _visible_deals(db, user).all()]
    q = db.query(CrmTask).filter(CrmTask.done.is_(False))
    if scope == "mine":
        # Mina affärers uppgifter, plus mina egna uppgifter utan affär.
        q = q.filter(or_(CrmTask.deal_id.in_(ids),
                         and_(CrmTask.deal_id.is_(None), CrmTask.owner_id == user.id)))
    rader = []
    for t in q.all():
        if scope == "team" and t.deal_id is None and t.owner_id != user.id:
            continue                        # egna uppgifter utan affär är privata
        rader.append(t)
    out = []
    for t in rader:
        d = db.get(CrmDeal, t.deal_id) if t.deal_id else None
        owner = db.get(User, d.owner_id) if d is not None else db.get(User, t.owner_id)
        out.append({"id": t.id, "title": t.title, "deal_id": t.deal_id,
                    "affar": d.title if d else "Egen uppgift", "rule": t.rule,
                    "forfaller": t.due_at.isoformat() if t.due_at else None,
                    "agare": (owner.name or owner.email) if owner else ""})
    out.sort(key=lambda r: (r["forfaller"] is None, r["forfaller"] or ""))
    return out


# ---------------------------------------------------------------- förhandsgranska offertmejlet
class PreviewIn(BaseModel):
    kontakt_ids: list[str] | None = None
    amne: str = Field(default="", max_length=255)
    text: str = Field(default="", max_length=4000)
    bifoga_pdf: bool = True


@router.post("/offers/{version_id}/preview")
def preview(version_id: str, body: PreviewIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Mejlet som det kommer att se ut, utan att något skickas och utan att en länk skapas."""
    from .crm_fas1_api import offer_mail
    v = db.get(CrmOfferVersion, version_id)
    if v is None:
        raise HTTPException(status_code=404, detail="Offerten finns inte")
    deal = _deal_or_404(db, user, v.deal_id)
    q = db.query(CrmContact).filter(CrmContact.customer_id == deal.customer_id) if deal.customer_id else None
    kontakter = [c for c in (q.all() if q is not None else []) if c.email]
    if body.kontakt_ids:
        kontakter = [c for c in kontakter if c.id in body.kontakt_ids]
    namn = kontakter[0].name if kontakter else "mottagaren"
    amne, text = offer_mail(v, deal, namn, "/o/<personlig länk>", amne=body.amne, text=body.text,
                            bifoga_pdf=body.bifoga_pdf)
    return {"amne": amne, "text": text, "bifogar_pdf": body.bifoga_pdf,
            "mottagare": [{"id": c.id, "namn": c.name, "email": c.email} for c in kontakter]}


# ---------------------------------------------------------------- rapport per säljare och månad
@router.get("/reports/per-saljare")
def per_saljare(db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Vunnet, förlorat och viktad pipeline per säljare och månad, räknat på affärens beslutsdatum."""
    deals = _visible_deals(db, user).all()
    rader: dict[tuple[str, str], dict] = {}
    for d in deals:
        owner = db.get(User, d.owner_id)
        namn = (owner.name or owner.email) if owner else "okänd"
        when = d.decided_at or d.updated_at or d.created_at
        manad = when.strftime("%Y-%m") if when else "–"
        r = rader.setdefault((namn, manad), {"saljare": namn, "manad": manad, "vunnet_sek": 0,
                                             "forlorat_sek": 0, "viktad_pipeline_sek": 0, "antal": 0})
        r["antal"] += 1
        if d.stage in ("Vunnen", "Delvis vunnen"):
            r["vunnet_sek"] += d.value_sek
        elif d.stage == "Förlorad":
            r["forlorat_sek"] += d.value_sek
        else:
            r["viktad_pipeline_sek"] += round(d.value_sek * d.probability / 100)
    out = sorted(rader.values(), key=lambda r: (r["manad"], r["saljare"]), reverse=True)
    return out


# ---------------------------------------------------------------- engagemang per kontakt + värmekarta
@router.get("/offers/{version_id}/engagement")
def engagement(version_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Per mottagare: öppningar, aktiv lästid, enheter och lästa delar. Plus en värmekarta över vilka
    offertrader och optioner som fått mest uppmärksamhet. Robotbesök räknas för sig och blandas aldrig in."""
    from .crm_models import CrmEngagementEvent, CrmViewSession
    v = db.get(CrmOfferVersion, version_id)
    if v is None:
        raise HTTPException(status_code=404, detail="Offerten finns inte")
    _deal_or_404(db, user, v.deal_id)
    links = db.query(CrmShareLink).filter(CrmShareLink.offer_version_id == v.id).all()
    rader: dict[str, int] = {}
    optioner: dict[str, int] = {}
    delar: dict[str, int] = {}
    mottagare = []
    for l in links:
        sess = db.query(CrmViewSession).filter(CrmViewSession.share_link_id == l.id).all()
        human = [s for s in sess if s.human]
        ev = db.query(CrmEngagementEvent).filter(CrmEngagementEvent.share_link_id == l.id).all()
        egna_delar: set[str] = set()
        for e in ev:
            p = e.payload or {}
            if e.type == "line_focused" and p.get("rad"):
                rader[str(p["rad"])] = rader.get(str(p["rad"]), 0) + 1
            elif e.type == "option_toggled" and p.get("option"):
                optioner[str(p["option"])] = optioner.get(str(p["option"]), 0) + 1
            elif e.type == "section_viewed" and p.get("del"):
                delar[str(p["del"])] = delar.get(str(p["del"]), 0) + 1
                egna_delar.add(str(p["del"]))
        enheter = sorted({s.user_agent.split(")")[0][:60] for s in human if s.user_agent})
        mottagare.append({
            "link_id": l.id, "namn": l.recipient_name or "generell länk", "email": l.recipient_email,
            "oppningar": len(human), "robotbesok": len(sess) - len(human),
            "aktiv_tid_s": round(sum(s.visible_ms for s in human) / 1000),
            "enheter": enheter, "flera_enheter": len(enheter) > 1,
            "lasta_delar": sorted(egna_delar),
            "senast": max((s.last_seen_at.isoformat() for s in human), default=None),
            "aterkallad": l.revoked_at.isoformat() if l.revoked_at else None,
            "laddat_ner_pdf": any(e.type == "pdf_downloaded" for e in ev),
            "sett_3d": any(e.type == "model_interacted" for e in ev),
            "troligen_oppnat_mejlet": any(e.type == "email_opened" for e in ev),
        })
    mottagare.sort(key=lambda m: (-m["aktiv_tid_s"], m["namn"]))
    karta = lambda d: [{"nyckel": k, "traffar": n} for k, n in sorted(d.items(), key=lambda kv: -kv[1])]
    return {"mottagare": mottagare, "varmekarta_rader": karta(rader),
            "varmekarta_optioner": karta(optioner), "lasta_delar": karta(delar)}


# ---------------------------------------------------------------- diskutrymme
@router.get("/storage")
def storage():
    """Hur mycket plats som finns kvar för underlag. Databasen ligger på samma disk, så en del
    hålls undan åt den: det som redovisas som ledigt är vad uppladdningar faktiskt får ta."""
    import shutil
    from . import storage_supabase as sb
    if sb.enabled():
        # Filerna ligger i Supabase och tar ingen plats på serverns disk.
        return {"kan_lasas": True, "lagring": "supabase", "bucket": settings.supabase_bucket}
    try:
        u = shutil.disk_usage(svc.settings.storage_root)
        total, anvant = u.total, u.used
        ledigt = max(0, u.free - svc.RESERVED_BYTES)
    except OSError:
        return {"kan_lasas": False}
    return {"kan_lasas": True, "lagring": "disk", "totalt_bytes": total, "anvant_bytes": anvant,
            "ledigt_for_filer_bytes": ledigt, "reserverat_bytes": svc.RESERVED_BYTES,
            "anvant_procent": round(anvant / total * 100) if total else 0}


# ---------------------------------------------------------------- direktuppladdning till Supabase
class DirectIn(BaseModel):
    filename: str = Field(max_length=512)
    size_bytes: int = Field(gt=0)
    deal_id: str | None = None


@router.post("/uploads/direct", status_code=201)
def direct_upload(body: DirectIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Ger webbläsaren en signerad adress att lägga filen på. Filen går direkt till lagringen och
    rör aldrig serverns disk, så den kan inte fylla den disk databasen ligger på."""
    from . import storage_supabase as sb
    if not sb.enabled():
        raise HTTPException(status_code=409, detail="Direktuppladdning är inte påslagen på servern")
    forbid_read_only(user)
    if body.deal_id:
        _deal_or_404(db, user, body.deal_id)
    if body.size_bytes > svc.MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Filen är för stor")
    up = CrmUpload(owner_id=user.id, deal_id=body.deal_id, filename=body.filename[:512] or "fil",
                   size_bytes=body.size_bytes, part_size=body.size_bytes, total_parts=1,
                   parts_received=[], status="uppladdning")
    db.add(up)
    db.flush()
    up.storage_key = "supabase:" + sb.safe_path(up.id, up.filename)
    signerad = sb.signed_upload(up.storage_key.split(":", 1)[1])
    db.commit()
    return {"id": up.id, "upload_url": signerad["url"], "path": signerad["path"]}


@router.post("/uploads/{upload_id}/direct-complete")
def direct_complete(upload_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Bokför uppladdningen som klar först när lagringen bekräftar att filen finns och är hel.
    Utan den kontrollen skulle en avbruten uppladdning se ut som ett färdigt underlag."""
    from . import storage_supabase as sb
    up = db.get(CrmUpload, upload_id)
    if up is None or not str(up.storage_key).startswith("supabase:"):
        raise HTTPException(status_code=404, detail="Uppladdningen finns inte")
    if up.deal_id:
        _deal_or_404(db, user, up.deal_id)
    path = up.storage_key.split(":", 1)[1]
    faktisk = sb.head(path)
    if faktisk is None:
        raise HTTPException(status_code=409, detail="Filen finns inte i lagringen. Ladda upp den igen.")
    if faktisk != up.size_bytes:
        sb.remove(path)
        raise HTTPException(status_code=409, detail=(
            f"Filen kom fram ofullständig ({faktisk} av {up.size_bytes} byte). Ladda upp den igen."))
    up.status = "klar"
    up.parts_received = [0]
    db.commit()
    return {"id": up.id, "status": "klar", "storlek_bytes": faktisk}


@router.get("/uploads/{upload_id}/link")
def upload_link(upload_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Tidsbegränsad nedladdningslänk. Filen är aldrig öppen för alla."""
    from . import storage_supabase as sb
    up = db.get(CrmUpload, upload_id)
    if up is None:
        raise HTTPException(status_code=404, detail="Filen finns inte")
    if up.deal_id:
        _deal_or_404(db, user, up.deal_id)
    if not str(up.storage_key).startswith("supabase:"):
        raise HTTPException(status_code=409, detail="Filen ligger på serverns disk, inte i Supabase")
    return {"url": sb.signed_download(up.storage_key.split(":", 1)[1], 3600), "giltig_sekunder": 3600}
