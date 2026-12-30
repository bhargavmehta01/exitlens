from __future__ import annotations

import json
import math
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient

from app.main import app
from app.models import sanitize_json
from app.services.analytics import _classify_archetype, analyze_ticker
from app.services.auth import decrypt_secret, encrypt_secret, init_auth_db
from app.services.liquidity import get_liquidity_bundle
from app.services.market_data import fetch_peer_pulse, fetch_trending_tickers, search_tickers
from app.services.politicians import fetch_politician_trades, fetch_recent_congress_trades
from app.services.portfolio import _resolve_holding_sector, init_portfolio_db
from app.services.schwab import init_schwab_db
from app.services.top_buys import get_top_buys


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


def test_fernet_roundtrip():
    secret = '{"access_token":"abc","refresh_token":"xyz"}'
    enc = encrypt_secret(secret)
    assert secret not in enc
    assert decrypt_secret(enc) == secret


def test_search_cloudflare():
    hits = search_tickers("Cloudflare")
    assert any(h["symbol"] == "NET" for h in hits)


def test_analyze_net_v3_all_modules():
    res = analyze_ticker("NET", force_refresh=False)
    _assert_no_nan_inf(res)
    json.dumps(res, allow_nan=False)

    # Monte Carlo 90D cone
    mc = res["monte_carlo"]
    print("NET MC 90d:", mc["p10_90d"], mc["p50_90d"], mc["p90_90d"], "up15%:", mc["prob_up_15pct"], "dn15%:", mc["prob_down_15pct"])
    assert mc["available"] is True
    assert mc["p10_90d"] < mc["p50_90d"] < mc["p90_90d"]

    # News sentiment
    ns = res["news_sentiment"]
    print("NET sentiment:", ns)
    assert ns["label"] in ("Bullish", "Neutral", "Bearish")

    # SEC QoQ Filing Redline Diff
    fd = res["business_model"]["filing_diff"]
    print("NET filing_diff:", fd.get("available"), fd.get("latest_date"), "vs", fd.get("prior_date"), "new_sents:", len(fd.get("new_sentences", [])))
    assert fd.get("available") is True
    assert len(fd.get("keyword_shifts", [])) >= 6

    # Macro regimes FRED-aligned
    rr = res["macro_analysis"]["rate_regimes"]
    rising = next(r for r in rr if r["regime"].startswith("Rising"))
    assert rising["median_monthly_pct"] < 0
    assert rising["vs_spx_median_pct"] is not None

    # Point-in-time backtest
    bt = res["backtest"]
    assert bt["available"] is True
    for dec in bt["horizons"]["60"]["decisions"]:
        if dec["filed_used"]:
            assert dec["filed_used"] <= dec["date"]

    # Politician / Reddit radar payload attached
    assert "politicians" in res
    assert isinstance(res["politicians"]["spots"], list)
    assert len(res["politicians"]["spots"]) >= 5

    # Full Balance Sheet & Forensic Accounting Health
    acc = res["accounting"]
    print(
        "NET accounting:",
        acc["grade"],
        acc["score_100"],
        "F-Score:",
        f"{acc['piotroski']['score']}/{acc['piotroski']['evaluated']}",
        "Z:",
        acc["altman_z"],
        "ROIC:",
        acc["efficiency"]["roic_pct"],
        "True FCF:",
        acc["quality"]["true_fcf_margin_pct"],
        "Dilution:",
        acc["quality"]["share_dilution_yoy_pct"],
    )
    assert acc["available"] is True
    assert acc["grade"] in ("A+", "A", "B", "C", "D")
    assert 0 <= acc["piotroski"]["score"] <= 9
    assert len(acc["piotroski"]["criteria"]) == 9
    assert "altman_z" in acc

    # Walk-forward ML Conformal 60D Price Target
    ml = res["ml_forecast"]
    print(
        "NET ML 60D:",
        ml.get("available"),
        ml.get("low_80_price"),
        ml.get("median_price"),
        ml.get("high_80_price"),
        "P(up):",
        ml.get("prob_up_60d_pct"),
        "dir_acc:",
        ml.get("cal_directional_acc_pct"),
        "MAE:",
        ml.get("cal_mae_pct"),
    )
    assert ml["available"] is True
    assert ml["low_80_price"] < ml["median_price"] < ml["high_80_price"]
    assert 0 <= ml["prob_up_60d_pct"] <= 100
    assert ml["cal_samples"] >= 30

    # Top-buys structure check
    tb = get_top_buys(limit=10, force_refresh=False)
    _assert_no_nan_inf(tb)
    assert "items" in tb and "universe_size" in tb


def test_politician_trades_and_community_radar():
    nvda = fetch_politician_trades("NVDA", company_name="NVIDIA", force_refresh=True)
    _assert_no_nan_inf(nvda)
    json.dumps(nvda, allow_nan=False)
    print(
        "NVDA politicians:",
        nvda["available"],
        nvda["signal"],
        "12m B/S:",
        nvda["recent_12m_buys"],
        "/",
        nvda["recent_12m_sells"],
        "txs:",
        len(nvda["transactions"]),
        "reddit rank:",
        nvda["reddit_buzz"].get("rank"),
    )
    assert nvda["available"] is True
    assert len(nvda["transactions"]) > 0
    first = nvda["transactions"][0]
    assert first["party"] in ("D", "R", "I")
    assert first["tx_type"] in ("buy", "sell", "other")
    assert first["filing_url"]
    assert len(nvda["spots"]) >= 5
    assert "reddit_buzz" in nvda

    recent = fetch_recent_congress_trades(limit=10, force_refresh=True)
    _assert_no_nan_inf(recent)
    print("Recent congress trades count:", len(recent["trades"]))
    assert recent["available"] is True
    assert len(recent["trades"]) > 0


def test_trending_tickers():
    tr = fetch_trending_tickers(force_refresh=True)
    _assert_no_nan_inf(tr)
    json.dumps(tr, allow_nan=False)
    cats = tr["categories"]
    counts = {k: len(v) for k, v in cats.items()}
    print("Trending counts:", counts)
    for key in ("yahoo_trending", "most_actives", "day_gainers", "day_losers", "congress_top", "reddit_trending"):
        assert key in cats
        assert len(cats[key]) > 0, f"Expected non-empty trending category: {key}"


def test_us_net_liquidity_bundle():
    liq = get_liquidity_bundle(force_refresh=True)
    _assert_no_nan_inf(liq)
    json.dumps(liq, allow_nan=False)
    sn = liq["snapshot"]
    print(
        "Liquidity:",
        liq["score_100"],
        liq["cycle_phase"],
        "NetLiq:",
        sn["net_liq_t"],
        "SOMA:",
        sn["soma_t"],
        "TGA:",
        sn["tga_b"],
        "RRP:",
        sn["rrp_b"],
        "MOVE:",
        sn["move"],
        "SOFR-EFFR:",
        sn["sofr_effr_spread_bps"],
        "weeks:",
        len(liq["weekly_series"]),
    )
    assert liq["available"] is True
    assert 0 <= liq["score_100"] <= 100
    assert sn["net_liq_t"] > 3.0
    assert sn["soma_t"] > 4.0
    assert sn["tga_b"] > 0
    assert sn["move"] > 0
    assert sn["sofr"] is not None and sn["sofr"] > 1.0
    assert len(liq["weekly_series"]) >= 100


def test_dynamic_industry_peers_no_bigtech_leak():
    big_tech = {"AAPL", "MSFT", "GOOGL", "AMZN", "META"}

    ba_pp = fetch_peer_pulse("BA", "Industrials", "Aerospace & Defense", "aerospace-defense", "industrials", "EQUITY")
    ba_syms = {p["symbol"] for p in ba_pp["peers"]}
    print("BA peers:", ba_pp["group_label"], sorted(ba_syms))
    assert len(ba_syms) >= 3
    assert ba_syms.isdisjoint(big_tech)
    assert ba_syms & {"GE", "RTX", "LMT", "GD", "NOC", "HWM", "SPCX"}

    ritm_pp = fetch_peer_pulse("RITM", "Real Estate", "REIT - Mortgage", "reit-mortgage", "real-estate", "EQUITY")
    ritm_syms = {p["symbol"] for p in ritm_pp["peers"]}
    print("RITM peers:", ritm_pp["group_label"], sorted(ritm_syms))
    assert len(ritm_syms) >= 3
    assert ritm_syms.isdisjoint(big_tech)
    assert ritm_syms & {"NLY", "AGNC", "STWD", "BXMT", "DX", "ARR"}

    etf_pp = fetch_peer_pulse("SLVR", None, None, None, None, "ETF")
    assert etf_pp["peers"] == []

    ba_arch = _classify_archetype(
        {"sector": "Industrials", "industry": "Aerospace & Defense", "summary": "aircraft defense cybersecurity systems", "quote_type": "EQUITY"},
        latest_gm=10.0,
        has_deferred=True,
    )
    assert "Aerospace" in ba_arch["archetype"]
    assert "Cloud" not in ba_arch["archetype"]

    ritm_arch = _classify_archetype(
        {"sector": "Real Estate", "industry": "REIT - Mortgage", "summary": "mortgage servicing rights", "quote_type": "EQUITY"},
        latest_gm=93.0,
        has_deferred=False,
    )
    assert "Mortgage REIT" in ritm_arch["archetype"]


def test_auth_isolation_and_3_account_schwab_csv():
    with tempfile.TemporaryDirectory() as tmpdir:
        old_dir = os.environ.get("EXITLENS_DATA_DIR")
        os.environ["EXITLENS_DATA_DIR"] = tmpdir
        # Re-bind singleton fernet/dbs cleanly via helper
        from app.services import auth as auth_mod
        auth_mod._fernet_singleton = None
        init_auth_db()
        init_portfolio_db()
        init_schwab_db()
        from app.services.alerts import init_alerts_db
        init_alerts_db()

        try:
            anon = TestClient(app)
            # Anonymous must get 401 on private routes
            assert anon.get("/api/portfolio").status_code == 401
            assert anon.get("/api/schwab/status").status_code == 401
            assert anon.get("/api/watchlist").status_code == 401

            # User A (owner) registers & uploads 3-account Schwab "All Accounts" Positions CSV
            user_a = TestClient(app)
            r_reg_a = user_a.post("/api/auth/register", json={"email": "owner@example.com", "password": "strongpassword1", "display_name": "Bhargav"})
            assert r_reg_a.status_code == 200

            sample_csv = """Positions for account All Accounts as of 09:00 PM ET, 2026/12/26

Individual Brokerage ...1234
"Symbol","Description","Qty (Quantity)","Price","Mkt Val (Market Value)","Cost Basis","Gain $"
"NET","CLOUDFLARE INC","25","$396.92","$9,923.00","$3,000.00","$6,923.00"
"Cash & Cash Investments","--","--","--","$2,500.00","--","--"
"Account Total","--","--","--","$12,423.00","$3,000.00","$6,923.00"

Rollover IRA ...5678
"Symbol","Description","Qty (Quantity)","Price","Mkt Val (Market Value)","Cost Basis","Gain $"
"AAPL","APPLE INC","15","$255.00","$3,825.00","$2,800.00","$1,025.00"
"Cash & Cash Investments","--","--","--","$500.00","--","--"
"Account Total","--","--","--","$4,325.00","$2,800.00","$1,025.00"

Wife Individual ...9012
"Symbol","Description","Qty (Quantity)","Price","Mkt Val (Market Value)","Cost Basis","Gain $"
"NET","CLOUDFLARE INC","10","$396.92","$3,969.20","$2,000.00","$1,969.20"
"MSFT","MICROSOFT CORP","8","$440.00","$3,520.00","$3,000.00","$520.00"
"Account Total","--","--","--","$7,489.20","$5,000.00","$2,489.20"
"""
            r_imp = user_a.post(
                "/api/portfolio/import-csv",
                files={"file": ("schwab_all.csv", sample_csv.encode("utf-8"), "text/csv")},
                data={"account_name": "All Accounts", "owner_label": "Family"},
            )
            assert r_imp.status_code == 200, r_imp.text
            imp_data = r_imp.json()
            print("Imported Schwab CSV:", imp_data)
            assert len(imp_data["accounts_imported"]) == 3
            assert imp_data["total_positions"] == 4

            # Check User A dashboard combines NET (25 + 10 = 35 shares across 2 accounts!)
            pf_a = user_a.get("/api/portfolio").json()
            assert len(pf_a["accounts"]) == 3
            net_h = next(h for h in pf_a["holdings"] if h["symbol"] == "NET")
            assert net_h["shares"] == 35.0
            assert len(net_h["accounts"]) == 2
            assert pf_a["summary"]["cash_value"] == 3000.0
            assert pf_a["optimizer"]["available"] is True

            # Symbol lookup for Discipline auto-sync
            pos_net = user_a.get("/api/portfolio/position/NET").json()
            assert pos_net["held"] is True and pos_net["shares"] == 35.0

            # User A saved watchlist CRUD
            assert user_a.post("/api/watchlist", json={"symbol": "NVDA"}).json()["symbols"] == ["NVDA"]
            assert user_a.post("/api/watchlist", json={"symbol": "META"}).json()["symbols"] == ["NVDA", "META"]
            assert user_a.get("/api/watchlist").json()["symbols"] == ["NVDA", "META"]
            assert user_a.delete("/api/watchlist/META").json()["symbols"] == ["NVDA"]

            # User B (friend) registers — MUST see ZERO of User A's accounts, positions, or watchlist!
            user_b = TestClient(app)
            r_reg_b = user_b.post("/api/auth/register", json={"email": "friend@example.com", "password": "strongpassword2", "display_name": "Friend"})
            assert r_reg_b.status_code == 200
            pf_b = user_b.get("/api/portfolio").json()
            assert len(pf_b["accounts"]) == 0
            assert len(pf_b["holdings"]) == 0
            assert user_b.get("/api/portfolio/position/NET").json()["held"] is False
            assert user_b.get("/api/watchlist").json()["symbols"] == []
        finally:
            if old_dir is None:
                os.environ.pop("EXITLENS_DATA_DIR", None)
            else:
                os.environ["EXITLENS_DATA_DIR"] = old_dir
            auth_mod._fernet_singleton = None


def test_resolve_holding_sector_etfs_not_other():
    assert _resolve_holding_sector("PHYS", {"company": {"sector": None, "short_name": "Sprott Physical Gold Trust"}}) == "Precious Metals (Physical)"
    assert _resolve_holding_sector("PSLV", {"company": {"sector": None}}) == "Precious Metals (Physical)"
    assert _resolve_holding_sector("NLR", {"company": {"sector": None}}) == "Nuclear & Uranium ETF"
    assert _resolve_holding_sector("GRID", {"company": {"sector": None}}) == "Infrastructure & Grid ETF"
    assert _resolve_holding_sector("RING", {"company": {"sector": None}}) == "Metals & Mining ETF"
    assert _resolve_holding_sector("UNG", {"company": {"sector": None}}) == "Energy & Commodities ETF"
    assert _resolve_holding_sector("MSFT", {"company": {"sector": "Technology"}}) == "Technology"
