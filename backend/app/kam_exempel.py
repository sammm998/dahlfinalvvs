"""KAM: exempelförhandlingen. En prisförhandling med påhittat underlag, så att Justeringsvyn, Varukorgsanalysen och
kundpresentationen går att se utan egna filer.

  GET    /api/kam/exempel     finns exemplet för mig?
  POST   /api/kam/exempel     lägger in det (en gång per användare) och ger förhandlingens id
  DELETE /api/kam/exempel     tar bort det

Allt underlag tas fram här i koden och är påhittat: kalkylgrupper, artiklar, priser, rabattbrev, bonus, stöttningar,
varukorgar, segment och leverantörernas prisförändringar. Inget läses ur prisfiler eller kunddata. Samma räkning
som för en riktig förhandling (vvs_engine.kam_pricing) körs på det, så att siffrorna hänger ihop.
"""
from __future__ import annotations

import random
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from vvs_engine import kam_pricing as KP

from . import kam_negotiation as KN
from .auth import current_user
from .db import KamNegotiation, User, get_db
from .storage import storage

router = APIRouter(tags=["kam"])

NAMN = "Exempelförhandling (påhittad)"
KUND = "Exempel Rör & Värme AB"

# Produktområde (2 tecken) -> kategori (4) -> kalkylgrupper (6), med påhittade namn
OMRADEN: list[tuple[str, str, list[tuple[str, str, list[tuple[str, str]]]]]] = [
    ("XR", "Rör och rördelar (exempel)", [
        ("XR10", "Kopparrör", [("XR1010", "Kopparrör raka längder"), ("XR1020", "Kopparrör på rulle")]),
        ("XR20", "Pressystem", [("XR2010", "Pressrör flerskikt"), ("XR2020", "Pressdelar")]),
        ("XR30", "Avloppsrör", [("XR3010", "PP-rör inomhus"), ("XR3020", "PVC-rör mark")]),
    ]),
    ("XV", "Värme (exempel)", [
        ("XV10", "Radiatorer", [("XV1010", "Panelradiatorer"), ("XV1020", "Konvektorer")]),
        ("XV20", "Ventiler", [("XV2010", "Termostatventiler"), ("XV2020", "Injusteringsventiler")]),
    ]),
    ("XS", "Sanitet (exempel)", [
        ("XS10", "Porslin", [("XS1010", "WC-stolar"), ("XS1020", "Tvättställ")]),
        ("XS20", "Blandare", [("XS2010", "Tvättställsblandare"), ("XS2020", "Duschblandare")]),
    ]),
]
LEVERANTORER = ["Exempelleverantör A", "Exempelleverantör B", "Exempelleverantör C", "Exempelleverantör D"]
# Rabatt NY som säljaren redan har lagt: några grupper upp, några ned, så att justeringsvyn har något att visa
JUSTERAT = {"XR2010": 1.5, "XV1010": -2.0, "XS2010": 1.0}
KOMMENTARER = {"XR2010": "Kunden köper mer pressrör i år, vi möter med en halv procentenhet extra.",
               "XV1010": "Inpriset för radiatorer går upp; rabatten sänks så att marginalen hålls."}


def underlag(seed: int = 4075) -> dict[str, Any]:
    """Det påhittade underlaget i samma form som inläsningen av arbetsboken ger. Samma frö ger samma underlag."""
    rnd = random.Random(seed)
    inp = KP.empty_inputs()
    names, hier, rab = inp["group_names"], inp["hierarchy"], inp["rabattbrev"]
    kund, riks, korg3 = inp["baskets"]["kund"], inp["baskets"]["riks"], inp["baskets"]["korg3"]
    seg: dict[str, dict[str, Any]] = {}
    nr = 900000
    for omr, omr_name, kats in OMRADEN:
        names[omr] = omr_name
        for kat, kat_name, kgs in kats:
            names[kat] = kat_name
            for kg, kg_name in kgs:
                names[kg] = kg_name
                hier[kg] = {"omr_name": omr_name, "kat_name": kat_name, "affomr": omr_name.split(" (")[0], "forhomr": "Exempel"}
                rab[kg] = float(rnd.choice([28, 30, 32, 35, 38, 40, 42, 45]))
                lev = rnd.choice(LEVERANTORER)
                hojning = rnd.choice([0.02, 0.03, 0.035, 0.04, 0.05, 0.06])
                for i in range(rnd.randint(6, 11)):
                    nr += 1
                    art = f"EX{nr}"
                    brutto = round(rnd.uniform(40, 4200), 2)
                    pg_nu = round(brutto * rnd.uniform(0.42, 0.55), 2)
                    inp["articles"][art] = {
                        "namn": f"{kg_name} {i + 1} (exempel)", "kg_nu": kg, "kg_ny": kg, "levnr": f"L{LEVERANTORER.index(lev) + 1}",
                        "levnamn": lev, "anskaffn": "", "pg_nu": pg_nu, "pg_ny": round(pg_nu * (1 + hojning + rnd.uniform(-0.01, 0.01)), 2),
                        "brutto_nu": brutto, "brutto_ny": round(brutto * (1 + hojning), 2), "priced": True,
                    }
                    q = rnd.choice([0, 2, 5, 10, 24, 40, 60, 120, 300])
                    if q:
                        kund[art] = float(q)
                    riks[art] = float(rnd.choice([20, 60, 150, 400, 900, 1500]))
                    if rnd.random() < 0.6:
                        korg3[art] = float(rnd.choice([10, 30, 80, 200]))
                    seg[art] = {"netto": round(brutto * 0.6 * riks[art], 2), "brv": round(rnd.uniform(0.12, 0.28), 4), "antal": riks[art]}
    # en artikel byter kalkylgrupp, en har kundunikt nettopris och en kundunikt bruttopris
    flytt = next(a for a, v in inp["articles"].items() if v["kg_nu"] == "XR1020")
    inp["articles"][flytt]["kg_ny"] = "XR1010"
    netto = next(a for a, v in inp["articles"].items() if v["kg_nu"] == "XS1010" and a in kund)
    b = inp["articles"][netto]["brutto_nu"]
    inp["kund_netto"][netto] = (round(b * 0.55, 2), round(b * 0.57, 2))
    bp = next(a for a, v in inp["articles"].items() if v["kg_nu"] == "XV2010" and a in kund)
    b = inp["articles"][bp]["brutto_nu"]
    inp["kund_bp"][bp] = (round(b * 0.95, 2), round(b * 0.97, 2))
    for k in ("nu", "ny"):
        inp["bonus"][k] = {"scenarios": {"Scenario 1": 0.02, "Scenario 2": 0.035}, "map": {"XS": "Scenario 2"}}
    inp["support"] = [{"key": "XV1010", "now": 0.04, "new": 0.05}, {"key": "L2", "now": 0.02, "new": 0.02}]
    inp["monthly"] = {"XR1010": "Månadspris"}
    inp["segments"] = {"Segment installatörer (exempel)": seg}
    inp["supplier_info"] = [
        {"leverantor": "Exempelleverantör A", "change": 0.04, "volym": "Hela sortimentet", "kommentar": "Höjning från februari (påhittad)."},
        {"leverantor": "Exempelleverantör B", "change": 0.055, "volym": "Radiatorer", "kommentar": "Stål och frakt (påhittad)."},
        {"leverantor": "Exempelleverantör C", "change": 0.03, "volym": "Pressystem", "kommentar": "Oförändrat sortiment (påhittad)."},
        {"leverantor": "Exempelleverantör D", "change": 0.02, "volym": "Sanitet", "kommentar": "Ny prislista i mars (påhittad)."},
    ]
    return inp


def _mitt(db: Session, user: User) -> KamNegotiation | None:
    for n in db.query(KamNegotiation).filter(KamNegotiation.created_by == user.id, KamNegotiation.name == NAMN).all():
        if (n.settings or {}).get("exempel"):
            return n
    return None


@router.get("/api/kam/exempel")
def status(user: User = Depends(current_user), db: Session = Depends(get_db)):
    n = _mitt(db, user)
    return {"finns": n is not None, "id": n.id if n else None}


@router.post("/api/kam/exempel")
def skapa(user: User = Depends(current_user), db: Session = Depends(get_db)):
    n = _mitt(db, user)
    if n is not None and storage.exists(KN._key(n.id, "groups")):
        return {"id": n.id, "redan": True}
    if n is None:
        n = KamNegotiation(name=NAMN, customer=KUND, kundnr="", valid_from="", created_by=user.id,
                           settings={"exempel": True}, job={})
        KN._log(n, user, "Exempelförhandlingen skapad")
        db.add(n)
        db.flush()
    inp = underlag()
    sparas = {**inp, **{k: {a: list(v) for a, v in inp[k].items()} for k in ("kund_bp", "kund_netto")}}
    KN._save(n.id, "inputs", sparas)
    st = KN._recompute(n.id, inp)
    rab = inp["rabattbrev"]
    n.adjustments = {kg: round(rab[kg] + d, 3) for kg, d in JUSTERAT.items()}
    n.comments = dict(KOMMENTARER)
    n.files = [{"name": "Påhittat underlag (exempel)", "by": "tjänsten", "at": KN._now().isoformat(),
                "kinds": ["nya_priser", "rabattbrev", "antal_salda", "bonus", "stottningar", "kundunika",
                          "forsaljningsvillkor", "artikeldata", "segment", "leverantorsinfo"]}]
    n.job = {"state": "done", "at": KN._now().isoformat(), "step": "Klart", "unknown": [],
             "articles": st.get("computed_articles"), "groups": st.get("groups")}
    KN._log(n, user, "Påhittat underlag inläst")
    db.commit()
    return {"id": n.id, "redan": False}


@router.delete("/api/kam/exempel")
def ta_bort(user: User = Depends(current_user), db: Session = Depends(get_db)):
    n = _mitt(db, user)
    if n is None:
        return {"ok": True, "fanns": False}
    if n.status in ("attest", "godkand"):
        raise HTTPException(409, "Exemplet väntar på eller har attest; avslå det först")
    storage.delete_prefix(f"kam/neg/{n.id}/")
    db.delete(n)
    db.commit()
    return {"ok": True, "fanns": True}
