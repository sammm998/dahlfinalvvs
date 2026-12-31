"""CRM Fas 1: affärsregler, kundsäker ögonblicksbild, länkar, uppladdning och regeljobb.

Allt som avgör vad som är sant om en affär bor här, inte i routerna. Routrarna gör bara HTTP om till anrop hit.
"""
from __future__ import annotations

import base64
import datetime as dt
import hashlib
import hmac
import json
import os
import secrets
from typing import Any

from fastapi import HTTPException
from sqlalchemy.orm import Session

from .config import settings
from .crm_models import (
    CrmComment, CrmContact, CrmCustomer, CrmDeal, CrmEvent, CrmOfferVersion, CrmOutbox, CrmShareLink, CrmTask,
    CrmUpload, CrmViewSession,
)
from .db import _now

# ---------------------------------------------------------------- steg och sannolikheter
# Ordningen är viktig: ett automatiskt steg får bara flytta framåt, aldrig bakåt.
STAGES: list[tuple[str, int]] = [
    ("Förfrågan", 10),
    ("Kalkyl pågår", 20),
    ("Offert skickad", 40),
    ("Öppnad av kund", 50),
    ("Förhandling", 60),
    ("Beställningsunderlag inkommet", 90),   # kunden har skickat underlag för beställning, ordern är inte lagd
    ("Vunnen", 100),
    ("Delvis vunnen", 100),                  # en del av offerten blev order; affärens värde är den vunna delen
    ("Förlorad", 0),
]
STAGE_RANK = {name: i for i, (name, _) in enumerate(STAGES)}
PROBABILITY = dict(STAGES)
TERMINAL = {"Vunnen", "Delvis vunnen", "Förlorad"}
WON = ("Vunnen", "Delvis vunnen")
HEATS = {"het", "ljummen", "kall"}

# Gränser för kundsidan och för länkar.
LINK_VALID_DAYS = 30
HUMAN_VISIBLE_MS = 3000          # 3 s synlig räknas som mänsklig, enligt specen
INTERACTIONS = {"scroll", "move", "touch"}

# Vad kunden får se. Allt annat i en offertrad stannar internt. Vitlistan gäller både snapshot och svar.
SNAPSHOT_LINE_KEYS = ("post", "beskrivning", "antal", "enhet", "pris_sek", "nyckel", "rsk")
SNAPSHOT_OPTION_KEYS = ("id", "namn", "pris_sek")
SNAPSHOT_HEADER_KEYS = ("titel", "kund", "projekt", "giltig_till", "villkor", "total_sek", "moms_sek", "totalt_inkl_moms_sek")
# Nycklar som aldrig får hamna i något som lämnar tjänsten.
INTERNAL_ONLY_KEYS = {"inkop", "inkop_sek", "marginal", "marginal_procent", "timpris", "timmar", "tb", "tb_sek",
                      "rabatt", "internt"}


# ---------------------------------------------------------------- hjälp
def _aware(d: dt.datetime | None) -> dt.datetime | None:
    if d is None:
        return None
    return d if d.tzinfo else d.replace(tzinfo=dt.timezone.utc)


def _pepper() -> bytes:
    return settings.secret_key.encode("utf-8")


def hash_token(token: str) -> str:
    """HMAC med serverns hemlighet: en läckt databas ger inte giltiga länkar."""
    return hmac.new(_pepper(), token.encode("ascii"), hashlib.sha256).hexdigest()


def new_token() -> str:
    """32 slumpbyte, base64url utan utfyllnad (spec: 32 slumpbyte)."""
    return base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii").rstrip("=")


def canonical_json(obj: Any) -> str:
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def sha256_of(obj: Any) -> str:
    return hashlib.sha256(canonical_json(obj).encode("utf-8")).hexdigest()


def log_event(db: Session, deal: CrmDeal, kind: str, text: str, actor: str = "", data: dict | None = None) -> CrmEvent:
    ev = CrmEvent(deal_id=deal.id, kind=kind, text=text, actor=actor, data=data or {}, created_at=_now())
    db.add(ev)
    return ev


def get_deal_or_404(db: Session, deal_id: str) -> CrmDeal:
    deal = db.get(CrmDeal, deal_id)
    if deal is None:
        raise HTTPException(status_code=404, detail="Affären finns inte")
    return deal


# ---------------------------------------------------------------- stegregler
def stage_prob(db: Session, stage: str) -> int:
    """Sannolikheten för ett steg: säljchefens värde om det finns, annars standardvärdet."""
    from .crm_models import CrmStageSetting
    row = db.get(CrmStageSetting, stage)
    return int(row.probability) if row is not None else int(PROBABILITY.get(stage, 0))


def stage_table(db: Session) -> list[dict]:
    return [{"stage": n, "probability": stage_prob(db, n), "standard": p} for n, p in STAGES]


def set_stage(db: Session, deal: CrmDeal, stage: str, *, actor: str, reason: str = "", automatic: bool = False) -> None:
    """Flyttar en affär till ett steg. Automatiska byten får aldrig gå bakåt, och förlorad kräver orsak."""
    if stage not in STAGE_RANK:
        raise HTTPException(status_code=422, detail=f"Okänt steg: {stage}")
    current = deal.stage
    if current == stage:
        return
    if automatic:
        if current in TERMINAL:
            return                               # en avslutad affär rörs inte av automatiken
        if STAGE_RANK[stage] <= STAGE_RANK[current]:
            return                               # steg flyttas aldrig bakåt automatiskt
    if stage == "Förlorad" and not reason.strip():
        raise HTTPException(status_code=422, detail="Ange orsak när affären förloras")
    deal.stage = stage
    deal.probability = stage_prob(db, stage)
    deal.stage_changed_at = _now()
    deal.updated_at = _now()
    if stage == "Förlorad":
        deal.lost_reason = reason.strip()
    if stage in TERMINAL:
        deal.decided_at = _now()
    log_event(db, deal, "event", f"Steg: {current} → {stage}" + (f" ({reason})" if reason else ""),
              actor=("automatik" if automatic else actor), data={"from": current, "to": stage})
    from . import salesforce
    salesforce.koa(db, deal)


def on_underlag_uploaded(db: Session, deal: CrmDeal) -> None:
    set_stage(db, deal, "Kalkyl pågår", actor="", automatic=True)


def on_offer_sent(db: Session, deal: CrmDeal) -> None:
    set_stage(db, deal, "Offert skickad", actor="", automatic=True)


def on_human_open(db: Session, deal: CrmDeal) -> None:
    set_stage(db, deal, "Öppnad av kund", actor="", automatic=True)
    _notify(deal, "opened", f"{deal.title} öppnades av kunden")


def on_comment_or_new_version(db: Session, deal: CrmDeal) -> None:
    set_stage(db, deal, "Förhandling", actor="", automatic=True)
    _notify(deal, "comment", f"Ny kommentar på {deal.title}")


def on_approved(db: Session, deal: CrmDeal) -> None:
    set_stage(db, deal, "Vunnen", actor="", automatic=True)
    _notify(deal, "approved", f"{deal.title} är godkänd av kunden")


def on_declined(db: Session, deal: CrmDeal, reason: str) -> None:
    set_stage(db, deal, "Förlorad", actor="", reason=reason or "Kunden tackade nej", automatic=True)
    _notify(deal, "declined", f"{deal.title} tackades nej: {reason or 'ingen orsak angiven'}")


def _notify(deal: CrmDeal, kind: str, text: str) -> None:
    """Realtidsnotis till ansvarig säljare (SSE). Körs efter databasändringen; leveransen är best effort."""
    from .crm_notify import publish
    publish(deal.owner_id, kind, text, deal.id)


# ---------------------------------------------------------------- offertversion
def build_snapshot_and_internal(payload: dict) -> tuple[dict, dict]:
    """Delar en offertinmatning i två objekt. Kundens snapshot byggs från en vitlista; allt övrigt blir internt.

    Priset som kunden ser räknas här: inköp plus marginal, per rad. Inköp och marginal lämnar aren aldrig snapshot.
    """
    lines_in = payload.get("rader") or []
    snap_lines: list[dict] = []
    int_lines: list[dict] = []
    total = 0
    for i, r in enumerate(lines_in, start=1):
        antal = float(r.get("antal", 0) or 0)
        inkop = float(r.get("inkop_sek", 0) or 0)
        marg = float(r.get("marginal_procent", 0) or 0)
        sell_unit = inkop * (1 + marg / 100.0)
        sell = int(round(sell_unit * antal))
        total += sell
        snap_lines.append({
            "post": i,
            "rsk": str(r.get("rsk", ""))[:32],
            "beskrivning": str(r.get("beskrivning", ""))[:255],
            "antal": antal,
            "enhet": str(r.get("enhet", "st"))[:16],
            "pris_sek": sell,
            "nyckel": str(r.get("key", ""))[:160],
        })
        int_lines.append({"post": i, "inkop_sek": inkop, "marginal_procent": marg, "timmar": float(r.get("timmar", 0) or 0),
                          "kalkylgrupp": str(r.get("kalkylgrupp", "") or "")[:64], "fabrikat": str(r.get("fabrikat", "") or "")[:120]})
    moms = int(round(total * 0.25))
    snapshot = {
        "titel": str(payload.get("titel", ""))[:255],
        "kund": str(payload.get("kund", ""))[:255],
        "projekt": str(payload.get("projekt", ""))[:255],
        "giltig_till": payload.get("giltig_till", ""),
        "villkor": str(payload.get("villkor", ""))[:2000],
        "rader": snap_lines,
        "optioner": [{"id": str(o.get("id", i))[:32], "namn": str(o.get("namn", ""))[:255],
                      "pris_sek": int(round(float(o.get("pris_sek", 0) or 0)))}
                     for i, o in enumerate(payload.get("optioner") or [], start=1)],
        "total_sek": total,
        "moms_sek": moms,
        "totalt_inkl_moms_sek": total + moms,
    }
    internal = {"rader": int_lines, "tb_sek": None, "anteckning": str(payload.get("internt", ""))[:2000]}
    # Beräknad täckningsbidrag (TB) lagras internt; den syns aldrig i snapshot.
    inkop_sum = sum(float(r.get("inkop_sek", 0) or 0) * float(r.get("antal", 0) or 0) for r in lines_in)
    internal["tb_sek"] = int(round(total - inkop_sum))
    return snapshot, internal


def assert_snapshot_clean(snapshot: dict) -> None:
    """Vitlistetest som körs vid varje sparning: inga internt-nycklar får finnas i snapshot."""
    def walk(node: Any) -> None:
        if isinstance(node, dict):
            for k, v in node.items():
                if k in INTERNAL_ONLY_KEYS:
                    raise ValueError(f"intern nyckel i kundsnapshot: {k}")
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)
    walk(snapshot)
    for opt in snapshot.get("optioner", []):
        extra = set(opt) - set(SNAPSHOT_OPTION_KEYS)
        if extra:
            raise ValueError(f"oväntade fält i option: {sorted(extra)}")
    for line in snapshot.get("rader", []):
        extra = set(line) - set(SNAPSHOT_LINE_KEYS) - {"post"}
        if extra:
            raise ValueError(f"oväntade fält i kundrad: {sorted(extra)}")


def next_version_number(db: Session, deal_id: str) -> int:
    rows = db.query(CrmOfferVersion.number).filter(CrmOfferVersion.deal_id == deal_id).all()
    return (max((r[0] for r in rows), default=0)) + 1


# ---------------------------------------------------------------- länkar och publik visning
def issue_share_link(db: Session, version: CrmOfferVersion) -> tuple[str, CrmShareLink]:
    token = new_token()
    link = CrmShareLink(
        offer_version_id=version.id,
        token_hash=hash_token(token),
        expires_at=_now() + dt.timedelta(days=LINK_VALID_DAYS),
    )
    db.add(link)
    return token, link


def resolve_link(db: Session, token: str) -> CrmShareLink:
    """Hittar en giltig länk. Okänd, utgången och återkallad länk ger samma svar, så att inget läcker om vilka som finns."""
    link = db.query(CrmShareLink).filter(CrmShareLink.token_hash == hash_token(token)).one_or_none()
    now = _now()
    if link is None or link.revoked_at is not None:
        raise HTTPException(status_code=404, detail="Länken gäller inte längre")
    if _aware(link.expires_at) < now:
        raise HTTPException(status_code=410, detail={"utgangen": True, "text": "Länken har gått ut."})
    return link


def human_verdict(visible_ms: int, interactions: int) -> bool:
    """En session är mänsklig när den rör sig (scroll, musrörelse, touch) eller varit synlig i 3 s."""
    return interactions > 0 or visible_ms >= HUMAN_VISIBLE_MS


def record_heartbeat(db: Session, link: CrmShareLink, session_id: str | None, visible_ms: int,
                     interaction: str | None, user_agent: str) -> tuple[CrmViewSession, bool]:
    """Uppdaterar en visning. Returnerar (session, blev_mänsklig_nu). Den första mänskliga visningen flyttar affären."""
    now = _now()
    sess = db.get(CrmViewSession, session_id) if session_id else None
    if sess is None or sess.share_link_id != link.id:
        sess = CrmViewSession(share_link_id=link.id, user_agent=user_agent[:255], started_at=now, last_seen_at=now,
                                 visible_ms=0, interactions=0, human=False)
        db.add(sess)
    was_human = sess.human
    sess.visible_ms = max(sess.visible_ms, int(min(max(visible_ms, 0), 6 * 3600 * 1000)))
    if interaction in INTERACTIONS:
        sess.interactions += 1
    sess.human = was_human or human_verdict(sess.visible_ms, sess.interactions)
    sess.last_seen_at = now
    became_human = sess.human and not was_human
    if became_human:
        version = db.get(CrmOfferVersion, link.offer_version_id)
        deal = db.get(CrmDeal, version.deal_id)
        on_human_open(db, deal)
    return sess, became_human


def count_views(db: Session, link: CrmShareLink) -> dict:
    sessions = db.query(CrmViewSession).filter(CrmViewSession.share_link_id == link.id).all()
    human = [s for s in sessions if s.human]
    return {"sessioner": len(sessions), "mänskliga": len(human), "robotar": len(sessions) - len(human)}


# ---------------------------------------------------------------- e-post (leverantörsgränssnitt)
class EmailProvider:
    name = "log"

    def send(self, db: Session, to: str, subject: str, body: str, deal_id: str | None) -> CrmOutbox:
        row = CrmOutbox(deal_id=deal_id, to=to, subject=subject, body=body, provider=self.name)
        db.add(row)
        return row


def email_provider() -> EmailProvider:
    # En riktig leverantör (SMTP/API) byts in här. Tills dess köas mejlet i crm_outbox och skickas inte.
    return EmailProvider()


# ---------------------------------------------------------------- uppladdning i delar
MAX_UPLOAD_BYTES = 10 * 1024 ** 3          # 10 GB som tak; över det avvisas initieringen
MIN_PART = 5 * 1024 ** 2                   # samma nedre gräns som S3 multipart för alla utom den sista delen

# Databasen ligger på samma disk som filerna. Blir disken full kan den inte skriva, och då stannar
# hela CRM:et. Därför reserveras ett utrymme som uppladdningar aldrig får ta, och en fil avvisas
# redan vid initieringen om den inte får plats innanför den marginalen.
RESERVED_BYTES = 2 * 1024 ** 3             # 2 GB åt databasen och tillfälliga filer


def free_bytes() -> int:
    """Ledigt utrymme på den disk där filerna sparas."""
    import shutil
    try:
        return shutil.disk_usage(settings.storage_root).free
    except OSError:
        return 0


def assert_room_for(size: int) -> None:
    ledigt = free_bytes()
    if ledigt and size > ledigt - RESERVED_BYTES:
        gb = lambda b: round(max(0, b) / 1024 ** 3, 1)
        raise HTTPException(status_code=507, detail=(
            f"Det får inte plats. Filen är {gb(size)} GB och {gb(ledigt - RESERVED_BYTES)} GB är ledigt "
            f"(2 GB hålls undan åt databasen). Ta bort något underlag eller utöka disken."))


def upload_dir(upload_id: str) -> str:
    return os.path.join(settings.storage_root, "crm", "uploads", upload_id)


def init_upload(db: Session, owner_id: str, filename: str, size: int, part_size: int, deal_id: str | None) -> CrmUpload:
    if size <= 0 or size > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Filen har en otillåten storlek")
    if part_size < MIN_PART and size > part_size:
        raise HTTPException(status_code=422, detail="Delarna är för små")
    assert_room_for(size)
    total = max(1, -(-size // part_size))
    up = CrmUpload(owner_id=owner_id, deal_id=deal_id, filename=os.path.basename(filename)[:512] or "fil",
                   size_bytes=size, part_size=part_size, total_parts=total, parts_received=[])
    db.add(up)
    db.flush()
    os.makedirs(upload_dir(up.id), exist_ok=True)
    return up


def expected_part_len(up: CrmUpload, n: int) -> int:
    if n < up.total_parts - 1:
        return up.part_size
    return up.size_bytes - up.part_size * (up.total_parts - 1)


def store_part(db: Session, up: CrmUpload, n: int, stream) -> None:
    if up.status != "uppladdning":
        raise HTTPException(status_code=409, detail="Uppladdningen är redan klar")
    if not (0 <= n < up.total_parts):
        raise HTTPException(status_code=422, detail="Ogiltigt delnummer")
    path = os.path.join(upload_dir(up.id), f"{n:08d}.part")
    written = 0
    tmp = path + ".tmp"
    with open(tmp, "wb") as fh:
        for chunk in stream:
            written += len(chunk)
            if written > expected_part_len(up, n):
                fh.close()
                os.remove(tmp)
                raise HTTPException(status_code=413, detail="Delen är större än den ska vara")
            fh.write(chunk)
    if written != expected_part_len(up, n):
        os.remove(tmp)
        raise HTTPException(status_code=422, detail="Delen har fel storlek")
    os.replace(tmp, path)                      # en omsänd del ersätter den förra utan att sidan kan se halva delen
    received = set(up.parts_received or [])
    received.add(n)
    up.parts_received = sorted(received)


def complete_upload(db: Session, up: CrmUpload, deal: CrmDeal | None) -> CrmUpload:
    if up.status == "klar":
        return up
    missing = [n for n in range(up.total_parts) if n not in set(up.parts_received or [])]
    if missing:
        raise HTTPException(status_code=409, detail=f"Saknade delar: {missing[:10]}")
    final_dir = os.path.join(settings.storage_root, "crm", "files")
    os.makedirs(final_dir, exist_ok=True)
    final = os.path.join(final_dir, up.id + "_" + up.filename)
    digest = hashlib.sha256()
    total = 0
    # Sammanfogning strömmar del för del, så filen aldrig hålls i minnet oavsett storlek.
    with open(final, "wb") as out:
        for n in range(up.total_parts):
            with open(os.path.join(upload_dir(up.id), f"{n:08d}.part"), "rb") as part:
                while True:
                    buf = part.read(8 * 1024 * 1024)
                    if not buf:
                        break
                    digest.update(buf)
                    total += len(buf)
                    out.write(buf)
    if total != up.size_bytes:
        os.remove(final)
        raise HTTPException(status_code=422, detail="Den sammanfogade filen har fel storlek")
    up.storage_key = os.path.relpath(final, settings.storage_root)
    up.sha256 = digest.hexdigest()
    up.status = "klar"
    if deal is not None:
        up.deal_id = deal.id
        on_underlag_uploaded(db, deal)
    for n in range(up.total_parts):           # delarna behövs inte längre när filen är samlad
        try:
            os.remove(os.path.join(upload_dir(up.id), f"{n:08d}.part"))
        except FileNotFoundError:
            pass
    return up


# ---------------------------------------------------------------- regeljobb
RULE_FOLLOW_UP_DAYS = 3        # ingen aktivitet på en öppen affär
RULE_LINK_EXPIRY_DAYS = 3      # länken går ut snart
RULE_OPENED_SILENT_DAYS = 2    # kunden öppnade offerten men har inte kommenterat


def run_rules(db: Session, now: dt.datetime | None = None) -> dict:
    """Skapar uppgifter av regler. Körs av admin-endpointen och av ett schemalagt jobb. Samma regel skapar aldrig
    två uppgifter för samma affär, så att körningen går att upprepa utan dubbletter."""
    now = now or _now()
    created = {"uppfoljning": 0, "lank_gar_ut": 0, "tyst_efter_oppning": 0}
    open_deals = db.query(CrmDeal).filter(CrmDeal.stage.notin_(list(TERMINAL))).all()

    def has_open_rule(deal_id: str, rule: str) -> bool:
        return db.query(CrmTask).filter(CrmTask.deal_id == deal_id, CrmTask.rule == rule, CrmTask.done.is_(False)).first() is not None

    def add_task(deal: CrmDeal, rule: str, title: str) -> None:
        db.add(CrmTask(deal_id=deal.id, owner_id=deal.owner_id, title=title, rule=rule, due_at=now, created_at=now))
        log_event(db, deal, "rule", f"Regel: {title}", actor="regel", data={"rule": rule})

    for deal in open_deals:
        last = _aware(deal.updated_at) or now
        if (now - last).days >= RULE_FOLLOW_UP_DAYS and not has_open_rule(deal.id, "uppfoljning"):
            add_task(deal, "uppfoljning", "Följ upp affären, ingen aktivitet på några dagar")
            created["uppfoljning"] += 1
        versions = db.query(CrmOfferVersion).filter(CrmOfferVersion.deal_id == deal.id, CrmOfferVersion.status == "skickad").all()
        for v in versions:
            links = db.query(CrmShareLink).filter(CrmShareLink.offer_version_id == v.id, CrmShareLink.revoked_at.is_(None)).all()
            for link in links:
                exp = _aware(link.expires_at)
                if exp and now < exp <= now + dt.timedelta(days=RULE_LINK_EXPIRY_DAYS) and not has_open_rule(deal.id, "lank_gar_ut"):
                    add_task(deal, "lank_gar_ut", "Offertlänken går ut snart, skicka en ny vid behov")
                    created["lank_gar_ut"] += 1
                opened = db.query(CrmViewSession).filter(CrmViewSession.share_link_id == link.id, CrmViewSession.human.is_(True)).first()
                if opened and (now - _aware(opened.started_at)).days >= RULE_OPENED_SILENT_DAYS and deal.stage == "Öppnad av kund" \
                        and not has_open_rule(deal.id, "tyst_efter_oppning"):
                    add_task(deal, "tyst_efter_oppning", "Kunden öppnade offerten men har inte återkopplat")
                    created["tyst_efter_oppning"] += 1
    db.commit()
    return created


def ensure_customer(db: Session, name: str, org_no: str = "") -> CrmCustomer:
    name = name.strip()
    cust = db.query(CrmCustomer).filter(CrmCustomer.name == name).one_or_none()
    if cust is None:
        cust = CrmCustomer(name=name, org_no=org_no)
        db.add(cust)
        db.flush()
    return cust


def add_contact(db: Session, customer: CrmCustomer, name: str, email: str = "", role: str = "") -> CrmContact:
    c = CrmContact(customer_id=customer.id, name=name, email=email, role=role)
    db.add(c)
    return c


# ---------------------------------------------------------------- värme (enligt specen)
HEAT_WINDOW_H = 72
HEAT_MIN_OPENS = 2
HEAT_MIN_ACTIVE_MS = 180_000          # 180 s aktiv lästid


def compute_heat(sessions: list, now: dt.datetime) -> str:
    """Het = öppnad minst 2 gånger eller minst 180 s aktiv lästid de senaste 72 h, eller öppnad på en ny enhet.
    Ljummen = öppnad men inte Het. Kall = inte öppnad. Bara mänskliga besök räknas."""
    cutoff = now - dt.timedelta(hours=HEAT_WINDOW_H)
    human = [s for s in sessions if s.human and _aware(s.last_seen_at) >= cutoff]
    if not human:
        return "kall"
    if len(human) >= HEAT_MIN_OPENS or sum(s.visible_ms for s in human) >= HEAT_MIN_ACTIVE_MS:
        return "het"
    devices = {s.user_agent for s in sessions if s.human}
    if len(devices) > 1:
        return "het"
    return "ljummen"


def refresh_heat(db: Session, deal: CrmDeal, now: dt.datetime | None = None) -> str:
    now = now or _now()
    versions = db.query(CrmOfferVersion.id).filter(CrmOfferVersion.deal_id == deal.id).all()
    ids = [v[0] for v in versions]
    links = db.query(CrmShareLink.id).filter(CrmShareLink.offer_version_id.in_(ids)).all() if ids else []
    sessions = db.query(CrmViewSession).filter(CrmViewSession.share_link_id.in_([l[0] for l in links])).all() if links else []
    heat = compute_heat(sessions, now)
    if deal.stage not in TERMINAL:
        if heat == "het" and deal.heat != "het":
            _notify(deal, "heat", f"{deal.title} har blivit Het")
        deal.heat = heat
    return heat


# ---------------------------------------------------------------- uppföljning: fyra fasta regler (rule_key)
def add_workdays(start: dt.datetime, days: int) -> dt.datetime:
    d = start
    left = days
    while left > 0:
        d += dt.timedelta(days=1)
        if d.weekday() < 5:
            left -= 1
    return d


RULE_KEYS = {
    "ej_oppnad": "Ring och kontrollera att offerten kommit fram",
    "het_utan_beslut": "Ring, kunden läser offerten nu",
    "kommentar": "Svara kunden",
    "gar_ut_snart": "Följ upp innan offerten går ut",
}


def run_fixed_rules(db: Session, now: dt.datetime | None = None) -> dict:
    """De fyra reglerna i specen. Varje regel har en rule_key per affär, så körningen går att upprepa utan dubbletter."""
    now = now or _now()
    counts = {k: 0 for k in RULE_KEYS}
    from .crm_fas2 import load_rules
    cfg = load_rules(db)
    for deal in db.query(CrmDeal).filter(CrmDeal.stage.notin_(list(TERMINAL))).all():
        versions = db.query(CrmOfferVersion).filter(CrmOfferVersion.deal_id == deal.id).all()
        for v in versions:
            if v.status not in ("skickad",):
                continue
            sent = _aware(v.sent_at) if v.sent_at else None
            links = db.query(CrmShareLink).filter(CrmShareLink.offer_version_id == v.id).all()
            link_ids = [l.id for l in links]
            sessions = db.query(CrmViewSession).filter(CrmViewSession.share_link_id.in_(link_ids)).all() if link_ids else []
            opened = any(s.human for s in sessions)
            # 1) inte öppnad 3 arbetsdagar efter utskick
            if cfg["ej_oppnad"]["aktiv"] and sent and not opened and now >= add_workdays(sent, cfg["ej_oppnad"]["dagar"]):
                _rule(db, deal, "ej_oppnad", now, counts)
            # 2) blir Het utan beslut
            if cfg["het_utan_beslut"]["aktiv"] and deal.heat == "het":
                _rule(db, deal, "het_utan_beslut", now, counts)
            # 4) 5 dagar kvar av giltigheten: uppgift, förfaller 2 arbetsdagar senare
            valid = _valid_until(v)
            if cfg["gar_ut_snart"]["aktiv"] and valid and now >= valid - dt.timedelta(days=cfg["gar_ut_snart"]["dagar"]) and now <= valid:
                _rule(db, deal, "gar_ut_snart", now, counts)
        # 3) kundkommentar: en obesvarad kommentar utan säljarsvar
        if cfg["kommentar"]["aktiv"]:
            for c in db.query(CrmComment).join(CrmOfferVersion, CrmComment.offer_version_id == CrmOfferVersion.id) \
                    .filter(CrmOfferVersion.deal_id == deal.id, CrmComment.author_type == "customer", CrmComment.resolved_at.is_(None)).all():
                _rule(db, deal, "kommentar", now, counts)
    db.commit()
    return counts


def _valid_until(v: CrmOfferVersion) -> dt.datetime | None:
    raw = (v.snapshot_json or {}).get("giltig_till")
    if not raw:
        return None
    try:
        return dt.datetime.fromisoformat(str(raw)).replace(tzinfo=dt.timezone.utc)
    except ValueError:
        return None


def _rule(db: Session, deal: CrmDeal, key: str, now: dt.datetime, counts: dict) -> None:
    exists = db.query(CrmTask).filter(CrmTask.deal_id == deal.id, CrmTask.rule == key, CrmTask.done.is_(False)).first()
    if exists is not None:
        return
    title = RULE_KEYS[key]
    db.add(CrmTask(deal_id=deal.id, owner_id=deal.owner_id, title=title, rule=key, due_at=now, created_at=now))
    log_event(db, deal, "rule", f"Regel: {title}", actor="regel", data={"rule": key})
    counts[key] += 1


# ---------------------------------------------------------------- ta bort en affär
# Rader som pekar på affären men lever vidare utan den: leaden som blev affären, kundportalens projekt och ett
# orderutkast. De släpper kopplingen. Allt annat som pekar på affären är affärens eget och tas bort med den.
SLAPPER_AFFAREN = {"crm_leads", "kp_projects", "order_drafts"}
TIDIGA_STEG = ("Förfrågan", "Kalkyl pågår")


def radera_affar(db, deal) -> int:
    """Ta bort affären och allt som bara är dess eget (händelser, uppgifter, offertversioner med rader, filer,
    leveranser, order, aktiviteter). Hittar kopplingarna ur databasens främmande nycklar, så att en tabell som
    läggs till senare följer med utan att någon behöver minnas den. Returnerar antalet borttagna rader."""
    from sqlalchemy import delete, select, update
    from .db import Base, Offer
    from .crm_models import CrmInquiry, CrmOutbox
    from sqlalchemy import inspect as _inspect
    md = Base.metadata
    antal = 0
    finns = set(_inspect(db.get_bind()).get_table_names())     # en modell som inte fått sin tabell än hoppas över

    def barn(tabell, ids: list) -> None:
        nonlocal antal
        for t in md.sorted_tables:
            if t is tabell or t.name not in finns:
                continue
            for fk in list(t.foreign_keys):
                if fk.column.table is not tabell:
                    continue
                col = fk.parent
                if t.name in SLAPPER_AFFAREN and col.nullable:
                    db.execute(update(t).where(col.in_(ids)).values({col.name: None}))
                    continue
                pk = list(t.primary_key.columns)
                if len(pk) == 1:
                    under = [r[0] for r in db.execute(select(pk[0]).where(col.in_(ids)))]
                    if under:
                        barn(t, under)
                antal += db.execute(delete(t).where(col.in_(ids))).rowcount or 0

    db.flush()
    barn(md.tables["crm_deals"], [deal.id])
    antal += db.query(CrmOutbox).filter(CrmOutbox.deal_id == deal.id).delete(synchronize_session=False)
    # Salesforce: en affär som aldrig kom fram släpps ur kön; en som finns där får stå som borttagen i CRM:et
    from .crm_models import SalesforceSync
    sf = db.get(SalesforceSync, deal.id)
    if sf is not None:
        if sf.status == "skickad" or sf.sf_id:
            sf.status, sf.fel = "borttagen", "Affären är borttagen i CRM:et. Posten i Salesforce rörs inte."
        else:
            db.delete(sf)
    db.query(CrmInquiry).filter(CrmInquiry.deal_id == deal.id).update({"deal_id": ""}, synchronize_session=False)
    # offerten i offertverktyget som affären kom ifrån: den finns kvar, och registreras som ny affär nästa gång
    for o in db.query(Offer).all():
        st = o.settings or {}
        if st.get("crm_deal_id") == deal.id:
            o.settings = {k: v for k, v in st.items() if k not in ("crm_deal_id", "crm_version_id")}
    db.execute(delete(md.tables["crm_deals"]).where(md.tables["crm_deals"].c.id == deal.id))
    db.expunge(deal)
    return antal + 1
