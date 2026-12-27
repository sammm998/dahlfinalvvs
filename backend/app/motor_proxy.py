"""Motorn (Dahl Kalkylportalen) bakom plattformens API: /api/motor/* → Node-tjänsten i samma container.

Motorn är artefakten själv – samma JavaScript-filer som portalen kör i webbläsaren, körda headless i motor/.
Här görs bara två saker: inloggning (samma konto och token som resten av plattformen) och vidarekoppling.
Lovable-frontenden anropar alltså plattformens adress med sin Bearer-token, aldrig motorn direkt.
"""
from __future__ import annotations

import mimetypes
import os
from pathlib import Path

import httpx
import jwt
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import FileResponse, HTMLResponse

from .auth import current_admin, current_user
from .config import settings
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


# ---------- portalen själv (artefakten) som webbapp, för inbäddning i Lovable ----------
# Koden ligger i repot (motor/artifact). Dahls data och de privata delarna (Projektering, Prefab-kalkylen) ligger
# i motorns datakatalog och laddas upp av en admin (motor-data.zip) – de checkas aldrig in i detta publika repo. Sidorna serveras bara till inloggade användare: token kommer som ?t=<token> första gången och sparas
# sedan i en kaka för sökvägen, så att sidans egna anrop (data, iframes) följer med.
APP_CODE = Path(os.environ.get("MOTOR_APP_DIR", str(Path(__file__).resolve().parents[2] / "motor" / "artifact")))
# På Railway ligger datakatalogen på den beständiga volymen; annars försvinner uppladdningen vid varje driftsättning.
_VOLYM = os.environ.get("RAILWAY_VOLUME_MOUNT_PATH", "")
DATA_DIR = Path(os.environ.get("MOTOR_DATA_DIR") or (os.path.join(_VOLYM, "motor-data") if _VOLYM else "/data/motor-data"))
PRIVATE = ("data/", "projektering/", "prefab/")
COOKIE = "dahl_motor_app"
mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("text/javascript", ".js")


def _resolve_app_file(path: str):
    # Publik portalkod ligger i repot (APP_CODE = motor/artifact). Data och de privata delarna (Projektering, Prefab)
    # ligger i den admin-uppladdade DATA_DIR. En lokal kopia under motor/artifact (gitignorerad) används annars.
    if path.startswith("data/"):
        name = Path(path).name
        for c in (DATA_DIR / name, DATA_DIR / "app" / "data" / name, APP_CODE / "data" / name):
            if c.is_file():
                return c
        return None
    if path.startswith(("projektering/", "prefab/")):
        for c in (DATA_DIR / "app" / path, APP_CODE / path):
            if c.is_file():
                return c
        return None
    return APP_CODE / path


_GZ: dict = {}


def _gzip_lib(path: str, f: Path):
    """Packade bytes för ett stort bibliotek under lib/, beräknas en gång per fil och ändringstid."""
    if not path.startswith("lib/") or not path.endswith((".js", ".wasm")):
        return None
    st = f.stat()
    if st.st_size < 200_000:
        return None
    key = (str(f), st.st_mtime_ns)
    if key not in _GZ:
        import gzip
        _GZ.clear() if len(_GZ) > 16 else None
        _GZ[key] = gzip.compress(f.read_bytes(), compresslevel=6)
    return _GZ[key]


def _app_user(request: Request) -> str | None:
    tok = request.query_params.get("t") or request.cookies.get(COOKIE)
    if not tok:
        return None
    try:
        jwt.decode(tok, settings.secret_key, algorithms=["HS256"])
        return tok
    except jwt.PyJWTError:
        return None


@router.get("/app/{path:path}")
async def motor_app(path: str, request: Request):
    tok = _app_user(request)
    if not tok:
        return HTMLResponse("<!doctype html><meta charset=utf-8><body style='font:16px system-ui;padding:32px;color:#0b1b28'>"
                            "<h2>Logga in</h2><p>Dahl Kalkylportalen visas bara för inloggade användare.</p>", status_code=401)
    path = path or "index.html"
    if ".." in path.split("/"):
        raise HTTPException(400, "ogiltig sökväg")
    f = _resolve_app_file(path)
    if f is None or not f.is_file():
        raise HTTPException(404, "saknas: " + path)
    mime = mimetypes.guess_type(str(f))[0] or "application/octet-stream"
    gz = _gzip_lib(path, f) if "gzip" in request.headers.get("accept-encoding", "") else None
    if gz is not None:
        # 3D-biblioteken (three, web-ifc) är flera MB; packade blir de en åttondel och laddas på ett ögonblick
        resp = Response(content=gz, media_type=mimetypes.guess_type(str(f))[0] or "application/octet-stream",
                        headers={"Content-Encoding": "gzip", "Vary": "Accept-Encoding"})
    else:
        resp = FileResponse(f, media_type=mime)
    # Portalens egen kod ligger i toppnivån (index.html, app_core.js, fx.css, fx.js, mod_*.js) och ändras ofta:
    # den får aldrig cachas, annars ser användaren en gammal version. Tunga bibliotek under lib/ cachas en timme.
    # Kod ändras vid varje driftsättning och får aldrig cachas: en timme gammal theme.js
    # eller modul gör en ny version osynlig, och felet ser ut som att ändringen inte gjordes.
    # Bibliotek med version i namnet och tunga, oföränderliga data cachas däremot.
    kod = path.endswith((".html", ".js", ".css", ".mjs"))
    bibliotek = "/lib/" in path or path.startswith("lib/")
    resp.headers["Cache-Control"] = ("public, max-age=3600" if (bibliotek or not kod)
                                     else "no-cache")
    if request.query_params.get("t"):
        resp.set_cookie(COOKIE, tok, max_age=12 * 3600, path="/api/motor/app", secure=True, httponly=True, samesite="none")
        # CHIPS: kakan fungerar även i en iframe på Lovables domän
        resp.headers["set-cookie"] = resp.headers["set-cookie"] + "; Partitioned"
    return resp


@router.post("/admin/{path:path}")
async def motor_admin(path: str, request: Request, user: User = Depends(current_admin)):
    """Dahls datafiler till motorn (motor-data.zip) – bara admin."""
    return await _forward(f"admin/{path}", request)


@router.api_route("/{path:path}", methods=["GET", "POST"])
async def motor(path: str, request: Request, user: User = Depends(current_user)):
    if path.startswith("admin"):
        raise HTTPException(403, "Bara admin")
    return await _forward(path, request)
