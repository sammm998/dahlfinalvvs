"""Vilka domäner webbläsaren får anropa API:et från.

Saknas en domän här blockerar webbläsaren anropet och användaren ser bara "Failed to fetch",
vilket ser ut som att servern är nere. Det hände när portalen publicerades på dahlai.se och
regeln bara kände till Lovables egna domäner.

Starlette matchar med fullmatch, så regeln är ankrad i båda ändar. Testet vaktar både att
rätt domäner släpps in och att uppslagsdomäner inte gör det.
"""
import os
import re
import tempfile

_TMP = tempfile.mkdtemp(prefix="cors-")
os.environ["VVS_DATABASE_URL"] = f"sqlite:///{_TMP}/c.db"
os.environ["VVS_STORAGE_ROOT"] = os.path.join(_TMP, "storage")
os.environ["VVS_SECRET_KEY"] = "test-secret-for-cors-only-0123456789abcdef"
os.environ.pop("VVS_CORS_ORIGIN_REGEX", None)

import pytest  # noqa: E402

from app.config import settings  # noqa: E402

RX = re.compile(settings.cors_origin_regex)


@pytest.mark.parametrize("origin", [
    "https://dahlai.se",
    "https://www.dahlai.se",
    "https://app.dahlai.se",
    "https://dahl-kalkyl-motor.lovable.app",
    "https://preview.lovableproject.com",
    "https://lovable.dev",
])
def test_slapps_in(origin):
    assert RX.fullmatch(origin), f"{origin} borde släppas in"


@pytest.mark.parametrize("origin", [
    "https://dahlai.se.angriparen.com",   # vår domän som prefix hos någon annan
    "https://notdahlai.se",               # liknande namn
    "https://dahlai.se.co",
    "http://dahlai.se",                   # okrypterat
    "https://lovable.app.angriparen.com",
    "https://example.com",
])
def test_nekas(origin):
    assert not RX.fullmatch(origin), f"{origin} borde nekas"


def test_starlette_anvander_fullmatch():
    """Regeln är skriven utan ankare och förlitar sig på att Starlette matchar hela strängen.

    Byter Starlette till match() skulle dahlai.se.angriparen.com plötsligt godkännas.
    """
    import inspect

    from starlette.middleware import cors
    assert "allow_origin_regex.fullmatch(origin)" in inspect.getsource(cors)
