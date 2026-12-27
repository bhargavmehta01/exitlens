from __future__ import annotations

import bisect
import math
from datetime import datetime, timezone
from typing import Any

import numpy as np
import pandas as pd
from scipy import stats

from app.models import sanitize_json
from app.services.cache import get_cache
from app.services.macro import get_macro_bundle
from app.services.market_data import fetch_peer_pulse, fetch_stock_market_data
from app.services.sec_edgar import fetch_sec_financials

ANALYSIS_TTL = 1800  # 30 minutes


def _pct(a: float | None, b: float | None) -> float | None:
    if a is None or b is None or b == 0:
        return None
    return round((a / b - 1.0) * 100.0, 2)


def _clamp(val: float, lo: float = 0.0, hi: float = 100.0) -> float:
    return max(lo, min(hi, val))


def _format_money(val: float | None) -> str:
    if val is None:
        return "N/A"
    sign = "-" if val < 0 else ""
    v = abs(val)
    if v >= 1e12:
        return f"{sign}${v / 1e12:.2f}T"
    if v >= 1e9:
        return f"{sign}${v / 1e9:.2f}B"
    if v >= 1e6:
        return f"{sign}${v / 1e6:.1f}M"
    return f"{sign}${v:,.0f}"


def _classify_archetype(info: dict[str, Any], latest_gm: float | None, has_deferred: bool) -> dict[str, Any]:
    ind = (info.get("industry") or "").lower()
    sec = (info.get("sector") or "").lower()
    summary = (info.get("summary") or "").lower()

    if "bank" in ind or "credit services" in ind and "bank" in summary:
        return {
            "archetype": "Net Interest Financial",
            "monetization": "Earns net interest spread (loans & securities yields minus deposit/funding costs) plus fees.",
            "key_drivers": ["Net interest margin (NIM)", "Loan & deposit growth", "Credit loss provisions", "Capital ratios & fee income"],
        }
    if "semiconductor" in ind:
        return {
            "archetype": "Semiconductor / Compute Cycle",
            "monetization": "Designs/sells chips, accelerators, or fabless platforms tied to data-center, AI, or device capex cycles.",
            "key_drivers": ["Hyperscaler & enterprise capex", "Gross margin & product mix", "Inventory cycle & lead times", "Supply/export policy"],
        }
    if has_deferred and ("software" in ind or "cloud" in summary or "subscription" in summary or "cyber" in summary):
        return {
            "archetype": "Recurring Cloud / SaaS Platform",
            "monetization": "Sells recurring subscriptions & usage-based services billed upfront (creating deferred revenue) and recognized over contract life.",
            "key_drivers": ["Net dollar retention & expansion", "Remaining performance obligations (RPO)", "Gross & free cash flow margins", "Enterprise IT budget cycles"],
        }
    if "software" in ind or "internet" in ind or "interactive media" in ind:
        return {
            "archetype": "Digital Platform / Ecosystem",
            "monetization": "High-margin software, advertising, or marketplace ecosystem leveraging strong network effects and operating leverage.",
            "key_drivers": ["Active users / ARPU", "Ad or cloud demand elasticity", "Operating margin & buybacks", "AI monetization & capex"],
        }
    if "retail" in ind or "consumer" in sec or "apparel" in ind or "restaurants" in ind:
        return {
            "archetype": "Consumer / Retail Franchise",
            "monetization": "Drives unit volume, brand pricing power, and inventory turnover across consumer discretionary or staple spending.",
            "key_drivers": ["Same-store sales / volume", "Input cost inflation & pricing", "Inventory health", "Consumer confidence"],
        }
    if "oil" in ind or "energy" in sec:
        return {
            "archetype": "Commodity / Energy Producer",
            "monetization": "Generates cash flows tied to realized commodity prices, production volumes, and disciplined capital allocation.",
            "key_drivers": ["Crude/gas prices", "Breakeven cost per barrel", "Capex discipline & dividends", "Global supply/demand balance"],
        }
    if "health" in sec or "drug" in ind or "biotech" in ind or "medical" in ind:
        return {
            "archetype": "Healthcare / Life Sciences",
            "monetization": "Patented therapeutics, devices, or managed care services with relatively inelastic demand and long R&D cycles.",
            "key_drivers": ["Pipeline approvals & exclusivity", "Volume & reimbursement pricing", "Operating margin stability", "Regulatory/policy shifts"],
        }
    if (latest_gm or 0) >= 60:
        return {
            "archetype": "High-Margin Asset-Light Compounder",
            "monetization": "Generates high gross margins with strong cash conversion and pricing power.",
            "key_drivers": ["Revenue durability", "Margin expansion", "Free cash flow conversion", "Valuation multiple sensitivity"],
        }
    return {
        "archetype": "Diversified Operating Business",
        "monetization": "Generates revenue through goods or services sold across commercial or consumer end-markets.",
        "key_drivers": ["Top-line volume & pricing", "Operating leverage", "Balance-sheet flexibility", "Free cash flow generation"],
    }


def _extract_plain_english_summary(summary: str, max_sentences: int = 3) -> str:
    if not summary:
        return "Business description unavailable for this ticker."
    parts = [s.strip() for s in summary.replace("\n", " ").split(". ") if s.strip()]
    picked = parts[:max_sentences]
    text = ". ".join(picked)
    if text and not text.endswith("."):
        text += "."
    return text


def _build_quarters_and_business_model(
    info: dict[str, Any],
    sec: dict[str, Any] | None,
    yf_quarters: list[dict[str, Any]],
    macro_monthly: list[dict[str, Any]],
) -> dict[str, Any]:
    quarters = (sec.get("quarters") if sec and sec.get("quarters") else yf_quarters) or []
    source = "SEC EDGAR (XBRL)" if (sec and sec.get("quarters")) else "Yahoo Finance"

    # Enrich quarters with margins, YoY revenue growth, and EFFR at quarter end
    effr_by_month = {m["month"]: m.get("effr") for m in macro_monthly}
    rev_by_q = {q["date"]: q.get("revenue") for q in quarters if q.get("revenue") is not None}

    def _find_yoy_val(q_date: str, key: str) -> float | None:
        dt = datetime.strptime(q_date, "%Y-%m-%d")
        best = None
        best_diff = 25
        for q in quarters:
            v = q.get(key)
            if v is None:
                continue
            qdt = datetime.strptime(q["date"], "%Y-%m-%d")
            diff = abs((dt - qdt).days - 365)
            if diff < best_diff:
                best_diff = diff
                best = v
        return best

    enriched_q = []
    for q in quarters:
        rev = q.get("revenue")
        gp = q.get("gross_profit")
        oi = q.get("operating_income")
        fcf = q.get("fcf")
        sbc = q.get("sbc")
        prev_rev = _find_yoy_val(q["date"], "revenue")
        ym = q["date"][:7]
        effr_val = effr_by_month.get(ym)
        i_inc = q.get("interest_income")
        i_exp = q.get("interest_expense")
        net_int = None
        if i_inc is not None or i_exp is not None:
            net_int = (i_inc or 0.0) - (i_exp or 0.0)

        enriched_q.append(
            {
                **q,
                "label": f"{q['date'][:4]} Q{((int(q['date'][5:7]) - 1) // 3) + 1}",
                "gross_margin_pct": round(gp / rev * 100.0, 1) if (gp is not None and rev and rev > 0) else None,
                "op_margin_pct": round(oi / rev * 100.0, 1) if (oi is not None and rev and rev > 0) else None,
                "fcf_margin_pct": round(fcf / rev * 100.0, 1) if (fcf is not None and rev and rev > 0) else None,
                "sbc_pct_rev": round(sbc / rev * 100.0, 1) if (sbc is not None and rev and rev > 0) else None,
                "rev_yoy_pct": _pct(rev, prev_rev) if (rev is not None and prev_rev is not None and prev_rev > 0) else None,
                "net_interest": net_int,
                "effr": effr_val,
            }
        )

    # TTM metrics from last 4 quarters when available
    last4 = enriched_q[-4:] if len(enriched_q) >= 4 else enriched_q

    def _ttm(field: str) -> float | None:
        vals = [q[field] for q in last4 if q.get(field) is not None]
        if not vals:
            return None
        return float(sum(vals)) * (4.0 / len(vals)) if len(vals) < 4 else float(sum(vals))

    ttm_rev = _ttm("revenue")
    ttm_gp = _ttm("gross_profit")
    ttm_oi = _ttm("operating_income")
    ttm_fcf = _ttm("fcf")
    ttm_sbc = _ttm("sbc")
    ttm_int_inc = _ttm("interest_income")
    ttm_int_exp = _ttm("interest_expense")

    # Latest balance sheet snapshot (prefer last quarter that actually has the metric, fallback to yfinance info)
    def _latest_q_val(field: str) -> float | None:
        for q in reversed(enriched_q):
            if q.get(field) is not None:
                return float(q[field])
        return None

    latest_cash = _latest_q_val("cash_and_st")
    if latest_cash is None:
        latest_cash = info.get("total_cash")
    latest_debt = _latest_q_val("total_debt")
    if latest_debt is None:
        latest_debt = info.get("total_debt")
    net_cash = (latest_cash - (latest_debt or 0.0)) if latest_cash is not None else None

    gross_margin = (ttm_gp / ttm_rev * 100.0) if (ttm_gp is not None and ttm_rev and ttm_rev > 0) else (
        info.get("gross_margin") * 100.0 if info.get("gross_margin") is not None else None
    )
    op_margin = (ttm_oi / ttm_rev * 100.0) if (ttm_oi is not None and ttm_rev and ttm_rev > 0) else (
        info.get("operating_margin") * 100.0 if info.get("operating_margin") is not None else None
    )
    fcf_margin = (ttm_fcf / ttm_rev * 100.0) if (ttm_fcf is not None and ttm_rev and ttm_rev > 0) else (
        (info["free_cashflow"] / ttm_rev * 100.0) if (info.get("free_cashflow") and ttm_rev and ttm_rev > 0) else None
    )
    sbc_pct = (ttm_sbc / ttm_rev * 100.0) if (ttm_sbc is not None and ttm_rev and ttm_rev > 0) else None

    latest_rev_yoy = None
    for q in reversed(enriched_q):
        if q.get("rev_yoy_pct") is not None:
            latest_rev_yoy = q["rev_yoy_pct"]
            break
    if latest_rev_yoy is None and info.get("revenue_growth") is not None:
        latest_rev_yoy = round(info["revenue_growth"] * 100.0, 1)

    rule_of_40 = None
    if latest_rev_yoy is not None and fcf_margin is not None:
        rule_of_40 = round(latest_rev_yoy + fcf_margin, 1)

    # Average cash & debt across last 4 quarters for implied yield / borrowing cost
    cash_vals_4 = [q["cash_and_st"] for q in last4 if q.get("cash_and_st") is not None]
    debt_vals_4 = [q["total_debt"] for q in last4 if q.get("total_debt") is not None]
    avg_cash = sum(cash_vals_4) / len(cash_vals_4) if cash_vals_4 else latest_cash
    avg_debt = sum(debt_vals_4) / len(debt_vals_4) if debt_vals_4 else latest_debt

    implied_cash_yield = (
        round((ttm_int_inc / avg_cash) * 100.0, 2)
        if (ttm_int_inc is not None and avg_cash and avg_cash > 1e7)
        else None
    )
    implied_debt_cost = (
        round((ttm_int_exp / avg_debt) * 100.0, 2)
        if (ttm_int_exp is not None and avg_debt and avg_debt > 1e7)
        else None
    )

    # Historical comparison: low-rate era (2020-2021) vs high-rate era (2023+)
    low_rate_inc = [q["interest_income"] for q in enriched_q if q["date"][:4] in ("2020", "2021") and q.get("interest_income") is not None]
    high_rate_inc = [q["interest_income"] for q in enriched_q if q["date"][:4] >= "2023" and q.get("interest_income") is not None]
    low_rate_avg_q_inc = sum(low_rate_inc) / len(low_rate_inc) if low_rate_inc else None
    high_rate_avg_q_inc = sum(high_rate_inc) / len(high_rate_inc) if high_rate_inc else None

    ttm_net_interest = None
    if ttm_int_inc is not None or ttm_int_exp is not None:
        ttm_net_interest = (ttm_int_inc or 0.0) - (ttm_int_exp or 0.0)

    # Estimate annual impact of +100 bps short-term rate move on cash vs interest expense
    # Conservative assumption: cash & short-term securities reprice ~100%, fixed debt does not immediately reprice
    est_100bps_impact = round((latest_cash or 0.0) * 0.01, 0) if latest_cash is not None else None
    if latest_debt and latest_debt > (latest_cash or 0.0) * 1.5 and implied_debt_cost and implied_debt_cost >= 4.0:
        # Likely some floating exposure — deduct 25% of debt as floating sensitivity estimate
        est_100bps_impact = round(((latest_cash or 0.0) - latest_debt * 0.25) * 0.01, 0)

    ind_lower = (info.get("industry") or "").lower()
    is_bank = "bank" in ind_lower

    if is_bank:
        rate_effect = "mixed_nim"
        rate_label = "NIM Spread Sensitive (Bank)"
        rate_headline = "Banks earn wider spreads on assets as rates rise, offset by rising deposit funding costs and credit risk."
        rate_explanation = (
            f"As a banking institution, {info.get('shortName') or info.get('longName')} does not follow the typical corporate cash-minus-debt dynamic. "
            "Moderate rate hikes can expand net interest margins when loans reprice faster than deposits, while rapid inversions or prolonged high rates raise funding costs and loan loss provisions."
        )
    elif (net_cash is not None and net_cash > 0 and (ttm_net_interest is None or ttm_net_interest > 0)) and (
        (ttm_int_inc or 0.0) >= (ttm_int_exp or 0.0) * 1.15
    ):
        rate_effect = "tailwind"
        rate_label = "Rate-Hike Cash-Flow Tailwind"
        inc_str = _format_money(ttm_int_inc) if ttm_int_inc is not None else "meaningful interest income"
        exp_str = _format_money(ttm_int_exp) if ttm_int_exp is not None else "$0"
        yield_str = f" (~{implied_cash_yield:.2f}% implied yield)" if implied_cash_yield is not None else ""
        debt_str = f" vs ~{implied_debt_cost:.2f}% implied debt cost" if implied_debt_cost is not None else ""
        jump_str = ""
        if low_rate_avg_q_inc is not None and high_rate_avg_q_inc is not None and high_rate_avg_q_inc > low_rate_avg_q_inc * 1.5 and low_rate_avg_q_inc > 0:
            jump_str = (
                f" Average quarterly interest/investment income jumped from {_format_money(low_rate_avg_q_inc)} "
                f"in 2020–21 to {_format_money(high_rate_avg_q_inc)} since 2023."
            )
        rate_headline = (
            f"Net cash of {_format_money(net_cash)} turns higher short-term rates into real interest income."
        )
        rate_explanation = (
            f"On the balance sheet, higher interest rates act as a cash-flow tailwind: TTM interest/investment income is {inc_str}{yield_str} "
            f"against TTM interest expense of {exp_str}{debt_str}, producing net interest income of {_format_money(ttm_net_interest)}."
            f"{jump_str} Watch the trade-off though: even when cash flows benefit from hikes, equity valuation multiples (especially high P/S growth stocks) can still compress if long-term 10Y yields spike."
        )
    elif (net_cash is not None and net_cash < 0) and ((ttm_int_exp or 0.0) > (ttm_int_inc or 0.0) * 1.5):
        rate_effect = "headwind"
        rate_label = "Rate-Hike Cash-Flow Headwind"
        rate_headline = f"Net debt of {_format_money(abs(net_cash))} means higher rates lift refinancing and interest costs."
        rate_explanation = (
            f"With {_format_money(latest_debt)} in total debt vs {_format_money(latest_cash)} in cash and marketable securities, "
            f"TTM interest expense ({_format_money(ttm_int_exp)}) exceeds interest income ({_format_money(ttm_int_inc)}). "
            "Sustained high rates weigh on net income and free cash flow as maturing debt refinances at higher coupons."
        )
    else:
        rate_effect = "neutral"
        rate_label = "Balanced Rate Exposure"
        rate_headline = "Cash interest income and debt service costs are roughly balanced."
        rate_explanation = (
            f"Total cash & marketable securities ({_format_money(latest_cash)}) and total debt ({_format_money(latest_debt)}) leave "
            f"net interest income at {_format_money(ttm_net_interest)} TTM. Macro rate shifts affect this stock primarily through valuation multiples and end-customer demand rather than net interest expense."
        )

    # For very long-duration stocks note multiple compression tension explicitly
    ev_rev = info.get("ev_to_revenue")
    fwd_pe = info.get("forward_pe")
    valuation_tension = None
    if (ev_rev and ev_rev >= 12) or (fwd_pe and fwd_pe >= 40):
        valuation_tension = (
            "High-multiple stock: Cash flows may benefit from rate hikes, but valuation multiples are still sensitive to sharp spikes in 10Y Treasury yields."
        )

    has_deferred = any((q.get("deferred_revenue") or 0) > 0 for q in enriched_q[-4:])
    arch = _classify_archetype(info, gross_margin, has_deferred)

    return {
        "source": source,
        "sic_description": sec.get("sic_description") if sec else None,
        "archetype": arch["archetype"],
        "monetization": arch["monetization"],
        "key_drivers": arch["key_drivers"],
        "plain_english_summary": _extract_plain_english_summary(info.get("summary", ""), 4),
        "unit_economics": {
            "ttm_revenue": ttm_rev,
            "ttm_gross_profit": ttm_gp,
            "ttm_operating_income": ttm_oi,
            "ttm_fcf": ttm_fcf or info.get("free_cashflow"),
            "revenue_growth_yoy_pct": latest_rev_yoy,
            "gross_margin_pct": round(gross_margin, 1) if gross_margin is not None else None,
            "operating_margin_pct": round(op_margin, 1) if op_margin is not None else None,
            "fcf_margin_pct": round(fcf_margin, 1) if fcf_margin is not None else None,
            "sbc_pct_rev": round(sbc_pct, 1) if sbc_pct is not None else None,
            "rule_of_40": rule_of_40,
            "cash_to_debt_ratio": round(latest_cash / latest_debt, 2) if (latest_cash is not None and latest_debt and latest_debt > 0) else None,
        },
        "rate_cashflow_mechanics": {
            "rate_cashflow_effect": rate_effect,
            "label": rate_label,
            "headline": rate_headline,
            "explanation": rate_explanation,
            "valuation_tension": valuation_tension,
            "cash_and_st": latest_cash,
            "total_debt": latest_debt,
            "net_cash": net_cash,
            "ttm_interest_income": ttm_int_inc,
            "ttm_interest_expense": ttm_int_exp,
            "ttm_net_interest": ttm_net_interest,
            "implied_cash_yield_pct": implied_cash_yield,
            "implied_debt_cost_pct": implied_debt_cost,
            "est_100bps_annual_impact": est_100bps_impact,
            "low_rate_avg_q_int_income": low_rate_avg_q_inc,
            "high_rate_avg_q_int_income": high_rate_avg_q_inc,
        },
        "quarterly_history": enriched_q[-16:],
        "tags_used": sec.get("tags_used") if sec else None,
        "recent_filings": sec.get("recent_filings", [])[:8] if sec else [],
        "all_quarters": enriched_q,  # stripped before returning to client
    }


def _compute_technicals_and_seasonality(prices: list[dict[str, Any]]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    df = pd.DataFrame(prices)
    df["date"] = pd.to_datetime(df["date"])
    df = df.sort_values("date").reset_index(drop=True)
    closes = df["close"].astype(float)

    df["sma50"] = closes.rolling(50).mean()
    df["sma200"] = closes.rolling(200).mean()

    # RSI-14 (Wilder-style EMA)
    delta = closes.diff()
    gain = delta.clip(lower=0).ewm(alpha=1 / 14, min_periods=14, adjust=False).mean()
    loss = (-delta.clip(upper=0)).ewm(alpha=1 / 14, min_periods=14, adjust=False).mean()
    rs = gain / loss.replace(0, np.nan)
    rsi = 100 - (100 / (1 + rs))

    last_close = float(closes.iloc[-1])
    prev_close = float(closes.iloc[-2]) if len(closes) >= 2 else last_close
    sma50 = float(df["sma50"].iloc[-1]) if pd.notna(df["sma50"].iloc[-1]) else None
    sma200 = float(df["sma200"].iloc[-1]) if pd.notna(df["sma200"].iloc[-1]) else None
    rsi14 = float(rsi.iloc[-1]) if pd.notna(rsi.iloc[-1]) else None

    def _trailing_ret(days: int) -> float | None:
        if len(closes) <= days:
            return None
        return round((last_close / float(closes.iloc[-1 - days]) - 1.0) * 100.0, 2)

    lookback_1y = closes.iloc[-252:] if len(closes) >= 252 else closes
    high_52w = float(lookback_1y.max())
    low_52w = float(lookback_1y.min())

    # Max drawdowns
    roll_max_1y = lookback_1y.cummax()
    max_dd_1y = float(((lookback_1y / roll_max_1y) - 1.0).min() * 100.0)
    roll_max_5y = closes.cummax()
    max_dd_5y = float(((closes / roll_max_5y) - 1.0).min() * 100.0)

    daily_ret = closes.pct_change().dropna()
    ann_vol = float(daily_ret.tail(252).std() * math.sqrt(252) * 100.0) if len(daily_ret) >= 20 else None

    # Monthly seasonality (Jan-Dec)
    df_m = df.set_index("date")["close"].resample("ME").last().pct_change().dropna() * 100.0
    month_names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    seasonality = []
    for m_idx in range(1, 13):
        vals = df_m[df_m.index.month == m_idx]
        if len(vals) == 0:
            seasonality.append({"month": month_names[m_idx - 1], "avg_return_pct": 0.0, "win_rate_pct": 0.0, "samples": 0})
        else:
            seasonality.append(
                {
                    "month": month_names[m_idx - 1],
                    "avg_return_pct": round(float(vals.mean()), 2),
                    "win_rate_pct": round(float((vals > 0).mean() * 100.0), 0),
                    "samples": int(len(vals)),
                }
            )

    # Enrich price history with SMA50/200 for chart
    price_series = []
    for i, row in df.iterrows():
        price_series.append(
            {
                "date": row["date"].strftime("%Y-%m-%d"),
                "close": round(float(row["close"]), 2),
                "volume": int(row["volume"]),
                "sma50": round(float(row["sma50"]), 2) if pd.notna(row["sma50"]) else None,
                "sma200": round(float(row["sma200"]), 2) if pd.notna(row["sma200"]) else None,
            }
        )

    technicals = {
        "price": round(last_close, 2),
        "day_change_pct": round((last_close / prev_close - 1.0) * 100.0, 2) if prev_close else 0.0,
        "sma50": round(sma50, 2) if sma50 is not None else None,
        "sma200": round(sma200, 2) if sma200 is not None else None,
        "pct_vs_sma50": _pct(last_close, sma50),
        "pct_vs_sma200": _pct(last_close, sma200),
        "rsi14": round(rsi14, 1) if rsi14 is not None else None,
        "high_52w": round(high_52w, 2),
        "low_52w": round(low_52w, 2),
        "pct_from_52w_high": _pct(last_close, high_52w),
        "pct_from_52w_low": _pct(last_close, low_52w),
        "ret_1m_pct": _trailing_ret(21),
        "ret_3m_pct": _trailing_ret(63),
        "ret_6m_pct": _trailing_ret(126),
        "ret_1y_pct": _trailing_ret(252),
        "ret_3y_pct": _trailing_ret(756),
        "max_dd_1y_pct": round(max_dd_1y, 1),
        "max_dd_5y_pct": round(max_dd_5y, 1),
        "ann_volatility_pct": round(ann_vol, 1) if ann_vol is not None else None,
        "price_series": price_series,
    }
    return technicals, seasonality


def _compute_macro_analysis(
    prices: list[dict[str, Any]],
    macro: dict[str, Any],
    rate_mechanics: dict[str, Any],
    symbol: str,
) -> dict[str, Any]:
    df = pd.DataFrame(prices)
    df["date"] = pd.to_datetime(df["date"])
    df = df.set_index("date").sort_index()
    stock_m = df["close"].resample("ME").last()
    stock_m.index = stock_m.index.strftime("%Y-%m")
    stock_ret = stock_m.pct_change() * 100.0

    macro_df = pd.DataFrame(macro.get("monthly", []))
    if macro_df.empty:
        return {"available": False}
    macro_df = macro_df.sort_values("month").set_index("month")
    macro_df["spx_ret"] = macro_df["spx"].pct_change() * 100.0
    macro_df["d_10y"] = macro_df["us10y"].diff()
    macro_df["d_effr"] = macro_df["effr"].diff()
    macro_df["d_effr_3m"] = macro_df["effr"].diff(3)
    macro_df["d_cpi"] = macro_df["cpi_yoy"].diff()

    joined = macro_df.join(stock_ret.rename("stock_ret"), how="inner").dropna(subset=["stock_ret", "spx_ret"])
    joined = joined.copy()

    # OLS Multiple Regression: stock_ret ~ alpha + b_spx * spx_ret + b_10y * d_10y + b_cpi * d_cpi
    reg_df = joined.dropna(subset=["stock_ret", "spx_ret", "d_10y", "d_cpi"])
    ols_result: dict[str, Any] = {
        "n_months": int(len(reg_df)),
        "beta_spx": None,
        "beta_10y_per_100bps": None,
        "beta_cpi_per_1pp": None,
        "r_squared": None,
        "p_10y": None,
        "p_cpi": None,
    }
    if len(reg_df) >= 18:
        X = np.column_stack(
            [
                np.ones(len(reg_df)),
                reg_df["spx_ret"].to_numpy(dtype=float),
                reg_df["d_10y"].to_numpy(dtype=float),
                reg_df["d_cpi"].to_numpy(dtype=float),
            ]
        )
        y = reg_df["stock_ret"].to_numpy(dtype=float)
        coef, _, _, _ = np.linalg.lstsq(X, y, rcond=None)
        y_hat = X @ coef
        resid = y - y_hat
        ss_res = float(np.sum(resid ** 2))
        ss_tot = float(np.sum((y - np.mean(y)) ** 2))
        r2 = 1.0 - (ss_res / ss_tot) if ss_tot > 0 else 0.0
        dof = max(len(y) - X.shape[1], 1)
        sigma2 = ss_res / dof
        try:
            cov = sigma2 * np.linalg.inv(X.T @ X)
            se = np.sqrt(np.maximum(np.diag(cov), 1e-12))
            t_stats = coef / se
            p_vals = [float(2 * (1 - stats.t.cdf(abs(t), dof))) for t in t_stats]
        except Exception:
            p_vals = [None, None, None, None]

        ols_result = {
            "n_months": int(len(reg_df)),
            "alpha_monthly_pct": round(float(coef[0]), 2),
            "beta_spx": round(float(coef[1]), 2),
            "beta_10y_per_100bps": round(float(coef[2]), 2),
            "beta_cpi_per_1pp": round(float(coef[3]), 2),
            "r_squared": round(float(r2), 2),
            "p_10y": round(p_vals[2], 3) if p_vals[2] is not None else None,
            "p_cpi": round(p_vals[3], 3) if p_vals[3] is not None else None,
        }

    # Pairwise correlations
    def _corr(col: str) -> float | None:
        sub = joined[["stock_ret", col]].dropna()
        if len(sub) < 12:
            return None
        r, _ = stats.pearsonr(sub["stock_ret"], sub[col])
        return round(float(r), 2) if not math.isnan(r) else None

    correlations = {
        "spx": _corr("spx_ret"),
        "d_10y": _corr("d_10y"),
        "d_effr": _corr("d_effr"),
        "d_cpi": _corr("d_cpi"),
        "cpi_level": _corr("cpi_yoy"),
        "vix": _corr("vix"),
    }

    # Regime performance helper
    def _regime_stats(mask: pd.Series, label: str) -> dict[str, Any]:
        vals = joined.loc[mask, "stock_ret"].dropna()
        n = int(len(vals))
        if n == 0:
            return {"regime": label, "months": 0, "ann_return_pct": None, "median_monthly_pct": None, "win_rate_pct": None}
        avg_m = float(vals.mean()) / 100.0
        ann = ((1.0 + max(avg_m, -0.5)) ** 12 - 1.0) * 100.0
        return {
            "regime": label,
            "months": n,
            "ann_return_pct": round(ann, 1),
            "median_monthly_pct": round(float(vals.median()), 2),
            "win_rate_pct": round(float((vals > 0).mean() * 100.0), 0),
        }

    rate_regimes = [
        _regime_stats(joined["d_effr_3m"].fillna(0) >= 0.15, "Rising Rates"),
        _regime_stats((joined["d_effr_3m"].fillna(0).abs() < 0.15) & (joined["effr"].fillna(0) >= 3.5), "Peak / Higher-for-Longer"),
        _regime_stats(joined["d_effr_3m"].fillna(0) <= -0.15, "Falling / Cutting Rates"),
    ]
    # Include Low/Steady if it has observations
    low_steady = _regime_stats((joined["d_effr_3m"].fillna(0).abs() < 0.15) & (joined["effr"].fillna(0) < 3.5), "Low / Steady Rates")
    if low_steady["months"] > 0:
        rate_regimes.append(low_steady)

    cpi_regimes = [
        _regime_stats(joined["cpi_yoy"] < 2.5, "Low (<2.5%)"),
        _regime_stats((joined["cpi_yoy"] >= 2.5) & (joined["cpi_yoy"] <= 4.0), "Moderate (2.5%–4.0%)"),
        _regime_stats(joined["cpi_yoy"] > 4.0, "Elevated (>4.0%)"),
    ]
    vix_regimes = [
        _regime_stats(joined["vix"] < 16, "Calm (<16)"),
        _regime_stats((joined["vix"] >= 16) & (joined["vix"] <= 24), "Normal (16–24)"),
        _regime_stats(joined["vix"] > 24, "Stress (>24)"),
    ]

    # Rolling 6M correlation with delta 10Y yield
    roll_corr_series = []
    if len(joined) >= 8:
        rc = joined["stock_ret"].rolling(6).corr(joined["d_10y"])
        for ym, val in rc.dropna().items():
            roll_corr_series.append({"month": str(ym), "corr_10y": round(float(val), 2)})

    # Aligned monthly overlay chart series (indexed stock & SPX to 100)
    first_close_m = float(stock_m.loc[stock_m.index.isin(joined.index)].iloc[0]) if len(joined) else 1.0
    first_spx_m = float(joined["spx"].iloc[0]) if len(joined) and joined["spx"].iloc[0] else 1.0
    monthly_overlay = []
    for ym, row in joined.iterrows():
        sc = stock_m.get(ym)
        monthly_overlay.append(
            {
                "month": str(ym),
                "stock_idx": round(float(sc) / first_close_m * 100.0, 1) if sc is not None else None,
                "spx_idx": round(float(row["spx"]) / first_spx_m * 100.0, 1) if pd.notna(row["spx"]) else None,
                "effr": round(float(row["effr"]), 2) if pd.notna(row["effr"]) else None,
                "us10y": round(float(row["us10y"]), 2) if pd.notna(row["us10y"]) else None,
                "cpi_yoy": round(float(row["cpi_yoy"]), 2) if pd.notna(row["cpi_yoy"]) else None,
                "stock_ret": round(float(row["stock_ret"]), 2),
            }
        )

    # Derive concrete plain-English macro patterns
    patterns: list[str] = []
    b10 = ols_result.get("beta_10y_per_100bps")
    bcpi = ols_result.get("beta_cpi_per_1pp")
    bspx = ols_result.get("beta_spx")
    snap = macro.get("snapshot", {})

    if b10 is not None:
        direction = "falls" if b10 < 0 else "rises"
        patterns.append(
            f"10Y Yield Sensitivity: Holding the S&P 500 constant, a +100 bps spike in the 10Y Treasury yield corresponds to {symbol} moving {b10:+.1f}%/month on average (stock {direction} with higher long-term yields; p={ols_result['p_10y']})."
        )
    if bspx is not None:
        patterns.append(
            f"Market Beta: {symbol}'s 5Y monthly beta vs the S&P 500 is {bspx:.2f} (macro model R² = {ols_result['r_squared']:.2f})."
        )
    if rate_mechanics.get("rate_cashflow_effect") == "tailwind" and (b10 is not None and b10 < -1.0):
        patterns.append(
            "Cash-Flow vs Valuation Paradox: Rising rates boost interest income on the balance sheet (real cash-flow tailwind), yet historical equity returns still dipped during sharp 10Y yield spikes due to multiple compression."
        )
    # Best/worst rate regime
    valid_rate = [r for r in rate_regimes if r["months"] >= 3 and r["ann_return_pct"] is not None]
    if valid_rate:
        best_r = max(valid_rate, key=lambda x: x["ann_return_pct"])
        worst_r = min(valid_rate, key=lambda x: x["ann_return_pct"])
        patterns.append(
            f"Rate Regime Split: Best historical regime was '{best_r['regime']}' ({best_r['ann_return_pct']:+.1f}% annualized, {best_r['win_rate_pct']:.0f}% positive months) vs '{worst_r['regime']}' ({worst_r['ann_return_pct']:+.1f}% annualized)."
        )
    if bcpi is not None and abs(bcpi) >= 0.5:
        patterns.append(
            f"Inflation (CPI) Beta: Each +1.0 pp monthly jump in headline CPI YoY correlates with {bcpi:+.1f}% excess monthly move (p={ols_result['p_cpi']}). Current CPI regime: {snap.get('cpi_regime')}."
        )

    return {
        "available": True,
        "snapshot": snap,
        "ols": ols_result,
        "correlations": correlations,
        "rate_regimes": rate_regimes,
        "cpi_regimes": cpi_regimes,
        "vix_regimes": vix_regimes,
        "rolling_corr_10y": roll_corr_series,
        "monthly_overlay": monthly_overlay,
        "derived_patterns": patterns,
    }


def _compute_earnings_playbook(
    prices: list[dict[str, Any]],
    yahoo_earnings: list[dict[str, Any]],
    sec_8k_dates: list[str],
    calendar: dict[str, Any],
) -> dict[str, Any]:
    dates = [p["date"] for p in prices]
    closes = [p["close"] for p in prices]
    today_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")

    # Merge Yahoo earnings_dates (past) + SEC 8-K Item 2.02 dates, dedup within ±4 days
    merged: list[dict[str, Any]] = []
    for e in yahoo_earnings:
        d = e["date"]
        if d > today_str:
            continue
        merged.append({**e})

    for s_date in sec_8k_dates:
        if s_date > today_str or s_date < (dates[0] if dates else "2020-01-01"):
            continue
        sdt = datetime.strptime(s_date, "%Y-%m-%d")
        if any(abs((datetime.strptime(m["date"], "%Y-%m-%d") - sdt).days) <= 5 for m in merged):
            continue
        merged.append(
            {
                "date": s_date,
                "eps_estimate": None,
                "eps_actual": None,
                "surprise_pct": None,
                "source": "sec_8k",
            }
        )

    merged.sort(key=lambda x: x["date"], reverse=True)

    events = []
    for m in merged:
        d = m["date"]
        if not dates or d < dates[0]:
            continue
        idx = bisect.bisect_left(dates, d)
        if idx >= len(dates):
            continue
        base_close = closes[idx]
        pre_10 = _pct(base_close, closes[idx - 10]) if idx >= 10 else None
        pre_5 = _pct(base_close, closes[idx - 5]) if idx >= 5 else None
        post_1 = _pct(closes[idx + 1], base_close) if idx + 1 < len(closes) else None
        post_5 = _pct(closes[idx + 5], base_close) if idx + 5 < len(closes) else None
        post_20 = _pct(closes[idx + 20], base_close) if idx + 20 < len(closes) else None
        events.append(
            {
                "date": dates[idx],
                "reported_date": d,
                "close": round(base_close, 2),
                "eps_estimate": round(m["eps_estimate"], 2) if m.get("eps_estimate") is not None else None,
                "eps_actual": round(m["eps_actual"], 2) if m.get("eps_actual") is not None else None,
                "surprise_pct": round(m["surprise_pct"], 2) if m.get("surprise_pct") is not None else None,
                "beat": (m["surprise_pct"] > 0) if m.get("surprise_pct") is not None else None,
                "pre_10d_pct": pre_10,
                "pre_5d_pct": pre_5,
                "post_1d_pct": post_1,
                "post_5d_pct": post_5,
                "post_20d_pct": post_20,
                "source": m.get("source"),
            }
        )

    events = events[:18]

    def _avg(vals: list[float | None]) -> float | None:
        clean = [v for v in vals if v is not None]
        return round(sum(clean) / len(clean), 2) if clean else None

    with_beat = [e for e in events if e["beat"] is not None]
    beats = [e for e in with_beat if e["beat"] is True]
    misses = [e for e in with_beat if e["beat"] is False]

    beat_rate = round(len(beats) / len(with_beat) * 100.0, 0) if with_beat else None
    avg_pre10 = _avg([e["pre_10d_pct"] for e in events])
    avg_post1 = _avg([e["post_1d_pct"] for e in events])
    avg_post5 = _avg([e["post_5d_pct"] for e in events])
    avg_beat_post1 = _avg([e["post_1d_pct"] for e in beats])
    avg_miss_post1 = _avg([e["post_1d_pct"] for e in misses])

    sell_the_news_count = sum(
        1 for e in beats if (e["pre_10d_pct"] or 0) > 2.0 and ((e["post_1d_pct"] or 0) < 0 or (e["post_5d_pct"] or 0) < -1.0)
    )
    sell_the_news_flag = len(beats) >= 3 and (sell_the_news_count / max(len(beats), 1)) >= 0.4

    # Next earnings date countdown
    next_date = calendar.get("next_earnings_date")
    is_est = calendar.get("is_estimate", True)
    if not next_date and sec_8k_dates:
        try:
            last_8k = datetime.strptime(sec_8k_dates[0], "%Y-%m-%d")
            est_next = last_8k + pd.Timedelta(days=91)
            next_date = est_next.strftime("%Y-%m-%d")
            is_est = True
        except Exception:
            pass

    days_to_earn = None
    if next_date:
        try:
            ndt = datetime.strptime(next_date[:10], "%Y-%m-%d").replace(tzinfo=timezone.utc)
            days_to_earn = (ndt - datetime.now(timezone.utc)).days
        except Exception:
            pass

    is_imminent = days_to_earn is not None and -2 <= days_to_earn <= 35

    return {
        "next_earnings": {
            "date": next_date,
            "is_estimate": is_est,
            "days_away": days_to_earn,
            "is_imminent": is_imminent,
            "eps_avg": calendar.get("eps_avg"),
            "eps_low": calendar.get("eps_low"),
            "eps_high": calendar.get("eps_high"),
            "rev_avg": calendar.get("rev_avg"),
            "rev_low": calendar.get("rev_low"),
            "rev_high": calendar.get("rev_high"),
        },
        "summary": {
            "events_analyzed": len(events),
            "beat_rate_pct": beat_rate,
            "avg_pre_10d_pct": avg_pre10,
            "avg_post_1d_pct": avg_post1,
            "avg_post_5d_pct": avg_post5,
            "avg_beat_post_1d_pct": avg_beat_post1,
            "avg_miss_post_1d_pct": avg_miss_post1,
            "sell_the_news_count": sell_the_news_count,
            "sell_the_news_flag": sell_the_news_flag,
        },
        "events": list(reversed(events)),  # chronological for charts
    }


def _compute_unclaimed_revenue(all_quarters: list[dict[str, Any]]) -> dict[str, Any]:
    rows = []
    for i, q in enumerate(all_quarters):
        def_rev = q.get("deferred_revenue")
        def_curr = q.get("deferred_revenue_current")
        rpo = q.get("rpo")
        rev = q.get("revenue")
        # Implied billings = Revenue + QoQ change in total deferred revenue
        billings = None
        if rev is not None and def_rev is not None and i > 0 and all_quarters[i - 1].get("deferred_revenue") is not None:
            prev_dt = datetime.strptime(all_quarters[i - 1]["date"], "%Y-%m-%d")
            curr_dt = datetime.strptime(q["date"], "%Y-%m-%d")
            if 60 <= (curr_dt - prev_dt).days <= 125:
                billings = rev + (def_rev - all_quarters[i - 1]["deferred_revenue"])
        rows.append(
            {
                "date": q["date"],
                "label": q["label"],
                "revenue": rev,
                "deferred_revenue": def_rev,
                "deferred_revenue_current": def_curr,
                "rpo": rpo,
                "implied_billings": billings,
                "backlog_coverage_x": round(def_rev / rev, 2) if (def_rev is not None and rev and rev > 0) else None,
            }
        )

    # YoY growth helper across rows
    def _find_yoy(idx: int, field: str) -> float | None:
        curr_dt = datetime.strptime(rows[idx]["date"], "%Y-%m-%d")
        for j in range(idx - 1, -1, -1):
            jdt = datetime.strptime(rows[j]["date"], "%Y-%m-%d")
            if abs((curr_dt - jdt).days - 365) <= 25:
                return rows[j].get(field)
        return None

    for i, r in enumerate(rows):
        for fld, out_k in (
            ("revenue", "rev_yoy_pct"),
            ("deferred_revenue", "deferred_yoy_pct"),
            ("rpo", "rpo_yoy_pct"),
            ("implied_billings", "billings_yoy_pct"),
        ):
            prev = _find_yoy(i, fld)
            r[out_k] = _pct(r.get(fld), prev) if (r.get(fld) is not None and prev is not None and prev > 0) else None

    has_deferred = any(r.get("deferred_revenue") is not None for r in rows[-6:])
    has_rpo = any(r.get("rpo") is not None for r in rows[-6:])

    if not has_deferred and not has_rpo:
        return {
            "available": False,
            "verdict": "not_applicable",
            "headline": "This company does not report material deferred revenue or remaining performance obligations (RPO) in SEC XBRL.",
            "explanation": "Non-subscription businesses typically recognize revenue upon delivery rather than collecting upfront multi-quarter contracts.",
            "series": [],
        }

    latest_def = next((r for r in reversed(rows) if r.get("deferred_revenue") is not None), None)
    latest_rpo = next((r for r in reversed(rows) if r.get("rpo") is not None), None)
    latest_bill = next((r for r in reversed(rows) if r.get("implied_billings") is not None), None)

    def_g = latest_def.get("deferred_yoy_pct") if latest_def else None
    rev_g = latest_def.get("rev_yoy_pct") if latest_def else None
    rpo_g = latest_rpo.get("rpo_yoy_pct") if latest_rpo else None
    bill_g = latest_bill.get("billings_yoy_pct") if latest_bill else None

    # Compare leading backlog growth against recognized revenue growth
    lead_g = rpo_g if rpo_g is not None else (def_g if def_g is not None else bill_g)
    if lead_g is not None and rev_g is not None:
        if lead_g >= rev_g + 3.0:
            verdict = "building"
            headline = f"Unclaimed revenue is building faster than sales ({lead_g:+.1f}% vs {rev_g:+.1f}% YoY revenue)."
            explanation = "Contracted backlog (RPO / deferred revenue) is outpacing recognized revenue — a constructive forward indicator ahead of earnings."
        elif lead_g <= rev_g - 5.0:
            verdict = "decelerating"
            headline = f"Watch out: backlog growth ({lead_g:+.1f}% YoY) is lagging recognized revenue ({rev_g:+.1f}% YoY)."
            explanation = "Deferred revenue or RPO growing slower than recognized revenue can signal softening new bookings before it shows up in headline EPS."
        else:
            verdict = "steady"
            headline = f"Backlog is tracking recognized revenue ({lead_g:+.1f}% vs {rev_g:+.1f}% YoY)."
            explanation = "Unclaimed revenue growth is broadly in line with top-line recognition, suggesting balanced bookings demand."
    else:
        verdict = "steady"
        headline = "Deferred revenue balance tracked below."
        explanation = "Compare quarter-over-quarter contract liabilities against revenue growth to spot demand inflection points."

    return {
        "available": True,
        "has_rpo": has_rpo,
        "verdict": verdict,
        "headline": headline,
        "explanation": explanation,
        "latest": {
            "date": latest_def["date"] if latest_def else (latest_rpo["date"] if latest_rpo else None),
            "deferred_revenue": latest_def["deferred_revenue"] if latest_def else None,
            "deferred_yoy_pct": def_g,
            "rpo": latest_rpo["rpo"] if latest_rpo else None,
            "rpo_yoy_pct": rpo_g,
            "implied_billings": latest_bill["implied_billings"] if latest_bill else None,
            "billings_yoy_pct": bill_g,
            "backlog_coverage_x": latest_def["backlog_coverage_x"] if latest_def else None,
            "rev_yoy_pct": rev_g,
        },
        "series": rows[-14:],
    }


def _compute_sell_readiness_score(
    info: dict[str, Any],
    tech: dict[str, Any],
    business: dict[str, Any],
    macro_analysis: dict[str, Any],
    earnings_pb: dict[str, Any],
    unclaimed: dict[str, Any],
    peer_pulse: dict[str, Any],
) -> dict[str, Any]:
    pillars = []

    # 1. Valuation Stretch (20%)
    val_score = 45.0
    val_notes = []
    fpe = info.get("forward_pe")
    ev_rev = info.get("ev_to_revenue")
    target = info.get("target_mean_price")
    price = tech["price"]
    if fpe is not None:
        if fpe >= 80:
            val_score = 88.0
            val_notes.append(f"Forward P/E {fpe:.1f}x is priced for perfection.")
        elif fpe >= 45:
            val_score = 72.0
            val_notes.append(f"Elevated forward P/E ({fpe:.1f}x).")
        elif fpe >= 28:
            val_score = 54.0
            val_notes.append(f"Moderate-high forward P/E ({fpe:.1f}x).")
        elif fpe >= 15:
            val_score = 35.0
            val_notes.append(f"Reasonable forward P/E ({fpe:.1f}x).")
        else:
            val_score = 22.0
            val_notes.append(f"Low forward P/E ({fpe:.1f}x).")
    if ev_rev is not None and ev_rev >= 18:
        val_score = max(val_score, 85.0)
        val_notes.append(f"EV/Revenue at {ev_rev:.1f}x leaves little margin for error.")
    elif ev_rev is not None and ev_rev >= 10:
        val_score = (val_score + 70.0) / 2.0
        val_notes.append(f"EV/Revenue {ev_rev:.1f}x is rich vs broader market.")
    if target and price:
        upside = (target / price - 1.0) * 100.0
        if upside < -5:
            val_score = _clamp(val_score + 12)
            val_notes.append(f"Trading {abs(upside):.1f}% above analyst mean target (${target:.2f}).")
        elif upside > 20:
            val_score = _clamp(val_score - 10)
            val_notes.append(f"Analyst mean target implies {upside:.1f}% upside.")
    pillars.append(
        {
            "key": "valuation",
            "label": "Valuation Stretch",
            "weight": 20,
            "score": round(_clamp(val_score)),
            "summary": " ".join(val_notes) or "Valuation metrics within historical mid-range.",
        }
    )

    # 2. Technical & Momentum Extension (20%)
    t_score = 45.0
    t_notes = []
    rsi = tech.get("rsi14")
    vs200 = tech.get("pct_vs_sma200")
    from_high = tech.get("pct_from_52w_high")
    ret3m = tech.get("ret_3m_pct")
    if rsi is not None:
        if rsi >= 72:
            t_score += 28
            t_notes.append(f"Overbought RSI ({rsi:.0f}).")
        elif rsi >= 62:
            t_score += 12
            t_notes.append(f"Warm RSI ({rsi:.0f}).")
        elif rsi <= 32:
            t_score -= 22
            t_notes.append(f"Oversold RSI ({rsi:.0f}).")
    if vs200 is not None:
        if vs200 >= 30:
            t_score += 20
            t_notes.append(f"Extended +{vs200:.0f}% above 200D SMA.")
        elif vs200 >= 15:
            t_score += 8
            t_notes.append(f"Trading +{vs200:.0f}% above 200D SMA.")
        elif vs200 <= -10:
            t_score -= 10
            t_notes.append(f"Below 200D SMA ({vs200:+.0f}%).")
    if from_high is not None and from_high >= -3.0:
        t_score += 8
        t_notes.append("Near 52-week highs.")
    if ret3m is not None and ret3m >= 35:
        t_score += 10
        t_notes.append(f"Sharp +{ret3m:.0f}% rally over 3 months.")
    pillars.append(
        {
            "key": "technicals",
            "label": "Technical Extension",
            "weight": 20,
            "score": round(_clamp(t_score)),
            "summary": " ".join(t_notes) or "Price action is neither heavily stretched nor oversold.",
        }
    )

    # 3. Earnings Event & Run-up Risk (20%)
    e_score = 35.0
    e_notes = []
    nxt = earnings_pb["next_earnings"]
    pb = earnings_pb["summary"]
    if nxt.get("is_imminent"):
        e_score += 22
        e_notes.append(f"Earnings imminent (~{nxt['days_away']} days away).")
    if pb.get("sell_the_news_flag"):
        e_score += 22
        e_notes.append(f"Historical sell-the-news pattern ({pb['sell_the_news_count']} recent beats saw pullbacks).")
    if (tech.get("ret_1m_pct") or 0) > 10 and nxt.get("is_imminent"):
        e_score += 14
        e_notes.append(f"Strong +{tech['ret_1m_pct']:.1f}% 1M run-up heading into earnings.")
    if (pb.get("avg_beat_post_1d_pct") or 0) < 0:
        e_score += 8
        e_notes.append(f"Average T+1 move even on EPS beats is {pb['avg_beat_post_1d_pct']:+.1f}%.")
    pillars.append(
        {
            "key": "earnings",
            "label": "Earnings Event Risk",
            "weight": 20,
            "score": round(_clamp(e_score)),
            "summary": " ".join(e_notes) or "No acute near-term earnings crowding detected.",
        }
    )

    # 4. Unclaimed Revenue / Backlog Health (15%)
    u_verdict = unclaimed.get("verdict")
    if u_verdict == "decelerating":
        u_score = 78.0
        u_note = "Backlog (deferred rev / RPO) lagging recognized revenue — early slowdown warning."
    elif u_verdict == "building":
        u_score = 22.0
        u_note = "Backlog growing faster than revenue — supportive demand cushion."
    elif u_verdict == "not_applicable":
        u_score = 45.0
        u_note = "Not applicable (non-subscription revenue model)."
    else:
        u_score = 42.0
        u_note = "Deferred revenue growing broadly in line with revenue."
    pillars.append(
        {
            "key": "backlog",
            "label": "Unclaimed Revenue Health",
            "weight": 15,
            "score": round(_clamp(u_score)),
            "summary": u_note,
        }
    )

    # 5. Macro & Rate Regime Alignment (15%)
    m_score = 45.0
    m_notes = []
    if macro_analysis.get("available"):
        snap = macro_analysis["snapshot"]
        cur_rate_reg = snap.get("rate_regime")
        match_r = next((r for r in macro_analysis["rate_regimes"] if r["regime"] == cur_rate_reg), None)
        if match_r and match_r.get("ann_return_pct") is not None and match_r["months"] >= 3:
            if match_r["ann_return_pct"] < -5:
                m_score += 22
                m_notes.append(f"Current '{cur_rate_reg}' regime averaged {match_r['ann_return_pct']:+.1f}% ann.")
            elif match_r["ann_return_pct"] > 20:
                m_score -= 18
                m_notes.append(f"Current '{cur_rate_reg}' regime averaged {match_r['ann_return_pct']:+.1f}% ann.")
            else:
                m_notes.append(f"In '{cur_rate_reg}' ({match_r['ann_return_pct']:+.1f}% ann. hist.).")
        if business["rate_cashflow_mechanics"]["rate_cashflow_effect"] == "tailwind" and (snap.get("effr") or 0) >= 3.5:
            m_score -= 10
            m_notes.append("High rates boost balance-sheet cash interest income.")
        elif business["rate_cashflow_mechanics"]["rate_cashflow_effect"] == "headwind" and (snap.get("effr") or 0) >= 3.5:
            m_score += 12
            m_notes.append("High rates squeeze net interest costs.")
        if (snap.get("vix") or 0) >= 24:
            m_score += 8
            m_notes.append(f"Elevated VIX ({snap['vix']:.1f}).")
    pillars.append(
        {
            "key": "macro",
            "label": "Macro & Rate Regime",
            "weight": 15,
            "score": round(_clamp(m_score)),
            "summary": " ".join(m_notes) or "Balanced macro regime backdrop.",
        }
    )

    # 6. Peer & Ecosystem Momentum (10%)
    p_sig = peer_pulse.get("signal")
    if p_sig == "slowing":
        p_score = 72.0
        p_note = f"Peers showing softness (avg 3M {peer_pulse.get('avg_ret_3m_pct')}%)."
    elif p_sig == "strong":
        p_score = 28.0
        p_note = f"Healthy peer group momentum (avg 3M {peer_pulse.get('avg_ret_3m_pct')}%)."
    else:
        p_score = 48.0
        p_note = f"Mixed peer momentum across {peer_pulse.get('group_label')}."
    pillars.append(
        {
            "key": "peers",
            "label": "Peer / Client Pulse",
            "weight": 10,
            "score": round(_clamp(p_score)),
            "summary": p_note,
        }
    )

    total = round(sum(p["score"] * (p["weight"] / 100.0) for p in pillars))

    if total >= 77:
        tier = "Elevated Sell / Profit-Taking Risk"
        color = "rose"
        action = "Multiple risk pillars are flashing stretched conditions. Consider locking in partial gains, tightening trailing stops, or reducing position sizing ahead of catalysts."
    elif total >= 60:
        tier = "Consider Partial Trim"
        color = "amber"
        action = "Risk/reward is leaning asymmetric. Trimming a tranche (e.g., 15–30%) or waiting for post-earnings confirmation may help manage downside."
    elif total >= 35:
        tier = "Hold / Watch Closely"
        color = "slate"
        action = "Signals are balanced. Keep tracking the key watch-outs below — especially upcoming earnings, rate moves, and backlog trajectory."
    else:
        tier = "Hold / Accumulate"
        color = "emerald"
        action = "Sell-timing pressure is low across valuation, backlog, and technicals. Fundamental cushion remains constructive."

    watchouts = []
    for p in sorted(pillars, key=lambda x: x["score"], reverse=True)[:3]:
        watchouts.append(f"{p['label']} ({p['score']}/100): {p['summary']}")

    return {
        "score": int(total),
        "tier": tier,
        "color": color,
        "action_guidance": action,
        "pillars": pillars,
        "patterns_to_watch": watchouts,
    }


def analyze_ticker(symbol: str, force_refresh: bool = False) -> dict[str, Any]:
    sym = symbol.upper().strip()
    cache = get_cache()
    ck = f"analysis_v1_{sym}"
    if not force_refresh:
        cached = cache.get(ck)
        if cached:
            return cached

    macro = get_macro_bundle(force_refresh=force_refresh)
    market = fetch_stock_market_data(sym)
    sec = fetch_sec_financials(sym, force_refresh=force_refresh)
    info = market["info"]

    peer_pulse = fetch_peer_pulse(sym, info.get("sector"), info.get("industry"))
    business = _build_quarters_and_business_model(info, sec, market["yf_quarters"], macro.get("monthly", []))
    all_quarters = business.pop("all_quarters", [])
    technicals, seasonality = _compute_technicals_and_seasonality(market["prices"])
    price_series = technicals.pop("price_series", [])

    macro_analysis = _compute_macro_analysis(market["prices"], macro, business["rate_cashflow_mechanics"], sym)
    sec_8k_dates = sec.get("earnings_8k_dates", []) if sec else []
    earnings_pb = _compute_earnings_playbook(market["prices"], market["earnings_history"], sec_8k_dates, market["calendar"])
    unclaimed = _compute_unclaimed_revenue(all_quarters)

    sell_readiness = _compute_sell_readiness_score(
        info=info,
        tech=technicals,
        business=business,
        macro_analysis=macro_analysis,
        earnings_pb=earnings_pb,
        unclaimed=unclaimed,
        peer_pulse=peer_pulse,
    )

    payload = sanitize_json(
        {
            "symbol": sym,
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "company": {
                "symbol": sym,
                "name": info.get("longName") or sym,
                "short_name": info.get("shortName") or sym,
                "sector": info.get("sector"),
                "industry": info.get("industry"),
                "exchange": info.get("exchange"),
                "country": info.get("country"),
                "currency": info.get("currency", "USD"),
                "website": info.get("website"),
                "employees": info.get("employees"),
            },
            "quote": {
                "price": technicals["price"],
                "day_change_pct": technicals["day_change_pct"],
                "market_cap": info.get("market_cap"),
                "enterprise_value": info.get("enterprise_value"),
                "trailing_pe": info.get("trailing_pe"),
                "forward_pe": info.get("forward_pe"),
                "price_to_sales": info.get("price_to_sales"),
                "ev_to_revenue": info.get("ev_to_revenue"),
                "ev_to_ebitda": info.get("ev_to_ebitda"),
                "peg_ratio": info.get("peg_ratio"),
                "beta": info.get("beta"),
                "dividend_yield_pct": round(info["dividend_yield"] * 100.0, 2) if info.get("dividend_yield") and info["dividend_yield"] < 1 else info.get("dividend_yield"),
                "fifty_two_week_high": technicals["high_52w"],
                "fifty_two_week_low": technicals["low_52w"],
                "target_mean_price": info.get("target_mean_price"),
                "target_high_price": info.get("target_high_price"),
                "target_low_price": info.get("target_low_price"),
                "recommendation_key": info.get("recommendation_key"),
                "analyst_count": info.get("analyst_count"),
                "short_percent_of_float_pct": round(info["short_percent_of_float"] * 100.0, 2) if info.get("short_percent_of_float") else None,
            },
            "sell_readiness": sell_readiness,
            "business_model": business,
            "technicals": technicals,
            "price_chart": {
                "prices": price_series,
                "milestones": macro.get("milestones", []),
                "macro_daily": {
                    "effr": macro.get("series", {}).get("effr", []),
                    "us10y": macro.get("series", {}).get("us10y", []),
                    "cpi_yoy": macro.get("series", {}).get("cpi_yoy", []),
                    "spx": macro.get("series", {}).get("spx", []),
                },
            },
            "macro_analysis": macro_analysis,
            "earnings_playbook": earnings_pb,
            "unclaimed_revenue": unclaimed,
            "peer_pulse": peer_pulse,
            "news": market.get("news", []),
            "seasonality": seasonality,
            "disclaimer": (
                "ExitLens is for educational and analytical research only using public SEC EDGAR, NYFed, BLS, and market data. "
                "It is not personalized investment, tax, or financial advice."
            ),
        }
    )

    cache.set(ck, payload, ANALYSIS_TTL)
    return payload
