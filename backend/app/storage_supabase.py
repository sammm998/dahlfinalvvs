"""Filer i Supabase Storage i stället för på serverns disk.

Varför: databasen ligger på samma disk som underlagen. Stora IFC-filer fyller disken, och när den är
full kan databasen inte skriva. Med Supabase går filen direkt från webbläsaren till lagringen och rör
aldrig serverns disk.

Tjänstenyckeln stannar på servern. Webbläsaren får bara en signerad adress som gäller en enda fil och
går ut av sig själv. Är inget konfigurerat är modulen avstängd och den gamla disklagringen används.
"""
from __future__ import annotations

import re

import httpx
from fastapi import HTTPException

from .config import settings

TIMEOUT = 30.0


def enabled() -> bool:
    return bool(settings.supabase_url and settings.supabase_service_key)


def _base() -> str:
    return settings.supabase_url.rstrip("/") + "/storage/v1"


def _headers() -> dict:
    nyckel = settings.supabase_service_key
    return {"Authorization": f"Bearer {nyckel}", "apikey": nyckel}


def safe_path(upload_id: str, filename: str) -> str:
    """Sökvägen i hinken. Filnamnet rensas: bara det som är ofarligt i en URL behålls, och
    uppladdningens id först gör varje sökväg unik även vid samma filnamn."""
    rent = re.sub(r"[^A-Za-z0-9._-]+", "-", filename).strip("-.") or "fil"
    return f"{upload_id}/{rent[:180]}"


def _fel(r: httpx.Response, vad: str) -> None:
    text = (r.text or "")[:300]
    raise HTTPException(status_code=502, detail=f"Supabase kunde inte {vad} ({r.status_code}). {text}")


def signed_upload(path: str) -> dict:
    """En adress webbläsaren får lägga filen på. Gäller bara den här sökvägen och går ut av sig själv."""
    url = f"{_base()}/object/upload/sign/{settings.supabase_bucket}/{path}"
    with httpx.Client(timeout=TIMEOUT) as c:
        r = c.post(url, headers=_headers(), json={})
    if r.status_code >= 400:
        _fel(r, "skapa en uppladdningsadress")
    data = r.json()
    rel = data.get("url") or ""
    return {"url": _base() + (rel if rel.startswith("/") else "/" + rel), "path": path}


def signed_download(path: str, seconds: int = 3600) -> str:
    url = f"{_base()}/object/sign/{settings.supabase_bucket}/{path}"
    with httpx.Client(timeout=TIMEOUT) as c:
        r = c.post(url, headers=_headers(), json={"expiresIn": seconds})
    if r.status_code >= 400:
        _fel(r, "skapa en nedladdningslänk")
    rel = r.json().get("signedURL") or ""
    return _base() + (rel if rel.startswith("/") else "/" + rel)


def head(path: str) -> int | None:
    """Filens storlek i lagringen, eller None om den inte finns. Används för att bekräfta att
    webbläsarens uppladdning verkligen kom fram innan den bokförs som klar."""
    url = f"{_base()}/object/info/{settings.supabase_bucket}/{path}"
    with httpx.Client(timeout=TIMEOUT) as c:
        r = c.get(url, headers=_headers())
    if r.status_code == 404:
        return None
    if r.status_code >= 400:
        _fel(r, "läsa filens uppgifter")
    try:
        return int(r.json().get("size") or 0)
    except (ValueError, TypeError):
        return None


def remove(path: str) -> None:
    url = f"{_base()}/object/{settings.supabase_bucket}/{path}"
    with httpx.Client(timeout=TIMEOUT) as c:
        r = c.request("DELETE", url, headers=_headers())
    if r.status_code >= 400 and r.status_code != 404:
        _fel(r, "ta bort filen")
