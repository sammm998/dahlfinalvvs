"""Exempelförhandlingen för KAM, inlagd av tjänsten själv.

KAM-chefen på Dahl bad 2026-11-27 om att få underlaget förinlagt i en förhandling så att han kan
testa utan att ladda upp filerna själv. Vid uppstart hämtar tjänsten därför den delade mappen (samma filer som
exempelarbetsboken bygger på), en gång, och lägger den i en förhandling som alla inloggade ser.

Varken data eller länk ligger i källkoden (repot är publikt): länken står i miljövariabeln VVS_KAM_SEED_URL på
servern. Utan den görs ingenting. Rabattbrevet för "kund X" och kundens
prisfil hoppas över - exempelarbetsboken har kundens eget rabattbrev och totalerna ska stämma med Excel.
Ett nytt SEED_ID ger en ny exempelförhandling; samma id gör ingenting nästa gång.
"""
from __future__ import annotations

import os
import threading

SEED_ID = "2026-11-29-kam-exempel-mikael"
MARKER = "kam_seed"
SKIP = ["Rabattbrev kund X", "Dahlpris", "Artikelregister Test"]


def _run() -> None:
    from .db import KamNegotiation, ServiceSetting, SessionLocal, User
    from . import kam_negotiation as KN
    url = os.environ.get("VVS_KAM_SEED_URL")
    if not url:
        return
    with SessionLocal() as db:
        row = db.get(ServiceSetting, MARKER)
        val = (row.value or {}) if row else {}
        nid = val.get("neg") if val.get("v") == SEED_ID else None
        n = db.get(KamNegotiation, nid) if nid else None
        if n is not None and (n.job or {}).get("state") == "done":
            return                                                   # klart sedan tidigare
        if n is None:
            owner = (db.query(User).filter(User.role == "admin").order_by(User.created_at).first()
                     or db.query(User).order_by(User.created_at).first())
            if owner is None:
                return                                               # inga konton ännu: nästa uppstart
            n = KamNegotiation(name="Exempel – årlig prisförhandling (fiktiv data)", customer="Exempelkund (fiktiv data)",
                               kundnr="", valid_from="", created_by=owner.id,
                               settings={"shared": True, "seed": SEED_ID}, job={})
            KN._log(n, None, "Exempelförhandling inlagd av tjänsten med underlaget från KAM-chefens delade mapp")
            db.add(n)
            db.flush()
            value = {"v": SEED_ID, "neg": n.id}
            if row is None:
                db.add(ServiceSetting(key=MARKER, value=value, note="Exempelförhandling för KAM (fiktiv data)"))
            else:
                row.value = value
            db.commit()
        nid = n.id
    print(f"[kam] exempelförhandlingen {nid}: hämtar underlaget", flush=True)
    KN.import_url(nid, url, SKIP, "tjänsten")
    with SessionLocal() as db:
        n = db.get(KamNegotiation, nid)
        print(f"[kam] exempelförhandlingen {nid}: {(n.job or {}).get('state')} - {(n.job or {}).get('step')}", flush=True)


def start() -> None:
    """Körs i bakgrunden vid uppstart; avbrutna inläsningar markeras först."""
    def go():
        try:
            from .kam_negotiation import mark_interrupted
            fixed = mark_interrupted()
            if fixed:
                print(f"[kam] {fixed} avbrutna inläsningar markerade", flush=True)
            if os.environ.get("VVS_KAM_SEED", "1") != "0":
                _run()
        except Exception as e:                                       # noqa: BLE001 - tjänsten går ändå
            print(f"[kam] exempelförhandlingen kunde inte läggas in: {type(e).__name__}: {e}", flush=True)
    threading.Thread(target=go, name="kam-seed", daemon=True).start()
