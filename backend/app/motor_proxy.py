"""Motorn (Dahl Kalkylportalen) bakom plattformens API: /api/motor/* → Node-tjänsten i samma container.

Motorn är artefakten själv – samma JavaScript-filer som portalen kör i webbläsaren, körda headless i motor/.
Här görs bara två saker: inloggning (samma konto och token som resten av plattformen) och vidarekoppling.
Lovable-frontenden anropar alltså plattformens adress med sin Bearer-token, aldrig motorn direkt.
"""
from __future__ import annotations

import os

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response

from .auth import current_admin, current_user
from .db import User

MOTOR_URL = os.environ.get("MOTOR_URL", "http://127.0.0.1:8790")
MOTOR_KEY = os.environ.get("MOTOR_API_KEY", "")
TIMEOUT = httpx.Timeout(connect=10.0, read=float(os.environ.get("MOTOR_TIMEOUT", "1800")), write=300.0, pool=10.0)

router = APIRouter(prefix="/api/motor", tags=["motor"])
_PASS = ("content-type", "content-disposition", "x-filename", "content-length")


async def _forward(path: str, request: Request) -> Response:
    url = f"{MOTOR_URL}/{path}"
    headers = {k: v for k, v in request.headers.items() if k.lower() in ("content-type",)}
    if MOTOR_KEY:
        headers["x-motor-key"] = MOTOR_KEY
    body = await request.body()
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT) as client:
            r = await client.request(request.method, url, params=request.query_params, content=body or None, headers=headers)
    except httpx.HTTPError as exc:  # motorn startar fortfarande, eller har stannat
        raise HTTPException(503, f"Motorn svarar inte ({type(exc).__name__}). Försök igen om en stund.") from exc
    out = {k: v for k, v in r.headers.items() if k.lower() in _PASS and k.lower() != "content-length"}
    return Response(content=r.content, status_code=r.status_code, headers=out, media_type=r.headers.get("content-type"))


@router.get("/health")
async def motor_health(request: Request):
    return await _forward("health", request)


@router.post("/admin/{path:path}")
async def motor_admin(path: str, request: Request, user: User = Depends(current_admin)):
    """Dahls datafiler till motorn (motor-data.zip) – bara admin."""
    return await _forward(f"admin/{path}", request)


@router.api_route("/{path:path}", methods=["GET", "POST"])
async def motor(path: str, request: Request, user: User = Depends(current_user)):
    if path.startswith("admin"):
        raise HTTPException(403, "Bara admin")
    return await _forward(path, request)
