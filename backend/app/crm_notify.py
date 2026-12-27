"""Realtidsnotiser till säljaren (Fas 1, SSE). En buss i processen: varje öppen ström får sina egna händelser.
Med flera processer behövs en delad buss (Postgres LISTEN/NOTIFY eller Redis); det byggs när fler instanser finns."""
from __future__ import annotations

import json
import queue
import threading
from typing import Iterator

_subs: dict[str, list[queue.Queue]] = {}
_lock = threading.Lock()


def subscribe(user_id: str) -> queue.Queue:
    q: queue.Queue = queue.Queue(maxsize=200)
    with _lock:
        _subs.setdefault(user_id, []).append(q)
    return q


def unsubscribe(user_id: str, q: queue.Queue) -> None:
    with _lock:
        lst = _subs.get(user_id, [])
        if q in lst:
            lst.remove(q)
        if not lst:
            _subs.pop(user_id, None)


def publish(user_id: str, kind: str, text: str, deal_id: str | None = None) -> int:
    """Skickar en notis till alla öppna strömmar för användaren. Returnerar antal levererade."""
    payload = {"typ": kind, "text": text, "affar": deal_id}
    delivered = 0
    with _lock:
        targets = list(_subs.get(user_id, []))
    for q in targets:
        try:
            q.put_nowait(payload)
            delivered += 1
        except queue.Full:
            pass                       # en överfull ström tappar hellre en notis än blockerar resten
    return delivered


def stream(user_id: str, heartbeat_s: float = 15.0) -> Iterator[str]:
    q = subscribe(user_id)
    try:
        yield "retry: 5000\n\n"
        while True:
            try:
                item = q.get(timeout=heartbeat_s)
                yield f"data: {json.dumps(item, ensure_ascii=False)}\n\n"
            except queue.Empty:
                yield ": ping\n\n"
    finally:
        unsubscribe(user_id, q)
