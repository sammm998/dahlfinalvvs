"""Exempelritningen: ett påhittat hus att prova läsning, mängdning och CAD på utan egna filer.

Ritningen byggs här, i kod, så att den alltid är densamma och aldrig innehåller något från ett riktigt projekt:
ett plan med väggar, värmeledningar (framledning och retur) med beteckning och ledare, radiatorer, en skalstock och en
namnruta. Den är en vektor-PDF, som en ritning ur ett CAD-program, så att den läses och mäts på samma sätt som en
inlämnad handling.

`POST /api/exempel/ritning` lägger upp exempelprojektet för den inloggade (eller ger tillbaka det som redan
finns): projektet, ritningen, en läsning av ritningen och ett CAD-blad med ritningen som redigerbara linjer.
Läsningen av exemplet kostar inga credits. `DELETE` tar bort exemplet.
"""
from __future__ import annotations

import hashlib
import io

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from .auth import current_user
from .db import AnalysisJob, Drawing, Project, User, get_db

router = APIRouter(prefix="/api/exempel", tags=["exempel"])

PROJEKT_NAMN = "Exempelprojekt (påhittat)"
FILNAMN = "Exempelritning-VS-plan.pdf"
BESKRIVNING = "Påhittat hus för att prova läsning, mängdning och CAD. Kan tas bort när som helst."

# Ritningen i punkter (A3 liggande) och skalan 1:50: en meter är 56,69 punkter på papperet.
W, H = 1191.0, 842.0
M = 72.0 / 25.4 * 1000.0 / 50.0
PIPE, WRITE, WALL = 1.44, 0.72, 2.6

# Ledningarna: beteckning, färg, sträckan i meter (x, y från planets nedre vänstra hörn) och var beteckningen
# står: (punkt på röret i meter, åt vilket håll ledaren går). Ledarna korsar inga andra rör.
# Pennan är svart, som i de flesta ritningar ur CAD: läsningen tar färgade pennor för symboler. Huvudledningarna
# är delade vid sina T-rör, som en ritning ur CAD, och framledning och retur ligger så långt isär att de inte
# läses som ett rör ritat med två kanter.
SVART = (0, 0, 0)
LEDNINGAR = [
    ("VS1-S13-22", SVART, [(1.0, 8.5), (7.0, 8.5), (12.5, 8.5), (16.0, 8.5)], [((3.0, 8.5), "upp"), ((10.0, 8.5), "upp")]),
    ("VS2-S13-22", SVART, [(1.0, 7.0), (7.7, 7.0), (13.2, 7.0), (16.0, 7.0)], [((3.5, 7.0), "ned"), ((10.5, 7.0), "ned")]),
    ("VS1-S13-15", SVART, [(7.0, 8.5), (7.0, 3.6)], [((7.0, 5.0), "vanster")]),
    ("VS2-S13-15", SVART, [(7.7, 7.0), (7.7, 3.6)], [((7.7, 4.4), "hoger")]),
    ("VS1-S13-18", SVART, [(12.5, 8.5), (12.5, 2.2), (16.0, 2.2)], [((12.5, 5.0), "hoger")]),
    ("VS2-S13-18", SVART, [(13.2, 7.0), (13.2, 2.9), (16.0, 2.9)], [((14.8, 2.9), "upp")]),
]
# Radiatorerna: mitt (m) och bredd (m), ritade som rektanglar längs ytterväggen.
RADIATORER = [((3.0, 9.4), 1.2), ((9.0, 9.4), 1.0), ((14.0, 9.4), 1.4), ((15.0, 1.6), 1.0)]


def _p(x_m: float, y_m: float) -> tuple[float, float]:
    """Meter i planet till punkter på bladet (planets origo nere till vänster, med marginal)."""
    return 90.0 + x_m * M, H - 150.0 - y_m * M


def bygg_pdf() -> bytes:
    """Exempelritningen som PDF-bytes. Samma bytes varje gång (inga datum eller slumptal)."""
    import pymupdf
    doc = pymupdf.open()
    doc.set_metadata({"title": "Exempelritning – påhittat hus", "author": "", "subject": "Exempel",
                      "creator": "Exempelritning", "producer": "Exempelritning", "creationDate": "", "modDate": ""})
    page = doc.new_page(width=W, height=H)
    # ytterväggar och några innerväggar
    ytter = [(0.0, 0.0), (17.0, 0.0), (17.0, 10.0), (0.0, 10.0), (0.0, 0.0)]
    for a, b in zip(ytter, ytter[1:]):
        page.draw_line(_p(*a), _p(*b), width=WALL, color=(0.25, 0.25, 0.25))
    for a, b in (((5.0, 0.0), (5.0, 6.0)), ((5.0, 6.0), (11.5, 6.0)), ((11.5, 0.0), (11.5, 10.0))):
        page.draw_line(_p(*a), _p(*b), width=WALL * 0.6, color=(0.4, 0.4, 0.4))
    for (x, y), namn in (((1.5, 4.5), "Vardagsrum"), ((8.6, 5.2), "Kök"), ((13.6, 5.0), "Sovrum"), ((5.6, 0.6), "Tekniskt utrymme")):
        page.insert_text(_p(x, y), namn, fontsize=9, fontname="helv", color=(0.35, 0.35, 0.35))
    # ledningarna, var och en med sin beteckning på en ledare som pekar på röret
    for namn, farg, pts, etiketter in LEDNINGAR:
        for a, b in zip(pts, pts[1:]):
            page.draw_line(_p(*a), _p(*b), width=PIPE, color=farg)
        for (mx, my), hall in etiketter:
            tx, ty = _p(mx, my)
            lx, ly = {"upp": (tx + 16.0, ty - 30.0), "ned": (tx + 16.0, ty + 36.0),
                      "vanster": (tx - 110.0, ty - 22.0), "hoger": (tx + 30.0, ty - 22.0)}[hall]
            page.insert_text((lx, ly), namn, fontsize=9, fontname="helv", color=(0, 0, 0))
            page.draw_line((lx, ly + 3), (lx + 74, ly + 3), width=WRITE, color=(0, 0, 0))
            fot = (lx + 74, ly + 3) if hall == "vanster" else (lx, ly + 3)
            page.draw_line(fot, (tx, ty), width=WRITE, color=(0, 0, 0))
    # radiatorer
    for (cx, cy), bredd in RADIATORER:
        x0, y0 = _p(cx - bredd / 2, cy + 0.15)
        x1, y1 = _p(cx + bredd / 2, cy - 0.15)
        page.draw_rect(pymupdf.Rect(x0, y0, x1, y1), width=0.9, color=(0.1, 0.1, 0.1))
    # skalstock 0–5 m och skalan i text
    sx, sy = 90.0, H - 70.0
    page.insert_text((sx, sy - 12), "SKALA 1:50 (A3)", fontsize=10, fontname="helv")
    for i in range(6):
        page.insert_text((sx + 200 + i * M, sy - 12), str(i), fontsize=8, fontname="helv")
    page.draw_line((sx + 202, sy - 6), (sx + 202 + 5 * M, sy - 6), width=1.0, color=(0, 0, 0))
    # namnruta
    rx, ry = W - 380.0, H - 110.0
    page.draw_rect(pymupdf.Rect(rx, ry, W - 30.0, H - 30.0), width=0.8, color=(0, 0, 0))
    for j, rad in enumerate(("Exempelritning – påhittat hus", "VS-plan, värme (VS1 framledning, VS2 retur)",
                             "Ritningen är påhittad och hör inte till något projekt", "Skala 1:50 · A3")):
        page.insert_text((rx + 10, ry + 18 + j * 15), rad, fontsize=10 if j == 0 else 8, fontname="helv")
    out = doc.tobytes(garbage=3, deflate=True, no_new_id=True)
    doc.close()
    return out


def _exempelprojekt(db: Session, user: User) -> Project | None:
    return (db.query(Project).filter(Project.owner_id == user.id, Project.name == PROJEKT_NAMN)
            .order_by(Project.created_at).first())


def _cad_blad(db: Session, user: User, p: Project, pdf: bytes):
    """CAD-bladet: ritningen som redigerbara linjer och text, med lager per färg (som PDF-importen i CAD)."""
    import re

    from . import cad_import
    from .cad import _clean
    from .db import CadSheet
    s = db.query(CadSheet).filter(CadSheet.project_id == p.id, CadSheet.user_id == user.id).first()
    if s is not None:
        return s
    r = cad_import.from_pdf(pdf, page=0, scale_ratio=50.0)
    lid = lambda n: "l_imp_" + re.sub(r"[^A-Za-z0-9_-]", "_", str(n))[:24]      # noqa: E731
    farger = r.get("layer_colors") or {}
    layers = [{"id": lid(n), "name": str(n), "color": farger.get(n, "#5f6b7a"), "visible": True, "locked": False,
               "width": 0.25} for n in r.get("layers") or []]
    ents = [{**e, "layer": lid(e.get("layer"))} for e in r["entities"]]
    s = CadSheet(project_id=p.id, user_id=user.id, name="Exempelritning i CAD", paper="A3",
                 width_mm=420.0, height_mm=297.0, scale_ratio=50, content=_clean({"layers": layers, "entities": ents}))
    db.add(s)
    db.flush()
    return s


@router.post("/ritning")
def lagg_upp(user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    """Exempelprojektet med ritning, läsning och CAD-blad. Finns det redan ges det tillbaka; saknas någon del
    (till exempel om läsningen tagits bort) läggs den delen upp igen."""
    from . import jobs
    from .storage import storage
    from . import main as m
    p = _exempelprojekt(db, user)
    if p is None:
        p = Project(owner_id=user.id, name=PROJEKT_NAMN, description=BESKRIVNING)
        db.add(p)
        db.flush()
    pdf = bygg_pdf()
    digest = hashlib.sha256(pdf).hexdigest()
    d = db.query(Drawing).filter(Drawing.project_id == p.id, Drawing.filename == FILNAMN).first()
    if d is None:
        d = Drawing(project_id=p.id, filename=FILNAMN, storage_key="", sha256=digest, size_bytes=len(pdf),
                    n_pages=1, discipline="")
        db.add(d)
        db.flush()
        key = f"drawings/{d.id}/{d.filename}"
        storage.put(key, io.BytesIO(pdf))
        d.storage_key = key
    job = (db.query(AnalysisJob).filter(AnalysisJob.drawing_id == d.id, AnalysisJob.status != "FAILED")
           .order_by(AnalysisJob.created_at.desc()).first())
    ny_lasning = job is None
    if ny_lasning:
        from vvs_engine import disciplines as disc

        from . import ai_models
        job = AnalysisJob(drawing_id=d.id, status="QUEUED", stage="QUEUED", progress=0.0,
                          discipline=disc.normalize(d.discipline or p.discipline),
                          summary={"given_scale": None, "assignment_mode": "combined", "source_style": "auto",
                                   "ai_model": ai_models.NONE, "exempel": True})
        db.add(job)
        db.flush()
    try:
        blad = _cad_blad(db, user, p, pdf)
    except Exception:                                   # noqa: BLE001 - CAD-bladet är en extra, inte en förutsättning
        blad = None
    db.commit()
    if ny_lasning:
        jobs.submit(job.id)
    return {"project_id": p.id, "drawing_id": d.id, "job_id": job.id, "job_status": job.status,
            "cad_sheet_id": blad.id if blad is not None else None, "ny": ny_lasning,
            "project": m._proj_out(p)}


@router.get("/ritning")
def status(user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    p = _exempelprojekt(db, user)
    return {"finns": p is not None, "project_id": p.id if p else None}


@router.delete("/ritning")
def ta_bort(user: User = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    p = _exempelprojekt(db, user)
    if p is None:
        raise HTTPException(404, "Exempelprojektet finns inte")
    from . import main as m
    return m.delete_project(p.id, user, db)
