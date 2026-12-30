"""CRM Fas 2: HTTP-ytan för poäng, prognos, pipelinegranskning, kundplan, uppföljning, kvot och projektering→affär.
Affärsregler ligger i crm_sales; här hämtas och sparas data, och åtkomst följer samma regel som CRM Fas 1."""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from . import crm_sales as sales
from .auth import current_user
from .crm_api import _visible_deals, _deal_or_404
from .crm_models import CrmAccountPlan, CrmCadence, CrmCustomer, CrmOfferVersion, CrmProjectRef, CrmQuota
from .crm_service import log_event, on_underlag_uploaded
from .db import User, _now, get_db
from .glb import build_glb
from .crm_service import resolve_link

router = APIRouter(prefix="/api/crm", tags=["crm-sales"])
public_router = APIRouter(tags=["crm-public"])


def _aware(d: dt.datetime) -> dt.datetime:
    return d if d.tzinfo else d.replace(tzinfo=dt.timezone.utc)


class PlanIn(BaseModel):
    data: dict = Field(default_factory=dict)


class CadenceIn(BaseModel):
    start_at: dt.datetime | None = None


class CadenceStepPatch(BaseModel):
    klar: bool = True


class QuotaIn(BaseModel):
    period: str = Field(pattern=r"^\d{4}-\d{2}$")
    amount_sek: int = Field(ge=0)


class PipeRow(BaseModel):
    system: str = ""
    material: str = ""
    dn: int = 0
    length_m: float = Field(default=0, ge=0)
    key: str = ""


class ProjectIn(BaseModel):
    model_name: str = ""
    pipes: list[PipeRow] = []
    segments: list[dict] = []        # [{p0,p1,radius,extras}] för GLB


@router.get("/deals/{deal_id}/score")
def deal_score(deal_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    deal = _deal_or_404(db, user, deal_id)
    return {"poang": sales.opportunity_score(deal, now=_now())}


@router.get("/forecast")
def forecast(period_end: dt.date | None = None, db: Session = Depends(get_db), user: User = Depends(current_user)):
    end = dt.datetime.combine(period_end or dt.date.today(), dt.time(23, 59), tzinfo=dt.timezone.utc)
    return sales.forecast(_visible_deals(db, user).all(), period_end=end)


@router.get("/pipeline-inspection")
def inspection(db: Session = Depends(get_db), user: User = Depends(current_user)):
    return sales.pipeline_inspection(_visible_deals(db, user).all(), now=_now())


@router.get("/customers/{customer_id}/plan")
def get_plan(customer_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    cust = db.get(CrmCustomer, customer_id)
    if cust is None:
        raise HTTPException(status_code=404, detail="Kunden finns inte")
    plan = db.query(CrmAccountPlan).filter(CrmAccountPlan.customer_id == customer_id).one_or_none()
    data = plan.data if plan else {}
    return {"data": data, "saknas": sales.account_plan_gaps(data)}


@router.put("/customers/{customer_id}/plan")
def put_plan(customer_id: str, body: PlanIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if db.get(CrmCustomer, customer_id) is None:
        raise HTTPException(status_code=404, detail="Kunden finns inte")
    plan = db.query(CrmAccountPlan).filter(CrmAccountPlan.customer_id == customer_id).one_or_none()
    if plan is None:
        plan = CrmAccountPlan(customer_id=customer_id, data={})
        db.add(plan)
    plan.data = body.data
    plan.updated_at = _now()
    db.commit()
    return {"data": plan.data, "saknas": sales.account_plan_gaps(plan.data)}


@router.post("/deals/{deal_id}/cadence", status_code=201)
def start_cadence(deal_id: str, body: CadenceIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    deal = _deal_or_404(db, user, deal_id)
    cad = CrmCadence(deal_id=deal.id, start_at=body.start_at or _now(),
                     steps=[dict(s, id=str(i), klar=False) for i, s in enumerate(sales.CADENCE_TEMPLATE)])
    db.add(cad)
    db.commit()
    return {"id": cad.id, "steps": cad.steps}


@router.get("/deals/{deal_id}/cadence")
def cadence_status(deal_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    deal = _deal_or_404(db, user, deal_id)
    cad = db.query(CrmCadence).filter(CrmCadence.deal_id == deal.id).order_by(CrmCadence.start_at.desc()).first()
    if cad is None:
        return {"steps": [], "forfaller_nu": []}
    return {"id": cad.id, "steps": cad.steps, "forfaller_nu": sales.cadence_due(cad.steps, _aware(cad.start_at), _now())}


@router.patch("/cadence/{cadence_id}/steps/{step_id}")
def mark_step(cadence_id: str, step_id: str, body: CadenceStepPatch, db: Session = Depends(get_db), user: User = Depends(current_user)):
    cad = db.get(CrmCadence, cadence_id)
    if cad is None:
        raise HTTPException(status_code=404, detail="Serien finns inte")
    _deal_or_404(db, user, cad.deal_id)
    steps = [dict(s, klar=body.klar) if s["id"] == step_id else s for s in cad.steps]
    if steps == cad.steps and not any(s["id"] == step_id for s in cad.steps):
        raise HTTPException(status_code=404, detail="Steget finns inte")
    cad.steps = steps
    db.commit()
    return {"steps": cad.steps}


@router.put("/quotas")
def set_quota(body: QuotaIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    q = db.query(CrmQuota).filter(CrmQuota.owner_id == user.id, CrmQuota.period == body.period).one_or_none()
    if q is None:
        q = CrmQuota(owner_id=user.id, period=body.period, amount_sek=body.amount_sek)
        db.add(q)
    else:
        q.amount_sek = body.amount_sek
    db.commit()
    return {"period": q.period, "amount_sek": q.amount_sek}


@router.get("/quotas/{period}")
def quota(period: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    q = db.query(CrmQuota).filter(CrmQuota.owner_id == user.id, CrmQuota.period == period).one_or_none()
    deals = _visible_deals(db, user).all()
    won = sum(d.value_sek for d in deals if d.stage in ("Vunnen", "Delvis vunnen"))
    weighted = sum(d.value_sek * d.probability / 100 for d in deals if d.stage not in ("Vunnen", "Delvis vunnen", "Förlorad"))
    return sales.quota_progress(q.amount_sek if q else 0, won, round(weighted))


# ---------------------------------------------------------------- projektering → affär
@router.post("/deals/{deal_id}/projekt", status_code=201)
def attach_project(deal_id: str, body: ProjectIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    deal = _deal_or_404(db, user, deal_id)
    ref = CrmProjectRef(deal_id=deal.id, model_name=body.model_name,
                        pipes=[p.model_dump() for p in body.pipes])
    db.add(ref)
    total_m = sum(p.length_m for p in body.pipes)
    on_underlag_uploaded(db, deal)
    log_event(db, deal, "event", f"Projektering kopplad: {body.model_name or 'modell'}, {total_m:.1f} m rör",
              actor=user.name or user.email, data={"meter": total_m, "rader": len(body.pipes)})
    db.commit()
    return {"id": ref.id, "rör_m": round(total_m, 1), "rader": len(body.pipes)}


@router.get("/deals/{deal_id}/projekt/glb")
def project_glb(deal_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    deal = _deal_or_404(db, user, deal_id)
    ref = db.query(CrmProjectRef).filter(CrmProjectRef.deal_id == deal.id).order_by(CrmProjectRef.created_at.desc()).first()
    if ref is None:
        raise HTTPException(status_code=404, detail="Ingen projektering kopplad till affären")
    segs = _glb_segments(ref)
    if not segs:
        raise HTTPException(status_code=422, detail="Projekteringen har inga rörsträckor")
    return Response(build_glb(segs), media_type="model/gltf-binary",
                    headers={"content-disposition": f'attachment; filename="projektering-{deal.id}.glb"'})


def _glb_segments(ref: CrmProjectRef) -> list[dict]:
    """Kundsäker geometri: bara system, material, dimension och nyckel. Inga interna fält."""
    return [{"p0": [0, i, 0], "p1": [p["length_m"], i, 0], "radius": max(0.01, (p["dn"] or 50) / 2000),
             "extras": {"system": p["system"], "material": p["material"], "dn": p["dn"], "key": p["key"]}}
            for i, p in enumerate(ref.pipes) if p.get("length_m", 0) > 0]


@public_router.get("/api/public/o/{token}/model.glb")
def public_model(token: str, db: Session = Depends(get_db)):
    link = resolve_link(db, token)
    version = db.get(CrmOfferVersion, link.offer_version_id)
    ref = db.query(CrmProjectRef).filter(CrmProjectRef.deal_id == version.deal_id).order_by(CrmProjectRef.created_at.desc()).first()
    if ref is None:
        raise HTTPException(status_code=404, detail="Ingen modell kopplad till offerten")
    segs = _glb_segments(ref)
    if not segs:
        raise HTTPException(status_code=404, detail="Modellen har inga sträckor")
    return Response(build_glb(segs), media_type="model/gltf-binary", headers={"cache-control": "private, max-age=300"})
