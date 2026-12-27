from __future__ import annotations

import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.models import sanitize_json
from app.services.analytics import analyze_ticker
from app.services.market_data import search_tickers


def _assert_no_nan_inf(obj, path="root"):
    if isinstance(obj, float):
        assert not math.isnan(obj) and not math.isinf(obj), f"Bad float at {path}: {obj}"
    elif isinstance(obj, dict):
        for k, v in obj.items():
            _assert_no_nan_inf(v, f"{path}.{k}")
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            _assert_no_nan_inf(v, f"{path}[{i}]")


def test_sanitize_json():
    raw = {"a": float("nan"), "b": float("inf"), "c": 1.25, "d": [float("-inf"), 2]}
    clean = sanitize_json(raw)
    assert clean == {"a": None, "b": None, "c": 1.25, "d": [None, 2]}
    json.dumps(clean, allow_nan=False)


def test_search_cloudflare():
    hits = search_tickers("Cloudflare")
    assert len(hits) >= 1
    assert any(h["symbol"] == "NET" for h in hits)


def test_analyze_net_tailwind_and_backlog():
    res = analyze_ticker("NET", force_refresh=False)
    _assert_no_nan_inf(res)
    json.dumps(res, allow_nan=False)

    assert res["company"]["symbol"] == "NET"
    mech = res["business_model"]["rate_cashflow_mechanics"]
    print("NET rate_cashflow_mechanics:", mech["rate_cashflow_effect"], "| net_cash:", mech["net_cash"], "| ttm_int_inc:", mech["ttm_interest_income"], "| ttm_int_exp:", mech["ttm_interest_expense"])
    assert mech["rate_cashflow_effect"] == "tailwind"
    assert mech["cash_and_st"] is not None and mech["cash_and_st"] > 1e9

    unclaimed = res["unclaimed_revenue"]
    print("NET unclaimed:", unclaimed["verdict"], unclaimed.get("latest"))
    assert unclaimed["available"] is True
    assert unclaimed["latest"]["deferred_revenue"] is not None

    assert res["macro_analysis"]["available"] is True
    assert res["macro_analysis"]["ols"]["n_months"] >= 24
    assert len(res["earnings_playbook"]["events"]) >= 4
    assert 0 <= res["sell_readiness"]["score"] <= 100


def test_analyze_aapl():
    res = analyze_ticker("AAPL", force_refresh=False)
    _assert_no_nan_inf(res)
    json.dumps(res, allow_nan=False)
    assert res["company"]["symbol"] == "AAPL"
    assert res["business_model"]["unit_economics"]["gross_margin_pct"] is not None
    assert len(res["price_chart"]["prices"]) > 500
    assert 0 <= res["sell_readiness"]["score"] <= 100


def test_analyze_jpm():
    res = analyze_ticker("JPM", force_refresh=False)
    _assert_no_nan_inf(res)
    json.dumps(res, allow_nan=False)
    assert res["company"]["symbol"] == "JPM"
    assert res["business_model"]["rate_cashflow_mechanics"]["rate_cashflow_effect"] == "mixed_nim"
    assert 0 <= res["sell_readiness"]["score"] <= 100
