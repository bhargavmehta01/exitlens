from __future__ import annotations

import math
from typing import Any

import numpy as np
import pandas as pd


def _clamp(v: float, lo: float = 0.0, hi: float = 100.0) -> float:
    return max(lo, min(hi, v))


def _latest_filing_before(filings: list[dict[str, Any]], date_str: str) -> dict[str, Any] | None:
    """Strictly return newest SEC filing with filed <= date_str (no look-ahead)."""
    best = None
    for f in filings:
        if f["filed"] <= date_str:
            best = f
        else:
            break
    return best


def _latest_macro_before(macro_monthly: list[dict[str, Any]], ym: str) -> dict[str, Any] | None:
    """Use 1-month lagged macro data so CPI/EFFR readings were actually published before decision."""
    best = None
    for m in macro_monthly:
        if m["month"] < ym:
            best = m
        else:
            break
    return best


def _compute_pit_scores(
    close: float,
    sma50: float,
    sma200: float,
    high_252: float,
    rsi14: float,
    ret_20d: float,
    ret_60d: float,
    filing: dict[str, Any] | None,
    macro_m: dict[str, Any] | None,
) -> tuple[int, int, int]:
    """
    Return (buy_score, sell_score, exitwise_flags_count) using ONLY data available at time t.
    exitwise_flags_count counts the 3 classic desai-h/exitwise warnings:
      1) 20-session return < 0
      2) Quarterly YoY revenue growth < 0
      3) Cash after CapEx (FCF) < 0
    """
    sell_s = 45.0
    buy_s = 45.0

    vs_200 = (close / sma200 - 1.0) * 100.0 if sma200 > 0 else 0.0
    from_52h = (close / high_252 - 1.0) * 100.0 if high_252 > 0 else 0.0

    # Technical & extension pillar
    if rsi14 >= 72:
        sell_s += 22
        buy_s -= 18
    elif rsi14 >= 64:
        sell_s += 10
        buy_s -= 8
    elif rsi14 <= 32:
        sell_s -= 20
        buy_s += 24
    elif rsi14 <= 42:
        sell_s -= 10
        buy_s += 12

    if vs_200 >= 32:
        sell_s += 18
        buy_s -= 14
    elif vs_200 >= 18:
        sell_s += 9
    elif vs_200 <= -15:
        sell_s -= 8
        buy_s += 14

    if ret_60d >= 35:
        sell_s += 10
        buy_s -= 8
    elif ret_60d <= -20:
        buy_s += 10

    # Core fundamental & order book pillar (strictly from latest filing filed <= t)
    rev_g = filing.get("rev_yoy_pct") if filing else None
    fcf_v = filing.get("fcf") if filing else None
    rpo_g = filing.get("rpo_yoy_pct") if filing else None
    def_g = filing.get("deferred_yoy_pct") if filing else None
    lead_g = rpo_g if rpo_g is not None else def_g

    core_strong = (rev_g is not None and rev_g >= 10.0) and (fcf_v is None or fcf_v >= 0)

    if rev_g is not None:
        if rev_g < 0:
            sell_s += 18
            buy_s -= 20
        elif rev_g >= 20:
            sell_s -= 8
            buy_s += 14
        elif rev_g >= 10:
            buy_s += 6

    if fcf_v is not None:
        if fcf_v < 0:
            sell_s += 12
            buy_s -= 12
        else:
            buy_s += 6

    if lead_g is not None and rev_g is not None:
        if lead_g >= rev_g + 4:
            sell_s -= 8
            buy_s += 12
        elif lead_g <= rev_g - 6:
            sell_s += 12
            buy_s -= 10

    # 52W High x Core Quality synthesis (quant feedback!)
    if from_52h >= -4.0:
        if core_strong and rsi14 < 70:
            sell_s += 2  # healthy breakout — do NOT auto-sell just because near 52W high
        else:
            sell_s += 14  # stretched / weakening near 52W high
            buy_s -= 10
    elif from_52h <= -22.0 and core_strong:
        buy_s += 18  # quality pullback
        sell_s -= 12

    # Lagged Macro regime
    if macro_m:
        cpi = macro_m.get("cpi_yoy")
        effr = macro_m.get("effr")
        if cpi is not None and cpi > 5.0:
            sell_s += 8
            buy_s -= 6
        elif cpi is not None and cpi < 2.8:
            buy_s += 5
        if effr is not None and effr >= 5.0 and not core_strong:
            sell_s += 6

    # Exitwise 3-warning count
    exitwise_flags = sum(
        [
            ret_20d < 0,
            (rev_g is not None and rev_g < 0),
            (fcf_v is not None and fcf_v < 0),
        ]
    )

    return round(_clamp(buy_s)), round(_clamp(sell_s)), int(exitwise_flags)


def _compute_equity_stats(idx_series: list[float], step_days: int) -> tuple[float, float, float | None]:
    if len(idx_series) < 2:
        return 0.0, 0.0, None
    arr = np.array(idx_series, dtype=float)
    total_ret = (arr[-1] / arr[0] - 1.0) * 100.0
    roll_max = np.maximum.accumulate(arr)
    dd = (arr / roll_max - 1.0) * 100.0
    max_dd = float(np.min(dd))
    rets = np.diff(arr) / arr[:-1]
    periods_per_year = 252.0 / max(step_days, 1)
    std = float(np.std(rets, ddof=1)) if len(rets) > 1 else 0.0
    sharpe = (float(np.mean(rets)) / std) * math.sqrt(periods_per_year) if std > 1e-8 else None
    return round(total_ret, 1), round(max_dd, 1), round(sharpe, 2) if sharpe is not None else None


def run_point_in_time_backtest(
    prices: list[dict[str, Any]],
    pit_filings: list[dict[str, Any]],
    macro_monthly: list[dict[str, Any]],
) -> dict[str, Any]:
    if len(prices) < 260:
        return {"available": False, "reason": "Insufficient price history for point-in-time backtest."}

    df = pd.DataFrame(prices)
    df["date"] = df["date"].astype(str)
    closes = df["close"].astype(float).to_numpy()
    dates = df["date"].to_list()

    # Precompute strictly causal rolling series (only uses <= t)
    s_close = pd.Series(closes)
    sma50 = s_close.rolling(50).mean().to_numpy()
    sma200 = s_close.rolling(200).mean().to_numpy()
    high_252 = s_close.rolling(252, min_periods=120).max().to_numpy()

    delta = s_close.diff()
    gain = delta.clip(lower=0).ewm(alpha=1 / 14, min_periods=14, adjust=False).mean()
    loss = (-delta.clip(upper=0)).ewm(alpha=1 / 14, min_periods=14, adjust=False).mean()
    rs = gain / loss.replace(0, np.nan)
    rsi14 = (100.0 - (100.0 / (1.0 + rs))).fillna(50.0).to_numpy()

    horizons_out: dict[str, Any] = {}
    pit_sorted = sorted(pit_filings or [], key=lambda x: x["filed"])
    macro_sorted = sorted(macro_monthly or [], key=lambda x: x["month"])

    for horizon in (20, 60, 120):
        step = 20  # evaluate monthly for ~45-55 non-excessively overlapping observations over 5Y
        # For equity curve, step matches horizon to avoid compounding overlap distortion
        decisions = []
        for i in range(200, len(closes) - horizon - 2, step):
            d_str = dates[i]
            ret_20d = (closes[i] / closes[i - 20] - 1.0) * 100.0
            ret_60d = (closes[i] / closes[i - 60] - 1.0) * 100.0
            filing = _latest_filing_before(pit_sorted, d_str)
            macro_m = _latest_macro_before(macro_sorted, d_str[:7])

            buy_s, sell_s, ew_flags = _compute_pit_scores(
                close=float(closes[i]),
                sma50=float(sma50[i]),
                sma200=float(sma200[i]),
                high_252=float(high_252[i]),
                rsi14=float(rsi14[i]),
                ret_20d=ret_20d,
                ret_60d=ret_60d,
                filing=filing,
                macro_m=macro_m,
            )

            if sell_s >= 66 or ew_flags >= 2:
                signal = "SELL_REVIEW"
            elif buy_s >= 66 and sell_s < 46:
                signal = "BUY_ZONE"
            else:
                signal = "HOLD"

            # Measure forward return from NEXT session close (avoid same-day look-ahead)
            fwd_ret = (closes[i + 1 + horizon] / closes[i + 1] - 1.0) * 100.0
            outcome = "correct" if (
                (signal == "SELL_REVIEW" and fwd_ret < 0)
                or (signal == "BUY_ZONE" and fwd_ret > 0)
                or (signal == "HOLD")
            ) else "missed"

            decisions.append(
                {
                    "date": d_str,
                    "end_date": dates[i + 1 + horizon],
                    "filed_used": filing["filed"] if filing else None,
                    "period_end": filing["end"] if filing else None,
                    "close": round(float(closes[i]), 2),
                    "buy_score": buy_s,
                    "sell_score": sell_s,
                    "exitwise_flags": ew_flags,
                    "signal": signal,
                    "forward_ret_pct": round(fwd_ret, 2),
                    "outcome": outcome,
                }
            )

        sells = [x for x in decisions if x["signal"] == "SELL_REVIEW"]
        buys = [x for x in decisions if x["signal"] == "BUY_ZONE"]
        holds = [x for x in decisions if x["signal"] == "HOLD"]

        def _avg(arr: list[dict[str, Any]]) -> float | None:
            return round(sum(x["forward_ret_pct"] for x in arr) / len(arr), 2) if arr else None

        sell_avoided = sum(1 for x in sells if x["forward_ret_pct"] < 0)
        buy_wins = sum(1 for x in buys if x["forward_ret_pct"] > 0)
        sell_avg = _avg(sells)
        buy_avg = _avg(buys)
        hold_avg = _avg(holds)
        all_avg = _avg(decisions)

        sell_hit_rate = round(sell_avoided / len(sells) * 100.0, 0) if sells else None
        buy_hit_rate = round(buy_wins / len(buys) * 100.0, 0) if buys else None
        sale_advantage = round(-sell_avg, 2) if sell_avg is not None else None

        # Non-overlapping compounded equity curve (rebalance every `step` = 20 sessions)
        strat_idx = 100.0
        bh_idx = 100.0
        curve = [{"date": dates[200], "strategy_idx": 100.0, "bh_idx": 100.0, "signal": "START"}]
        strat_vals = [100.0]
        bh_vals = [100.0]
        for i in range(200, len(closes) - 22, 20):
            d_str = dates[i]
            filing = _latest_filing_before(pit_sorted, d_str)
            macro_m = _latest_macro_before(macro_sorted, d_str[:7])
            b_s, s_s, ewf = _compute_pit_scores(
                float(closes[i]), float(sma50[i]), float(sma200[i]), float(high_252[i]), float(rsi14[i]),
                (closes[i] / closes[i - 20] - 1.0) * 100.0,
                (closes[i] / closes[i - 60] - 1.0) * 100.0,
                filing, macro_m,
            )
            if s_s >= 66 or ewf >= 2:
                sig = "SELL_REVIEW"
                weight = 0.35  # disciplined trim to 35% invested / 65% cash
            elif b_s >= 66 and s_s < 46:
                sig = "BUY_ZONE"
                weight = 1.0
            else:
                sig = "HOLD"
                weight = 1.0
            period_ret = closes[i + 21] / closes[i + 1] - 1.0
            bh_idx *= (1.0 + period_ret)
            strat_idx *= (1.0 + weight * period_ret)
            strat_vals.append(strat_idx)
            bh_vals.append(bh_idx)
            curve.append(
                {
                    "date": dates[i + 21],
                    "strategy_idx": round(strat_idx, 1),
                    "bh_idx": round(bh_idx, 1),
                    "signal": sig,
                }
            )

        s_tot, s_dd, s_sh = _compute_equity_stats(strat_vals, 20)
        b_tot, b_dd, b_sh = _compute_equity_stats(bh_vals, 20)

        # Transparent calibration verdict
        if len(sells) < 3 and len(buys) < 3:
            verdict = "Insufficient Signals"
        elif (sell_hit_rate is not None and sell_hit_rate >= 55) or (
            buy_avg is not None and all_avg is not None and buy_avg >= all_avg + 3
        ):
            verdict = "Historical Edge Observed"
        elif (sell_avg is not None and sell_avg < (all_avg or 0)) or (s_dd > b_dd + 5):
            verdict = "Drawdown Reduction Edge"
        else:
            verdict = "Mixed / Momentum-Driven"

        horizons_out[str(horizon)] = {
            "horizon_sessions": horizon,
            "total_decisions": len(decisions),
            "sell_signals": len(sells),
            "sell_avoided_losses": sell_avoided,
            "sell_hit_rate_pct": sell_hit_rate,
            "sell_avg_forward_ret_pct": sell_avg,
            "mean_sale_advantage_pct": sale_advantage,
            "buy_signals": len(buys),
            "buy_positive": buy_wins,
            "buy_hit_rate_pct": buy_hit_rate,
            "buy_avg_forward_ret_pct": buy_avg,
            "hold_signals": len(holds),
            "hold_avg_forward_ret_pct": hold_avg,
            "all_avg_forward_ret_pct": all_avg,
            "verdict": verdict,
            "equity_curve": curve,
            "strategy_stats": {
                "total_ret_pct": s_tot,
                "max_dd_pct": s_dd,
                "sharpe": s_sh,
            },
            "buy_and_hold_stats": {
                "total_ret_pct": b_tot,
                "max_dd_pct": b_dd,
                "sharpe": b_sh,
            },
            "decisions": list(reversed(decisions))[:40],
        }

    return {
        "available": True,
        "has_pit_sec": len(pit_sorted) >= 4,
        "pit_filings_count": len(pit_sorted),
        "default_horizon": "60",
        "methodology": (
            "Strict point-in-time replay: on each monthly decision date, the engine ONLY reads prices up to that close, "
            "SEC 10-Q/10-K filings with filed_date ≤ decision_date, and 1-month lagged CPI/EFFR macro data. "
            "Forward returns are measured from the NEXT session's close to eliminate same-day look-ahead bias. "
            "The strategy curve trims to 35% invested on SELL_REVIEW signals and stays 100% invested otherwise. "
            "Descriptive historical audit only — excludes taxes, trading fees, and prospective out-of-sample guarantees."
        ),
        "horizons": horizons_out,
    }
