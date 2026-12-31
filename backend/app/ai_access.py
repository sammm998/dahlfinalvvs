"""AI-behörighet per användare: vilka AI-moduler var och en får använda.

AI-modulerna släpps på för den som är betrodd och har gått utbildningen, en modul i taget. Tre moduler:

* **beskrivning** - AI-kontrollen och AI-förslagen på tekniska beskrivningar.
* **ritning** - AI i ritningsanalysen och snabbmängdningen (tilldelning, kompletteringsfrågor, förslag).
* **agent** - agenten, chatten och röstassistenten.

Vem som får vad:

* En administratör får alltid alla moduler.
* En användare med en egen lista (`users.ai_moduler`) får precis den listan.
* En användare utan egen lista följer tjänstens grundregel. Grundregeln är att alla har AI, som tjänsten alltid
  fungerat. En administratör kan slå om den till att AI kräver behörighet, och sedan släppa på modul för modul.

Spärren sitter på två ställen. Varje AI-ingång frågar efter sin modul och svarar 403 med vem som kan slå på den.
Därtill frågar mätaren (api_budget.blocked) före varje anrop till en språkmodell, så att en ingång som glömt att
fråga ändå inte når modellen för någon som saknar behörighet.
"""
from __future__ import annotations

from contextvars import ContextVar
from typing import Any

from fastapi import HTTPException

MODULER: dict[str, str] = {
    "beskrivning": "AI på tekniska beskrivningar",
    "ritning": "AI i ritningsanalysen och snabbmängdningen",
    "agent": "Agenten och chatten",
}
SETTING = "ai_behorighet"

# modulen som anropet just nu gäller; sätts av ingången så att mätaren vet vilken behörighet som krävs
MODUL: ContextVar[str | None] = ContextVar("ai_modul", default=None)


def kraver_behorighet(db) -> bool:
    """Tjänstens grundregel: True när AI bara är påslagen för den som fått behörighet."""
    from .db import ServiceSetting
    row = db.get(ServiceSetting, SETTING)
    v = (row.value or {}).get("v") if row is not None and isinstance(row.value, dict) else None
    return bool((v or {}).get("kraver_behorighet", False))


def satt_grundregel(db, kraver: bool, user_id: str | None = None) -> bool:
    from .db import ServiceSetting
    row = db.get(ServiceSetting, SETTING)
    if row is None:
        row = ServiceSetting(key=SETTING, value={"v": {"kraver_behorighet": bool(kraver)}})
        db.add(row)
    else:
        row.value = {"v": {"kraver_behorighet": bool(kraver)}}
    if hasattr(row, "updated_by") and user_id:
        row.updated_by = user_id
    db.commit()
    return bool(kraver)


def moduler(db, user) -> list[str]:
    """Modulerna användaren får använda, i fast ordning."""
    if user is None:
        return []
    if (user.role or "") == "admin":
        return list(MODULER)
    egna = getattr(user, "ai_moduler", None)
    if isinstance(egna, list):
        return [m for m in MODULER if m in egna]
    return [] if kraver_behorighet(db) else list(MODULER)


def beskrivning(db, user) -> dict[str, Any]:
    """Det gränssnittet visar: vilka moduler som är påslagna och varför."""
    egna = getattr(user, "ai_moduler", None)
    return {"moduler": moduler(db, user),
            "kalla": "administratör" if (user.role or "") == "admin"
            else "egen behörighet" if isinstance(egna, list) else "tjänstens grundregel"}


def _nekad(modul: str) -> str:
    return (f"{MODULER.get(modul, 'AI')} är inte påslagen för ditt konto. "
            "En administratör slår på den under Administration, Konton och användare.")


def require(db, user, modul: str) -> None:
    """För en AI-ingång: 403 när användaren saknar modulen. Sätter modulen för mätarens kontroll."""
    MODUL.set(modul)
    if modul not in moduler(db, user):
        raise HTTPException(403, _nekad(modul))


def blocked(db, uid: str | None, modul: str | None) -> str | None:
    """Mätarens kontroll: varför användaren `uid` inte får anropa en modell nu, eller None. Utan användare
    (tjänstens egna processer) och utan känd modul räcker det att användaren har någon modul alls."""
    if not uid:
        return None
    from .db import User
    u = db.get(User, uid)
    if u is None:
        return None
    har = moduler(db, u)
    if modul:
        return None if modul in har else _nekad(modul)
    return None if har else _nekad("")
