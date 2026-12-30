from __future__ import annotations

import time
import numpy as np

from app.services.alerts import compute_tax_wash_sale_guard, evaluate_user_alerts
from app.services.analytics import analyze_ticker
from app.services.direction_30d import compute_30d_direction_probability
from app.services.factors import compute_portfolio_factors, get_ff5_mom_daily
from app.services.macro import get_macro_bundle
from app.services.market_data import fetch_stock_market_data
from app.services.options_flow import fetch_options_flow


def test_options_flow_net():
    mkt = fetch_stock_market_data("NET")
    spot = mkt["info"]["price"]
    res = fetch_options_flow("NET", spot, hv30_pct=45.0, force_refresh=True)
    print("NET options:", {k: res.get(k) for k in ("available", "expiration", "implied_move_pct", "atm_iv_pct", "put_call_oi_ratio", "skew_25d_pct", "max_pain_strike")})
    assert res["available"] is True
    assert res["implied_move_pct"] > 0
    assert res["expected_low"] < spot < res["expected_high"]


def test_fama_french_factors():
    df, src = get_ff5_mom_daily()
    print("FF5 source:", src, "shape:", df.shape)
    assert len(df) >= 120
    pf = compute_portfolio_factors(["MSFT", "GOOGL", "NEM", "PHYS"], np.array([0.3, 0.25, 0.2, 0.25]))
    print("FF5 portfolio:", {k: pf.get(k) for k in ("available", "ann_alpha_pct", "r_squared", "gold_corr", "crowding_warnings")})
    assert pf["available"] is True
    assert len(pf["factors"]) == 6
    assert 0.0 <= pf["r_squared"] <= 1.0


def test_tax_wash_sale_and_alerts():
    accts = [
        {"id": 1, "account_name": "Individual Margin ...6466", "owner_label": "Mine"},
        {"id": 2, "account_name": "Roth Contributory IRA ...9423", "owner_label": "Mine"},
    ]
    raw_pos = [
        {"account_id": 1, "symbol": "SNOW", "quantity": 2, "unrealized_pl": -250.0, "market_value": 600.0},
        {"account_id": 2, "symbol": "SNOW", "quantity": 3, "unrealized_pl": -100.0, "market_value": 900.0},
        {"account_id": 1, "symbol": "TGT", "quantity": 2, "unrealized_pl": -180.0, "market_value": 300.0},
    ]
    holdings = [
        {"symbol": "SNOW", "name": "Snowflake", "sell_score": 68, "buy_score": 30, "action_zone": "Consider Partial Trim", "weight_pct": 10.0, "days_to_earnings": 7, "insider_signal": "cluster_selling"},
        {"symbol": "TGT", "name": "Target", "sell_score": 40, "buy_score": 72, "action_zone": "Strong Buy Zone", "weight_pct": 5.0, "days_to_earnings": 40, "insider_signal": "neutral"},
    ]
    tg = compute_tax_wash_sale_guard(1, accts, raw_pos, holdings, tax_rate_pct=24.0, recent_trades=[{"symbol": "TGT", "date": "2026-12-20"}])
    assert any(h["symbol"] == "SNOW" and h["severity"] == "high" for h in tg["wash_sale_hazards"])
    assert tg["total_harvestable_loss"] >= 430.0
    assert any(c["symbol"] == "TGT" and c["wash_sale_risk"] is True for c in tg["harvest_candidates"])

    alerts = evaluate_user_alerts(1, holdings, [{"id": 1, "label": "BDM CS", "days_until_reauth": 1.2}], {"sell_threshold": 62, "buy_threshold": 68, "earnings_days": 14, "schwab_reauth_days": 2.0})
    cats = {a["category"] for a in alerts}
    assert {"Schwab Sync", "Exit / Trim", "Accumulate", "Earnings", "Insiders"} <= cats


def test_direction_30d_tabpfn_and_fast_portfolio():
    macro = get_macro_bundle()
    mkt = fetch_stock_market_data("NET")
    t0 = time.time()
    d30 = compute_30d_direction_probability(
        prices=mkt["prices"],
        macro_monthly=macro.get("monthly", []),
        spx_daily=macro.get("series", {}).get("spx", []),
        use_tabpfn=True,
    )
    dt = time.time() - t0
    print(f"NET 30D ({dt:.2f}s):", {k: d30.get(k) for k in ("available", "tabpfn_active", "engine_used", "prob_up_30d_pct", "conviction_tier", "brier_skill_pct", "roc_auc", "oos_accuracy_pct", "tabpfn_note")})
    assert d30["available"] is True
    assert 15.0 <= d30["prob_up_30d_pct"] <= 85.0
    assert 0.0 <= d30["roc_auc"] <= 1.0
    assert d30["conviction_tier"]

    t1 = time.time()
    fast_res = analyze_ticker("AAPL", portfolio_fast=True)
    dt_fast = time.time() - t1
    print(f"AAPL portfolio_fast took {dt_fast:.2f}s")
    assert fast_res["buy_readiness"]["score"] is not None
    assert fast_res["quote"]["price"] > 0


def test_watchlist_dashboard():
    from app.services.portfolio import get_watchlist_dashboard

    res = get_watchlist_dashboard(["AAPL", "NET"], None, analyze_ticker, force_refresh=True)
    assert res["summary"]["total"] == 2
    assert len(res["items"]) == 2
    syms = {i["symbol"] for i in res["items"]}
    assert syms == {"AAPL", "NET"}
    for item in res["items"]:
        assert item["price"] is not None and item["price"] > 0
        assert item["buy_score"] is not None

