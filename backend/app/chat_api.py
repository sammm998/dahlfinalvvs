"""Intern chatt: kanaler med människor och agenter, @-taggning och live-uppdatering.

En kanal har medlemmar av två slag. Människor skriver; agenter svarar när de taggas, eller
när de är den enda andra medlemmen i kanalen och någon skriver. Agentens verktygsanrop
sparas med meddelandet, så den som läser i efterhand ser på vilket underlag svaret gavs.
"""
from __future__ import annotations

import asyncio
import datetime as dt
import json
import re

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session

from . import chat_agents as agents
from .auth import current_user
from .chat_models import ChatChannel, ChatMember, ChatMessage
from .db import SessionLocal, User, get_db

router = APIRouter(prefix="/api/chat", tags=["chat"])

# Kanaler med nytt sedan sist. En räknare per kanal räcker: lyssnaren hämtar det den saknar.
_TICK: dict[str, int] = {}


def _puls(channel_id: str) -> None:
    _TICK[channel_id] = _TICK.get(channel_id, 0) + 1


# ---------------------------------------------------------------- scheman
class KanalIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    topic: str = Field(default="", max_length=255)
    agenter: list[str] = Field(default_factory=list)
    personer: list[str] = Field(default_factory=list)

    @field_validator("name")
    @classmethod
    def _namn(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("Kanalen måste ha ett namn")
        return v


class MedlemIn(BaseModel):
    typ: str = Field(pattern="^(user|agent)$")
    id: str = Field(min_length=1, max_length=64)


class MeddelandeIn(BaseModel):
    text: str = Field(min_length=1, max_length=8000)

    @field_validator("text")
    @classmethod
    def _text(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("Meddelandet kan inte vara tomt")
        return v


# ---------------------------------------------------------------- hjälpare
def _kanal_eller_404(db: Session, user: User, channel_id: str) -> ChatChannel:
    k = db.get(ChatChannel, channel_id)
    if k is None:
        raise HTTPException(status_code=404, detail="Kanalen finns inte")
    if not _ar_medlem(db, channel_id, user.id):
        raise HTTPException(status_code=404, detail="Kanalen finns inte")
    return k


def _ar_medlem(db: Session, channel_id: str, user_id: str) -> bool:
    return db.query(ChatMember).filter(ChatMember.channel_id == channel_id,
                                       ChatMember.member_type == "user",
                                       ChatMember.member_id == user_id).first() is not None


def _namn(u: User) -> str:
    return (u.name or "").strip() or u.email


def _medlemmar(db: Session, channel_id: str) -> list[dict]:
    ut = []
    for m in db.query(ChatMember).filter(ChatMember.channel_id == channel_id).all():
        if m.member_type == "agent":
            a = agents.AGENT.get(m.member_id)
            if a:
                ut.append({"typ": "agent", "id": a["id"], "namn": a["namn"], "emoji": a["emoji"],
                           "farg": a["farg"], "omrade": a["omrade"]})
        else:
            u = db.get(User, m.member_id)
            if u:
                ut.append({"typ": "user", "id": u.id, "namn": _namn(u), "epost": u.email})
    return ut


def _medd(m: ChatMessage) -> dict:
    return {"id": m.id, "kanal": m.channel_id, "typ": m.author_type, "av": m.author_id,
            "namn": m.author_name, "text": m.text, "verktyg": m.tools or [],
            "taggade": m.mentions or [], "nar": m.created_at.isoformat()}


MENTION = re.compile(r"@([A-Za-zÅÄÖåäö0-9_.-]+)")


def _tolka_taggar(db: Session, channel_id: str, text: str) -> list[list[str]]:
    """@kund, @Anna … matchas mot kanalens medlemmar. Okända @-ord lämnas som text."""
    ut: list[list[str]] = []
    med = _medlemmar(db, channel_id)
    for ord_ in MENTION.findall(text):
        lag = ord_.lower()
        for m in med:
            if m["typ"] == "agent" and (lag == m["id"] or lag == m["namn"].lower().replace(" ", "")):
                ut.append(["agent", m["id"]])
                break
            if m["typ"] == "user" and (lag == m["namn"].lower().replace(" ", "")
                                       or lag == m["epost"].split("@")[0].lower()):
                ut.append(["user", m["id"]])
                break
    # ordningen bevarad, dubbletter bort
    sedda, rent = set(), []
    for t in ut:
        n = tuple(t)
        if n not in sedda:
            sedda.add(n)
            rent.append(t)
    return rent


# ---------------------------------------------------------------- agenter och personer
@router.get("/agents")
def lista_agenter():
    return {"agenter": [{**a, "kommandon": agents.kommandon(a["id"])} for a in agents.ROSTER],
            "ai": agents.ai_tillganglig()}


@router.get("/ai-status")
def ai_status(user: User = Depends(current_user)):
    """Vad backenden ser av AI-inställningarna. Visar aldrig nyckeln, bara om den finns.

    Finns för att felsöka precis det som är svårt att se utifrån: en nyckel som ligger i en
    miljögrupp som inte är kopplad till tjänsten ser ut exakt som ingen nyckel alls.
    """
    import os

    from . import chat_agents as ag
    from .source_model import base_url, connection_settings
    key, forval = connection_settings()
    # Modellen som faktiskt används, inte kodens förval: utan OPENAI_MODEL väljs en ur kontot,
    # och att rapportera förvalet här gjorde diagnostiken missvisande.
    _, modell = ag._llm()
    satta = sorted(n for n in os.environ
                   if "OPENAI" in n.upper() or "LOVABLE" in n.upper() or n.startswith("VVS_AI_"))
    return {
        "ai": ag.ai_tillganglig(),
        "nyckel_finns": bool(key),
        "nyckel_langd": len(key) if key else 0,
        "nyckel_borjar": (key[:7] + "…") if key else None,
        "modell": modell or forval,
        "modell_forval": forval,
        "bas_url": base_url() or "https://api.openai.com/v1 (förval)",
        "proxy_url": ag.proxy_url() or None,
        "variabler_tjansten_ser": satta,
    }


@router.get("/ai-models")
def ai_modeller(user: User = Depends(current_user)):
    """Modellerna nyckeln har tillgång till, och vilken som används."""
    from . import chat_agents as ag
    klient, modell = ag._llm()
    if klient is None:
        return {"ai": False, "modeller": [], "anvands": None}
    try:
        alla = sorted(m.id for m in klient.models.list().data)
    except Exception as exc:
        return {"ai": True, "anvands": modell, "modeller": [],
                "fel": str(exc).strip().split("\n")[0][:300]}
    return {"ai": True, "anvands": modell, "antal": len(alla),
            "chattmodeller": [m for m in alla if m.startswith(("gpt-", "o1", "o3", "o4"))][:40]}


@router.get("/people")
def lista_personer(db: Session = Depends(get_db), user: User = Depends(current_user)):
    return [{"id": u.id, "namn": _namn(u), "epost": u.email}
            for u in db.query(User).order_by(User.email).limit(200).all()]


# ---------------------------------------------------------------- kanaler
@router.get("/channels")
def mina_kanaler(db: Session = Depends(get_db), user: User = Depends(current_user)):
    ids = [m.channel_id for m in db.query(ChatMember)
           .filter(ChatMember.member_type == "user", ChatMember.member_id == user.id).all()]
    ut = []
    for k in db.query(ChatChannel).filter(ChatChannel.id.in_(ids), ChatChannel.archived.is_(False)).all():
        sista = (db.query(ChatMessage).filter(ChatMessage.channel_id == k.id)
                 .order_by(ChatMessage.created_at.desc()).first())
        ut.append({"id": k.id, "namn": k.name, "amne": k.topic,
                   "medlemmar": _medlemmar(db, k.id),
                   "sist": _medd(sista) if sista else None,
                   "sist_nar": sista.created_at.isoformat() if sista else k.created_at.isoformat()})
    ut.sort(key=lambda r: r["sist_nar"], reverse=True)
    return ut


@router.post("/channels", status_code=201)
def skapa_kanal(body: KanalIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    k = ChatChannel(name=body.name, topic=body.topic.strip(), created_by=user.id)
    db.add(k)
    db.flush()
    db.add(ChatMember(channel_id=k.id, member_type="user", member_id=user.id, added_by=user.id))
    for aid in dict.fromkeys(body.agenter):
        if aid in agents.AGENT_IDS:
            db.add(ChatMember(channel_id=k.id, member_type="agent", member_id=aid, added_by=user.id))
    for uid in dict.fromkeys(body.personer):
        if uid != user.id and db.get(User, uid) is not None:
            db.add(ChatMember(channel_id=k.id, member_type="user", member_id=uid, added_by=user.id))
    db.add(ChatMessage(channel_id=k.id, author_type="system", author_name="",
                       text=f"{_namn(user)} skapade kanalen."))
    db.commit()
    _puls(k.id)
    return {"id": k.id, "namn": k.name, "medlemmar": _medlemmar(db, k.id)}


@router.get("/channels/{channel_id}")
def las_kanal(channel_id: str, efter: str | None = None,
              db: Session = Depends(get_db), user: User = Depends(current_user)):
    k = _kanal_eller_404(db, user, channel_id)
    q = db.query(ChatMessage).filter(ChatMessage.channel_id == k.id)
    if efter:
        m = db.get(ChatMessage, efter)
        if m is not None:
            q = q.filter(ChatMessage.created_at > m.created_at)
    rader = q.order_by(ChatMessage.created_at).limit(500).all()
    return {"id": k.id, "namn": k.name, "amne": k.topic,
            "medlemmar": _medlemmar(db, k.id),
            "meddelanden": [_medd(m) for m in rader]}


@router.post("/channels/{channel_id}/members", status_code=201)
def bjud_in(channel_id: str, body: MedlemIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    k = _kanal_eller_404(db, user, channel_id)
    if body.typ == "agent":
        if body.id not in agents.AGENT_IDS:
            raise HTTPException(status_code=404, detail="Agenten finns inte")
        namn = agents.AGENT[body.id]["namn"]
    else:
        u = db.get(User, body.id)
        if u is None:
            raise HTTPException(status_code=404, detail="Användaren finns inte")
        namn = _namn(u)
    finns = db.query(ChatMember).filter(ChatMember.channel_id == k.id,
                                        ChatMember.member_type == body.typ,
                                        ChatMember.member_id == body.id).first()
    if finns is not None:
        raise HTTPException(status_code=409, detail=f"{namn} är redan med i kanalen")
    db.add(ChatMember(channel_id=k.id, member_type=body.typ, member_id=body.id, added_by=user.id))
    db.add(ChatMessage(channel_id=k.id, author_type="system", author_name="",
                       text=f"{_namn(user)} bjöd in {namn}."))
    db.commit()
    _puls(k.id)
    return {"medlemmar": _medlemmar(db, k.id)}


@router.delete("/channels/{channel_id}/members/{typ}/{medlem_id}", status_code=204)
def ta_bort_medlem(channel_id: str, typ: str, medlem_id: str,
                   db: Session = Depends(get_db), user: User = Depends(current_user)):
    k = _kanal_eller_404(db, user, channel_id)
    m = db.query(ChatMember).filter(ChatMember.channel_id == k.id, ChatMember.member_type == typ,
                                    ChatMember.member_id == medlem_id).first()
    if m is None:
        raise HTTPException(status_code=404, detail="Medlemmen finns inte i kanalen")
    kvar = db.query(ChatMember).filter(ChatMember.channel_id == k.id,
                                       ChatMember.member_type == "user").count()
    if typ == "user" and kvar <= 1:
        raise HTTPException(status_code=409, detail="Kanalen måste ha minst en människa kvar")
    db.delete(m)
    db.commit()
    _puls(k.id)


# ---------------------------------------------------------------- meddelanden
@router.post("/channels/{channel_id}/messages", status_code=201)
def skriv(channel_id: str, body: MeddelandeIn, db: Session = Depends(get_db),
          user: User = Depends(current_user)):
    k = _kanal_eller_404(db, user, channel_id)
    taggar = _tolka_taggar(db, k.id, body.text)
    m = ChatMessage(channel_id=k.id, author_type="user", author_id=user.id,
                    author_name=_namn(user), text=body.text, mentions=taggar)
    db.add(m)
    db.commit()
    _puls(k.id)

    svar = [_medd(m)]
    for a in _agenter_som_ska_svara(db, k.id, taggar):
        svar.append(_kor_agent(db, user, k.id, a, body.text))
    return {"meddelanden": svar}


def _agenter_som_ska_svara(db: Session, channel_id: str, taggar: list[list[str]]) -> list[str]:
    taggade = [t[1] for t in taggar if t[0] == "agent"]
    if taggade:
        return taggade
    med = db.query(ChatMember).filter(ChatMember.channel_id == channel_id).all()
    personer = [m for m in med if m.member_type == "user"]
    agent = [m.member_id for m in med if m.member_type == "agent"]
    # Är kanalen ett samtal mellan en person och en agent svarar agenten utan att taggas.
    if len(personer) == 1 and len(agent) == 1:
        return agent
    return []


def _kor_agent(db: Session, user: User, channel_id: str, agent_id: str, fraga: str) -> dict:
    tidigare = (db.query(ChatMessage).filter(ChatMessage.channel_id == channel_id)
                .order_by(ChatMessage.created_at.desc()).limit(13).all())
    historik = [{"roll": x.author_type, "namn": x.author_name, "text": x.text}
                for x in reversed(tidigare[1:])]
    from . import ai_access
    if "agent" in ai_access.moduler(db, user):
        ai_access.MODUL.set("agent")
        res = agents.svara(db, user, agent_id, fraga, historik)
    else:
        # utan agentbehörighet svarar agenten med vem som kan slå på den, i stället för att tiga
        res = {"text": ai_access.MODULER["agent"] + " är inte påslagen för ditt konto. En administratör slår på "
                       "den under Administration, Konton och användare."}
    a = agents.AGENT[agent_id]
    sv = ChatMessage(channel_id=channel_id, author_type="agent", author_id=agent_id,
                     author_name=a["namn"], text=res.get("text") or "",
                     tools=res.get("tools") or [])
    db.add(sv)
    db.commit()
    _puls(channel_id)
    return _medd(sv)


# ---------------------------------------------------------------- live
@router.get("/channels/{channel_id}/stream")
async def strom(channel_id: str, request: Request, t: str | None = None):
    """Server-sent events: en puls när kanalen har nytt, klienten hämtar det den saknar.

    EventSource kan inte sätta Authorization-huvud, så token kommer som frågeparameter –
    samma mönster som portalens övriga strömmar.
    """
    import jwt as _jwt

    from .config import settings as _settings
    try:
        payload = _jwt.decode(t or "", _settings.secret_key, algorithms=["HS256"])
    except _jwt.PyJWTError:
        raise HTTPException(status_code=401, detail="Ogiltig eller utgången inloggning")
    with SessionLocal() as db:
        user = db.get(User, payload.get("sub"))
        if user is None:
            raise HTTPException(status_code=401, detail="Okänd användare")
        if not _ar_medlem(db, channel_id, user.id):
            raise HTTPException(status_code=404, detail="Kanalen finns inte")

    async def hjarta():
        sedd = _TICK.get(channel_id, 0)
        yield "retry: 3000\n\n"
        while True:
            if await request.is_disconnected():
                return
            nu = _TICK.get(channel_id, 0)
            if nu != sedd:
                sedd = nu
                yield f"data: {json.dumps({'nytt': nu})}\n\n"
            else:
                yield ": puls\n\n"
            await asyncio.sleep(2)

    return StreamingResponse(hjarta(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
