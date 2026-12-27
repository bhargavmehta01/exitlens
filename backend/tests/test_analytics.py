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
    assert any(h["symbol"] == "NET" for h in hits)


def test_analyze_net_v2_all_modules():
    res = analyze_ticker("NET", force_refresh=False)
    _assert_no_nan_inf(res)
    json.dumps(res, allow_nan=False)

    # Quant cash materiality gate
    rm = res["business_model"]["rate_cashflow_mechanics"]
    print("NET cash%assets:", rm["cash_pct_of_assets"], "material:", rm["cash_is_material"], "effect:", rm["rate_cashflow_effect"])
    assert rm["cash_pct_of_assets"] is not None
    assert rm["cash_is_material"] is True

    # Competitive moat & COGS efficiency
    moat = res["business_model"]["competitive_moat"]
    print("NET moat COGS%:", moat["company_cogs_pct"], "peer median:", moat["peer_median_cogs_pct"], "fpe_ratio:", moat["fpe_vs_peer_ratio"])
    assert moat["company_cogs_pct"] is not None

    # 10-Q/10-K excerpts & Follow-the-Money
    ex = res["business_model"]["filing_excerpts"]
    print("NET 10-Q excerpts:", ex.get("form"), ex.get("filing_date"), {k: len(v) for k, v in ex.get("categories", {}).items()})
    assert ex.get("available") is True
    assert res["business_model"]["follow_the_money"].get("available") is True

    # Form 4 insiders
    ins = res["insiders"]
    print("NET insiders:", ins["signal"], "txs:", len(ins["transactions"]))
    assert ins["available"] is True

    # ML IsolationForest anomalies
    anom = res["anomalies"]
    print("NET anomalies:", anom["available"], "count:", len(anom["anomalies"]))
    assert anom["available"] is True and len(anom["anomalies"]) >= 1

    # Dual buy/sell + 5 lenses + 52W High synthesis
    assert 0 <= res["buy_readiness"]["score"] <= 100
    assert 0 <= res["sell_readiness"]["score"] <= 100
    assert len(res["multi_lens"]) == 5
    assert res["high_52w_synthesis"]["quadrant"] in ("healthy_breakout", "stretched_caution", "value_pullback", "falling_knife", "mid_range")

    # Reverse DCF + Risk Profile + Valuation Bands
    print("NET reverse_dcf:", res["reverse_dcf"])
    print("NET risk_profile sharpe:", res["risk_profile"]["sharpe_5y"], "stress20:", res["risk_profile"]["stress_downside_20d_pct"])
    assert res["reverse_dcf"]["available"] is True
    assert res["risk_profile"]["stress_downside_20d_pct"] is not None
    assert res["valuation_bands"]["available"] is True

    # Point-in-time backtest: strictly verify filed_used <= decision date
    bt = res["backtest"]
    assert bt["available"] is True
    h60 = bt["horizons"]["60"]
    print("NET backtest 60d:", h60["verdict"], "sells:", h60["sell_signals"], "sell_hit:", h60["sell_hit_rate_pct"], "buys:", h60["buy_signals"], "strat:", h60["strategy_stats"], "bh:", h60["buy_and_hold_stats"])
    for dec in h60["decisions"]:
        if dec["filed_used"]:
            assert dec["filed_used"] <= dec["date"], f"LOOK-AHEAD LEAK: {dec['filed_used']} > {dec['date']}"

    # Macro regime accuracy (FRED FEDFUNDS monthly-average EFFR standard, completed months)
    rr = res["macro_analysis"]["rate_regimes"]
    print("NET rate_regimes:", rr)
    rising = next(r for r in rr if r["regime"].startswith("Rising"))
    steady = next(r for r in rr if r["regime"].startswith("Steady"))
    falling = next(r for r in rr if r["regime"].startswith("Falling"))
    assert rising["vs_spx_median_pct"] is not None
    assert rising["median_monthly_pct"] < 0
    assert steady["median_monthly_pct"] > 0
    assert falling["median_monthly_pct"] > 0


def test_analyze_aapl_v2():
    res = analyze_ticker("AAPL", force_refresh=False)
    _assert_no_nan_inf(res)
    json.dumps(res, allow_nan=False)
    rm = res["business_model"]["rate_cashflow_mechanics"]
    print("AAPL cash%assets:", rm["cash_pct_of_assets"], "material:", rm["cash_is_material"], "effect:", rm["rate_cashflow_effect"])
    assert res["backtest"]["available"] is True
    assert len(res["multi_lens"]) == 5


def test_analyze_jpm_v2():
    res = analyze_ticker("JPM", force_refresh=False)
    _assert_no_nan_inf(res)
    json.dumps(res, allow_nan=False)
    assert res["business_model"]["rate_cashflow_mechanics"]["rate_cashflow_effect"] == "mixed_nim"
    assert res["backtest"]["available"] is True
