"""Intern chatt: kanaler där både människor och agenter är medlemmar.

Agenterna är inga databasrader. De definieras i chat_agents.py och versionshanteras med koden,
så en agents område och verktyg aldrig kan hamna i otakt med vad den faktiskt kan göra. I
medlemstabellen står bara deras id, med member_type = "agent".
"""
from __future__ import annotations

import datetime as dt
import uuid

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, JSON, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base


def _uuid() -> str:
    return uuid.uuid4().hex


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


class ChatChannel(Base):
    __tablename__ = "chat_channels"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String(120))
    topic: Mapped[str] = mapped_column(String(255), default="")
    created_by: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    archived: Mapped[bool] = mapped_column(Boolean, default=False)


class ChatMember(Base):
    """En medlem är antingen en användare eller en agent; member_id pekar på rätt sak."""
    __tablename__ = "chat_members"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    channel_id: Mapped[str] = mapped_column(ForeignKey("chat_channels.id"), index=True)
    member_type: Mapped[str] = mapped_column(String(8))          # user | agent
    member_id: Mapped[str] = mapped_column(String(64))
    added_by: Mapped[str] = mapped_column(String(32), default="")
    joined_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    last_read_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


Index("ix_chat_members_unik", ChatMember.channel_id, ChatMember.member_type, ChatMember.member_id, unique=True)


class ChatMessage(Base):
    __tablename__ = "chat_messages"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    channel_id: Mapped[str] = mapped_column(ForeignKey("chat_channels.id"), index=True)
    author_type: Mapped[str] = mapped_column(String(8))          # user | agent | system
    author_id: Mapped[str] = mapped_column(String(64), default="")
    author_name: Mapped[str] = mapped_column(String(255), default="")
    text: Mapped[str] = mapped_column(Text, default="")
    # Vad agenten faktiskt gjorde: verktygsanrop med argument och resultat. Står kvar i kanalen
    # så att den som läser i efterhand ser på vilket underlag agenten svarade.
    tools: Mapped[list] = mapped_column(JSON, default=list)
    mentions: Mapped[list] = mapped_column(JSON, default=list)   # [["user", id], ["agent", id]]
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now, index=True)
