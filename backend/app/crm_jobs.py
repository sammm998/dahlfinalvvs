"""Bakgrundsjobb för CRM: regler, påminnelser till kund och rensning, var 5:e minut.
Körs i en tråd i processen. Av med VVS_CRM_JOBS=0 (till exempel i tester eller om en extern schemaläggare tar över)."""
from __future__ import annotations

import logging
import os
import threading

from .crm_fas2 import reminder_for_unopened
from .crm_gdpr import purge_old_events
from .crm_service import run_fixed_rules
from .db import SessionLocal, _now

log = logging.getLogger("crm.jobs")
INTERVAL_S = 300


def run_once() -> dict:
    with SessionLocal() as db:
        rules = run_fixed_rules(db, _now())
        reminders = reminder_for_unopened(db, _now())
        db.commit()
    with SessionLocal() as db:
        purged = purge_old_events(db, _now())
    return {"regler": rules, "paminnelser": reminders, "rensat": purged}


def _loop(stop: threading.Event) -> None:
    while not stop.wait(INTERVAL_S):
        try:
            run_once()
        except Exception:                      # ett fel i ett jobb får inte stoppa nästa körning
            log.exception("CRM-jobb misslyckades")


_stop = threading.Event()


def start() -> bool:
    if os.environ.get("VVS_CRM_JOBS", "1") == "0":
        return False
    threading.Thread(target=_loop, args=(_stop,), daemon=True, name="crm-jobs").start()
    return True
