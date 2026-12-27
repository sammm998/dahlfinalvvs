import datetime as dt
from types import SimpleNamespace as NS

from app import crm_sales as s

NOW = dt.datetime(2026, 12, 19, 12, tzinfo=dt.timezone.utc)


def deal(**k):
    base = dict(stage="Offert skickad", heat="ljummen", value_sek=500_000, probability=40,
                updated_at=NOW - dt.timedelta(days=1))
    base.update(k)
    return NS(**base)


def test_opportunity_score_rises_with_heat_and_engagement():
    cold = s.opportunity_score(deal(heat="kall"), now=NOW)
    hot = s.opportunity_score(deal(heat="het"), now=NOW)
    assert hot > cold
    assert s.opportunity_score(deal(), now=NOW, human_views=4, comments=0) > s.opportunity_score(deal(), now=NOW)


def test_opportunity_score_is_bounded_0_100():
    top = s.opportunity_score(deal(heat="het", stage="Förhandling", value_sek=5_000_000, updated_at=NOW), now=NOW, human_views=9, comments=9)
    assert 0 <= top <= 100
    assert s.opportunity_score(deal(heat="kall", stage="Förlorad", value_sek=0, updated_at=NOW - dt.timedelta(days=60)), now=NOW) == 0


def test_lead_score_weights_complete_leads_higher():
    full = s.lead_score(has_email=True, has_phone=True, scope_known=True, value_hint_sek=1_000_000, source="rekommendation")
    bare = s.lead_score(has_email=False, has_phone=False, scope_known=False, value_hint_sek=0, source="kall")
    assert full > bare and full <= 100


def test_forecast_weights_open_deals_and_excludes_closed():
    deals = [deal(value_sek=1000, probability=50), deal(stage="Vunnen", value_sek=300, probability=100),
             deal(stage="Förlorad", value_sek=9999, probability=0)]
    f = s.forecast(deals, period_end=NOW)
    assert f["viktad_prognos_sek"] == 500 and f["vunnet_sek"] == 300 and f["antal_oppna"] == 1


def test_pipeline_inspection_flags_stale_big_cold_and_hot_stuck():
    stale = deal(id="a", updated_at=NOW - dt.timedelta(days=20))
    big = deal(id="b", value_sek=2_000_000, heat="kall")
    hot = deal(id="c", heat="het", updated_at=NOW - dt.timedelta(days=6))
    r = s.pipeline_inspection([stale, big, hot], now=NOW)
    assert r["inaktiva"] == ["a"] and r["stora_kalla"] == ["b"] and r["heta_utan_rorelse"] == ["c"]


def test_account_plan_gaps_lists_missing_fields():
    assert set(s.account_plan_gaps({"mål": "Vinna plan 11"})) == set(s.ACCOUNT_PLAN_FIELDS) - {"mål"}


def test_cadence_due_respects_done_and_start():
    start = NOW - dt.timedelta(days=6)
    steps = [dict(x) for x in s.CADENCE_TEMPLATE]
    steps[0]["klar"] = True
    due = s.cadence_due(steps, start, NOW)
    assert [d["dag"] for d in due] == [2, 5]


def test_quota_progress_reports_gap():
    q = s.quota_progress(1_000_000, 400_000, 700_000)
    assert q["gap_sek"] == 600_000 and q["procent"] == 40.0 and q["täcker_viktad_pipeline"] is True
