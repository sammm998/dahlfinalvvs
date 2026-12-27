"""Återställ administratörsåtkomsten när ingen kan logga in som administratör.

Sätt VVS_ADMIN_RECOVER_EMAIL till e-postadressen på ett konto som redan finns. Vid nästa uppstart blir det kontot
administratör, en gång per adress: ett märke i service_settings gör att en senare nedgradering inte görs om.
Inget lösenord passerar här. Kontots ägare loggar in med sitt eget lösenord, eller registrerar kontot först, och
variabeln tas bort efteråt.
"""
from __future__ import annotations

import os

from .db import ServiceSetting, SessionLocal, User


def run() -> str | None:
    email = (os.environ.get("VVS_ADMIN_RECOVER_EMAIL") or "").strip().lower()
    if not email:
        return None
    with SessionLocal() as db:
        key = "admin_recover:" + email
        if db.get(ServiceSetting, key):
            return "redan gjort"
        u = db.query(User).filter(User.email == email).first()
        if u is None:
            print("[admin] VVS_ADMIN_RECOVER_EMAIL: kontot finns inte än; registrera det och starta om", flush=True)
            return "saknas"
        u.role = "admin"
        db.add(ServiceSetting(key=key, value={"email": email}, note="Administratörsåtkomst återställd vid uppstart"))
        db.commit()
        print("[admin] kontot från VVS_ADMIN_RECOVER_EMAIL är nu administratör", flush=True)
        return "klar"


# --------------------------------------------------------------------------- engångsåterställning av lösenord
# Sätt VVS_PASSWORD_RESET_EMAIL till adressen på ett konto som finns. Vid uppstart skapas en länk som gäller en
# gång och i en timme; den skrivs bara i driftloggen, som enbart projektets medlemmar på Railway kan läsa. Kontots
# ägare öppnar länken och väljer själv ett nytt lösenord. Inget lösenord ligger i någon variabel eller logg, och
# servern sparar bara en hash av länkens nyckel. Ta bort variabeln efteråt.
import datetime as _dt
import hashlib as _hl
import html as _html
import secrets as _secrets

from fastapi import APIRouter, Form
from fastapi.responses import HTMLResponse

router = APIRouter(tags=["losenord"])
RESET_NYCKEL = "password_reset"
GILTIG_MINUTER = 60


def _h(token: str) -> str:
    return _hl.sha256(token.encode()).hexdigest()


def skapa_aterstallning() -> str | None:
    email = (os.environ.get("VVS_PASSWORD_RESET_EMAIL") or "").strip().lower()
    if not email:
        return None
    with SessionLocal() as db:
        u = db.query(User).filter(User.email == email).first()
        if u is None:
            print("[lösenord] VVS_PASSWORD_RESET_EMAIL: kontot finns inte", flush=True)
            return None
        token = _secrets.token_urlsafe(32)
        slut = _dt.datetime.now(_dt.timezone.utc) + _dt.timedelta(minutes=GILTIG_MINUTER)
        varde = {"user_id": u.id, "hash": _h(token), "giltig_till": slut.isoformat()}
        row = db.get(ServiceSetting, RESET_NYCKEL)
        if row is None:
            db.add(ServiceSetting(key=RESET_NYCKEL, value=varde, note="Engångslänk för nytt lösenord"))
        else:
            row.value = varde
        db.commit()
    doman = os.environ.get("RAILWAY_PUBLIC_DOMAIN", "")
    bas = f"https://{doman}" if doman else ""
    print(f"[lösenord] engångslänk för {email}, gäller i {GILTIG_MINUTER} min: "
          f"{bas}/api/auth/nytt-losenord?nyckel={token}", flush=True)
    return token


def _giltig(db, nyckel: str):
    row = db.get(ServiceSetting, RESET_NYCKEL)
    v = (row.value or {}) if row else {}
    if not nyckel or not v.get("hash") or not _secrets.compare_digest(v["hash"], _h(nyckel)):
        return None, row
    try:
        if _dt.datetime.fromisoformat(v["giltig_till"]) < _dt.datetime.now(_dt.timezone.utc):
            return None, row
    except (KeyError, ValueError):
        return None, row
    return db.get(User, v.get("user_id")), row


_SIDA = """<!doctype html><html lang="sv"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Nytt lösenord</title><body style="font-family:system-ui;max-width:420px;margin:60px auto;padding:0 16px">
<h2>Nytt lösenord</h2>{inne}</body></html>"""


@router.get("/api/auth/nytt-losenord", response_class=HTMLResponse)
def sida(nyckel: str = ""):
    with SessionLocal() as db:
        u, _ = _giltig(db, nyckel)
    if u is None:
        return HTMLResponse(_SIDA.format(inne="<p>Länken är ogiltig, redan använd eller har gått ut.</p>"), 410)
    return HTMLResponse(_SIDA.format(inne=f"""<p>Konto: <b>{_html.escape(u.email)}</b></p>
<form method="post"><input type="hidden" name="nyckel" value="{_html.escape(nyckel)}">
<p><label>Nytt lösenord (minst 12 tecken)<br><input type="password" name="losenord" minlength="12" required style="width:100%;padding:8px"></label></p>
<p><label>Samma igen<br><input type="password" name="igen" minlength="12" required style="width:100%;padding:8px"></label></p>
<button style="padding:8px 16px">Spara</button></form>"""))


@router.post("/api/auth/nytt-losenord", response_class=HTMLResponse)
def spara(nyckel: str = Form(""), losenord: str = Form(""), igen: str = Form("")):
    from .auth import hash_password
    if len(losenord) < 12 or losenord != igen:
        return HTMLResponse(_SIDA.format(inne="<p>Lösenorden måste vara lika och minst 12 tecken. Gå tillbaka och försök igen.</p>"), 400)
    with SessionLocal() as db:
        u, row = _giltig(db, nyckel)
        if u is None:
            return HTMLResponse(_SIDA.format(inne="<p>Länken är ogiltig, redan använd eller har gått ut.</p>"), 410)
        u.password_hash = hash_password(losenord)
        db.delete(row)            # engångs: nyckeln kan inte användas igen
        db.commit()
        print(f"[lösenord] nytt lösenord satt för {u.email}; länken är förbrukad", flush=True)
    return HTMLResponse(_SIDA.format(inne='<p>Klart. <a href="/">Logga in</a> med ditt nya lösenord.</p>'))
