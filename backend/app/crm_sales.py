"""CRM Fas 2: säljfunktioner som motsvarar Salesforce-listan (utom Salesforce-egna produkter).

Poäng, prognos, kundplan, uppföljningsserier, kvoter och pipelinehistorik. Allt är rena funktioner över data,
så att reglerna går att testa utan databas; routern i crm_sales_api hämtar och sparar.
"""
from __future__ import annotations

import datetime as dt

from .crm_models import CrmDeal

# ---------------------------------------------------------------- poäng
# Affärspoäng 0-100 från signaler som faktiskt finns i CRM:et. Vikter står här så att de går att granska.
SCORE_WEIGHTS = {"heat": 30, "stage": 25, "value": 20, "recency": 15, "engagement": 10}
HEAT_POINTS = {"het": 1.0, "ljummen": 0.5, "kall": 0.0}


def opportunity_score(deal: CrmDeal, *, now: dt.datetime, human_views: int = 0, comments: int = 0) -> int:
    stage_factor = {"Förfrågan": 0.1, "Kalkyl pågår": 0.25, "Offert skickad": 0.5,
                    "Öppnad av kund": 0.7, "Förhandling": 0.85, "Beställningsunderlag inkommet": 0.95, "Vunnen": 1.0, "Delvis vunnen": 1.0, "Förlorad": 0.0}.get(deal.stage, 0.0)
    value_factor = min(1.0, deal.value_sek / 1_000_000)               # 1 Mkr ger full poäng
    updated = deal.updated_at if deal.updated_at.tzinfo else deal.updated_at.replace(tzinfo=dt.timezone.utc)
    days = max(0, (now - updated).days)
    recency_factor = max(0.0, 1.0 - days / 14)                         # 14 dagar utan rörelse ger noll
    engagement_factor = min(1.0, (human_views + comments) / 4)
    score = (HEAT_POINTS.get(deal.heat, 0) * SCORE_WEIGHTS["heat"]
             + stage_factor * SCORE_WEIGHTS["stage"]
             + value_factor * SCORE_WEIGHTS["value"]
             + recency_factor * SCORE_WEIGHTS["recency"]
             + engagement_factor * SCORE_WEIGHTS["engagement"])
    return int(round(score))


def lead_score(*, has_email: bool, has_phone: bool, scope_known: bool, value_hint_sek: int, source: str) -> int:
    """Lead-poäng 0-100 utifrån hur komplett och hur stort ärendet verkar vara. Källa väger in kvalitet."""
    points = 0
    points += 20 if has_email else 0
    points += 10 if has_phone else 0
    points += 20 if scope_known else 0
    points += min(30, value_hint_sek // 100_000 * 5)                  # 100 tkr = 5 p, max 30
    points += {"rekommendation": 20, "webb": 10, "kall": 0}.get(source, 5)
    return min(100, points)


# ---------------------------------------------------------------- prognos
def forecast(deals: list[CrmDeal], *, period_end: dt.datetime) -> dict:
    """Prognos för en period: viktat värde (sannolikhet x värde) för öppna affärer med avslutning före periodens slut."""
    open_deals = [d for d in deals if d.stage not in ("Vunnen", "Delvis vunnen", "Förlorad")]
    weighted = sum(d.value_sek * d.probability / 100 for d in open_deals)
    best = sum(d.value_sek for d in open_deals if d.heat in ("het", "ljummen"))
    won = sum(d.value_sek for d in deals if d.stage in ("Vunnen", "Delvis vunnen"))
    return {"viktad_prognos_sek": round(weighted), "bast_fall_sek": best, "vunnet_sek": won,
            "antal_oppna": len(open_deals), "period_slut": period_end.date().isoformat()}


def pipeline_inspection(deals: list[CrmDeal], *, now: dt.datetime, stale_days: int = 14) -> dict:
    """Vilka affärer som behöver uppmärksamhet: inaktiva, stora och heta men utan rörelse."""
    stale, big_cold, hot_stuck = [], [], []
    for d in deals:
        if d.stage in ("Vunnen", "Delvis vunnen", "Förlorad"):
            continue
        updated = d.updated_at if d.updated_at.tzinfo else d.updated_at.replace(tzinfo=dt.timezone.utc)
        days = (now - updated).days
        if days >= stale_days:
            stale.append(d.id)
        if d.value_sek >= 1_000_000 and d.heat == "kall":
            big_cold.append(d.id)
        if d.heat == "het" and days >= 5:
            hot_stuck.append(d.id)
    return {"inaktiva": stale, "stora_kalla": big_cold, "heta_utan_rorelse": hot_stuck}


# ---------------------------------------------------------------- kundplan
ACCOUNT_PLAN_FIELDS = ("mål", "beslutsfattare", "konkurrenter", "nästa_steg", "risker", "möjligheter")


def account_plan_gaps(plan: dict) -> list[str]:
    """Vilka delar av kundplanen som fortfarande saknas. Används för att visa varningar, inte för att blockera."""
    return [f for f in ACCOUNT_PLAN_FIELDS if not str(plan.get(f, "")).strip()]


# ---------------------------------------------------------------- uppföljningsserier
CADENCE_TEMPLATE = [
    {"dag": 0, "kanal": "samtal", "text": "Ring och bekräfta att offerten kommit fram"},
    {"dag": 2, "kanal": "mejl", "text": "Skicka en kort uppföljning med offertlänken"},
    {"dag": 5, "kanal": "samtal", "text": "Fråga om kundens beslutsprocess och tidplan"},
    {"dag": 10, "kanal": "mejl", "text": "Sista uppföljning, erbjud ett möte"},
]


def cadence_due(steps: list[dict], start: dt.datetime, now: dt.datetime) -> list[dict]:
    """Steg som ska göras nu och inte är markerade som klara. Startdatum styr vad som förfaller."""
    out = []
    for s in steps:
        due = start + dt.timedelta(days=int(s["dag"]))
        if not s.get("klar") and due <= now:
            out.append(s)
    return out


# ---------------------------------------------------------------- kvot
def quota_progress(quota_sek: int, won_sek: int, weighted_open_sek: int) -> dict:
    pct = round(100 * won_sek / quota_sek, 1) if quota_sek > 0 else None
    gap = max(0, quota_sek - won_sek)
    return {"kvot_sek": quota_sek, "vunnet_sek": won_sek, "procent": pct, "gap_sek": gap,
            "täcker_viktad_pipeline": weighted_open_sek >= gap}
