"""Säkerhet för de publika CRM-vägarna: headers (noindex, strikt CSP, ingen embed) och hastighetsbegränsning per IP.

Hastighetsbegränsningen ligger i minnet och gäller per process. Med en enda uppkoppling på Render är det tillräckligt
för Fas 1; med flera processer behövs en delad lagring (Redis eller Postgres) i stället.
"""
from __future__ import annotations

import threading
import time
from collections import defaultdict, deque

from fastapi import Request
from fastapi.responses import JSONResponse

PUBLIC_PREFIXES = ("/o/", "/api/public/o/")
# Antal anrop per minut och IP, per typ av väg. Accept och kommentar är strängare än visning.
LIMITS = {"write": 20, "read": 120}
WRITE_SUFFIXES = ("/accept", "/comments", "/events", "/decline", "/request-new", "/approve", "/heartbeat")
CSP = ("default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; "
       "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; "
       "img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")

_hits: dict[tuple[str, str], deque] = defaultdict(deque)
_lock = threading.Lock()


def _is_public(path: str) -> bool:
    return path.startswith(PUBLIC_PREFIXES)


def _kind(path: str, method: str) -> str:
    if method in ("POST", "PUT", "PATCH", "DELETE") or path.endswith(WRITE_SUFFIXES):
        return "write"
    return "read"


def allow(ip: str, kind: str, now: float | None = None) -> bool:
    """Sant om anropet får gå igenom. Sliding window på en minut."""
    now = time.monotonic() if now is None else now
    key = (ip, kind)
    with _lock:
        q = _hits[key]
        while q and now - q[0] > 60:
            q.popleft()
        if len(q) >= LIMITS[kind]:
            return False
        q.append(now)
        return True


def reset_for_tests() -> None:
    with _lock:
        _hits.clear()


def install(app) -> None:
    @app.middleware("http")
    async def crm_public_guard(request: Request, call_next):
        path = request.url.path
        if not _is_public(path):
            return await call_next(request)
        ip = request.client.host if request.client else "okänd"
        if not allow(ip, _kind(path, request.method)):
            return JSONResponse({"detail": "För många anrop, försök igen om en stund"}, status_code=429,
                                headers={"retry-after": "60", "x-robots-tag": "noindex, nofollow"})
        response = await call_next(request)
        response.headers["x-robots-tag"] = "noindex, nofollow, noarchive"
        response.headers["content-security-policy"] = CSP
        response.headers["referrer-policy"] = "no-referrer"
        response.headers["x-content-type-options"] = "nosniff"
        response.headers["cache-control"] = "no-store" if path.startswith("/api/public/") and not path.endswith(".glb") else response.headers.get("cache-control", "no-store")
        return response
