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
