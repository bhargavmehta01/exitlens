from __future__ import annotations

import logging
import math
from datetime import date, datetime, timezone
from typing import Any

import yfinance as yf

from app.models import sanitize_json
from app.services.cache import get_cache

logger = logging.getLogger(__name__)

OPTIONS_TTL = 1800  # 30 minutes


def _mid_price(bid: Any, ask: Any, last: Any) -> float | None:
    try:
        b = float(bid) if bid is not None and math.isfinite(float(bid)) else 0.0
        a = float(ask) if ask is not None and math.isfinite(float(ask)) else 0.0
        l = float(last) if last is not None and math.isfinite(float(last)) else 0.0
        if b > 0 and a > 0 and a >= b and (a - b) / max(a, 1e-6) < 0.75:
            return (b + a) / 2.0
        if l > 0:
            return l
        if b > 0 and a > 0:
            return (b + a) / 2.0
    except (TypeError, ValueError):
        return None
    return None


def _pick_expiration(expirations: list[str], next_earnings_date: str | None) -> tuple[str | None, bool, int]:
    today = date.today()
    valid: list[tuple[str, int]] = []
    for e in expirations:
        try:
            d = date.fromisoformat(e[:10])
            dte = (d - today).days
            if dte >= 2:
                valid.append((e, dte))
        except ValueError:
            continue
    if not valid:
        return None, False, 0

    if next_earnings_date:
        try:
            ed = date.fromisoformat(next_earnings_date[:10])
            days_to_earn = (ed - today).days
            if 0 <= days_to_earn <= 45:
                for e, dte in valid:
                    if date.fromisoformat(e[:10]) >= ed:
                        return e, True, dte
        except ValueError:
            pass

    # Default: pick closest expiration roughly 7–35 DTE for liquid signal
    for e, dte in valid:
        if 14 <= dte <= 40:
            return e, False, dte
    return valid[0][0], False, valid[0][1]


def _compute_max_pain(calls: Any, puts: Any) -> float | None:
    try:
        call_oi = calls[["strike", "openInterest"]].fillna(0.0)
        put_oi = puts[["strike", "openInterest"]].fillna(0.0)
        strikes = sorted(set(call_oi["strike"].tolist()) | set(put_oi["strike"].tolist()))
        if not strikes:
            return None
        # Limit strike grid for speed
        if len(strikes) > 80:
            strikes = strikes[:: max(1, len(strikes) // 60)]
        c_arr = call_oi.to_numpy(dtype=float)
        p_arr = put_oi.to_numpy(dtype=float)
        best_s, best_pain = None, None
        for s in strikes:
            c_loss = ((s - c_arr[:, 0]).clip(min=0.0) * c_arr[:, 1]).sum()
            p_loss = ((p_arr[:, 0] - s).clip(min=0.0) * p_arr[:, 1]).sum()
            tot = float(c_loss + p_loss)
            if best_pain is None or tot < best_pain:
                best_pain = tot
                best_s = float(s)
        return round(best_s, 2) if best_s is not None else None
    except Exception:
        return None


def fetch_options_flow(
    symbol: str,
    spot_price: float | None,
    next_earnings_date: str | None = None,
    hv30_pct: float | None = None,
    force_refresh: bool = False,
) -> dict[str, Any]:
    sym = symbol.upper().strip()
    if not spot_price or spot_price <= 0:
        return {"available": False}

    cache = get_cache()
    ck = f"options_v1_{sym}"
    if not force_refresh:
        cached = cache.get(ck)
        if cached is not None:
            return cached

    try:
        tk = yf.Ticker(sym)
        exps = list(tk.options or [])
        if not exps:
            res = {"available": False, "reason": "No listed options"}
            cache.set(ck, res, OPTIONS_TTL)
            return res

        chosen_exp, is_earnings_exp, dte = _pick_expiration(exps, next_earnings_date)
        if not chosen_exp:
            res = {"available": False, "reason": "No valid future expirations"}
            cache.set(ck, res, OPTIONS_TTL)
            return res

        chain = tk.option_chain(chosen_exp)
        calls = chain.calls
        puts = chain.puts
        if calls is None or puts is None or calls.empty or puts.empty:
            res = {"available": False, "reason": "Empty options chain"}
            cache.set(ck, res, OPTIONS_TTL)
            return res

        # Closest ATM call & put
        c_idx = (calls["strike"] - spot_price).abs().idxmin()
        p_idx = (puts["strike"] - spot_price).abs().idxmin()
        atm_call = calls.loc[c_idx]
        atm_put = puts.loc[p_idx]

        call_mid = _mid_price(atm_call.get("bid"), atm_call.get("ask"), atm_call.get("lastPrice"))
        put_mid = _mid_price(atm_put.get("bid"), atm_put.get("ask"), atm_put.get("lastPrice"))
        if not call_mid or not put_mid:
            res = {"available": False, "reason": "Insufficient ATM quote liquidity"}
            cache.set(ck, res, OPTIONS_TTL)
            return res

        straddle = call_mid + put_mid
        implied_move_pct = round((straddle / spot_price) * 100.0, 1)
        expected_low = round(spot_price * (1.0 - implied_move_pct / 100.0), 2)
        expected_high = round(spot_price * (1.0 + implied_move_pct / 100.0), 2)

        c_iv = float(atm_call.get("impliedVolatility") or 0.0) * 100.0
        p_iv = float(atm_put.get("impliedVolatility") or 0.0) * 100.0
        ivs = [x for x in (c_iv, p_iv) if 1.0 < x < 400.0]
        atm_iv_pct = round(sum(ivs) / len(ivs), 1) if ivs else None

        iv_hv_ratio = round(atm_iv_pct / hv30_pct, 2) if (atm_iv_pct and hv30_pct and hv30_pct > 1.0) else None
        if iv_hv_ratio is None:
            iv_regime = "Unavailable"
        elif iv_hv_ratio >= 1.3:
            iv_regime = "Elevated Event Fear"
        elif iv_hv_ratio <= 0.85:
            iv_regime = "Complacent / Cheap Vol"
        else:
            iv_regime = "Normal Vol Pricing"

        call_oi = float(calls["openInterest"].fillna(0).sum())
        put_oi = float(puts["openInterest"].fillna(0).sum())
        call_vol = float(calls["volume"].fillna(0).sum())
        put_vol = float(puts["volume"].fillna(0).sum())
        pc_oi = round(put_oi / call_oi, 2) if call_oi > 0 else None
        pc_vol = round(put_vol / call_vol, 2) if call_vol > 0 else None

        # Approximate 25D skew using ~7% OTM put vs ~7% OTM call IV
        target_put_k = spot_price * 0.93
        target_call_k = spot_price * 1.07
        otm_put = puts.loc[(puts["strike"] - target_put_k).abs().idxmin()]
        otm_call = calls.loc[(calls["strike"] - target_call_k).abs().idxmin()]
        op_iv = float(otm_put.get("impliedVolatility") or 0.0) * 100.0
        oc_iv = float(otm_call.get("impliedVolatility") or 0.0) * 100.0
        skew_pct = round(op_iv - oc_iv, 1) if (1.0 < op_iv < 400.0 and 1.0 < oc_iv < 400.0) else None

        max_pain = _compute_max_pain(calls, puts)

        ev_txt = "earnings expiration" if is_earnings_exp else f"{dte}D expiration"
        summary_parts = [f"Options price ±{implied_move_pct}% (${expected_low:.2f}–${expected_high:.2f}) by {chosen_exp} ({ev_txt})."]
        if iv_hv_ratio is not None:
            summary_parts.append(f"IV/HV {iv_hv_ratio:.2f}x ({iv_regime}).")
        if skew_pct is not None:
            if skew_pct >= 5.0:
                summary_parts.append(f"Put skew +{skew_pct:.1f}pp signals elevated downside hedging.")
            elif skew_pct <= -3.0:
                summary_parts.append(f"Call skew {skew_pct:.1f}pp signals upside call chasing.")

        result = sanitize_json(
            {
                "available": True,
                "source": "Yahoo Options Chain",
                "updated_at": datetime.now(timezone.utc).isoformat(),
                "expiration": chosen_exp,
                "dte": dte,
                "is_earnings_expiration": is_earnings_exp,
                "atm_strike": round(float(atm_call["strike"]), 2),
                "atm_straddle": round(straddle, 2),
                "implied_move_pct": implied_move_pct,
                "implied_move_85_pct": round(implied_move_pct * 0.85, 1),
                "expected_low": expected_low,
                "expected_high": expected_high,
                "atm_iv_pct": atm_iv_pct,
                "hv30_pct": round(hv30_pct, 1) if hv30_pct else None,
                "iv_hv_ratio": iv_hv_ratio,
                "iv_regime": iv_regime,
                "put_call_oi_ratio": pc_oi,
                "put_call_vol_ratio": pc_vol,
                "total_call_oi": int(call_oi),
                "total_put_oi": int(put_oi),
                "skew_25d_pct": skew_pct,
                "max_pain_strike": max_pain,
                "signal_summary": " ".join(summary_parts),
            }
        )
        cache.set(ck, result, OPTIONS_TTL)
        return result
    except Exception as exc:
        logger.warning("Options flow failed for %s: %s", sym, exc)
        res = {"available": False, "reason": str(exc)[:120]}
        cache.set(ck, res, 600)
        return res
