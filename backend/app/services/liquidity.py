from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any

import httpx
import numpy as np
import pandas as pd
import yfinance as yf

from app.models import sanitize_json
from app.services.cache import get_cache

logger = logging.getLogger(__name__)

LIQUIDITY_CACHE_KEY = "liquidity_bundle_v1"
LIQUIDITY_TTL = 6 * 3600
HTTP_HEADERS = {"User-Agent": "ExitLens/3.0 (research-app; python-httpx)"}


def _clamp(v: float, lo: float = 0.0, hi: float = 100.0) -> float:
    return max(lo, min(hi, v))


def _fetch_nyfed_soma() -> list[dict[str, Any]]:
    """Weekly Fed SOMA holdings ($T) from NYFed Markets API."""
    out: list[dict[str, Any]] = []
    try:
        with httpx.Client(timeout=12, follow_redirects=True, headers=HTTP_HEADERS) as client:
            r = client.get("https://markets.newyorkfed.org/api/soma/summary.json")
            if r.status_code != 200:
                return out
            rows = r.json().get("soma", {}).get("summary", [])
            for row in rows:
                d = (row.get("asOfDate") or "").strip()
                tot = row.get("total")
                if not d or d < "2020-01-01" or tot in (None, ""):
                    continue
                try:
                    out.append({"date": d, "soma_t": float(tot) / 1e12})
                except ValueError:
                    continue
            out.sort(key=lambda x: x["date"])
    except Exception as exc:
        logger.warning("NYFed SOMA fetch failed: %s", exc)
    return out


def _fetch_treasury_tga() -> dict[str, float]:
    """Daily US Treasury General Account closing balance ($T) from Fiscal Data API."""
    out: dict[str, float] = {}
    try:
        url = "https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/dts/operating_cash_balance"
        params = {
            "filter": "account_type:eq:Treasury General Account (TGA) Closing Balance,record_date:gte:2020-01-01",
            "sort": "-record_date",
            "page[size]": 2000,
        }
        with httpx.Client(timeout=12, follow_redirects=True, headers=HTTP_HEADERS) as client:
            r = client.get(url, params=params)
            if r.status_code != 200:
                return out
            for row in r.json().get("data", []):
                d = (row.get("record_date") or "").strip()
                if not d:
                    continue
                raw = row.get("close_today_bal")
                if raw in (None, "", "null"):
                    raw = row.get("open_today_bal")
                if raw in (None, "", "null"):
                    continue
                try:
                    # Fiscal Data reports in millions of USD
                    out[d] = float(raw) / 1e6
                except ValueError:
                    continue
    except Exception as exc:
        logger.warning("Treasury TGA fetch failed: %s", exc)
    return out


def _fetch_nyfed_rrp() -> dict[str, float]:
    """Daily NYFed Overnight Reverse Repo accepted total ($T)."""
    out: dict[str, float] = {}
    try:
        with httpx.Client(timeout=12, follow_redirects=True, headers=HTTP_HEADERS) as client:
            r = client.get(
                "https://markets.newyorkfed.org/api/rp/reverserepo/propositions/search.json",
                params={"startDate": "2020-01-01"},
            )
            if r.status_code != 200:
                return out
            ops = r.json().get("repo", {}).get("operations", [])
            for op in ops:
                if (op.get("operationType") or "").strip() != "Reverse Repo":
                    continue
                d = (op.get("operationDate") or "").strip()
                amt = op.get("totalAmtAccepted")
                if not d or amt is None:
                    continue
                try:
                    out[d] = float(amt) / 1e12
                except (ValueError, TypeError):
                    continue
    except Exception as exc:
        logger.warning("NYFed ON RRP fetch failed: %s", exc)
    return out


def _fetch_nyfed_sofr() -> list[dict[str, Any]]:
    """Daily SOFR and p1/p99 dispersion tail from NYFed."""
    out: list[dict[str, Any]] = []
    try:
        with httpx.Client(timeout=12, follow_redirects=True, headers=HTTP_HEADERS) as client:
            r = client.get(
                "https://markets.newyorkfed.org/api/rates/secured/sofr/search.json",
                params={"startDate": "2021-01-01"},
            )
            if r.status_code != 200:
                return out
            for row in r.json().get("refRates", []):
                d = (row.get("effectiveDate") or "").strip()
                rate = row.get("percentRate")
                if not d or rate in (None, "", "NA"):
                    continue
                try:
                    rate_f = float(rate)
                except (ValueError, TypeError):
                    continue
                p1 = row.get("percentPercentile1")
                p99 = row.get("percentPercentile99")
                tail_bps = None
                try:
                    if p1 not in (None, "", "NA") and p99 not in (None, "", "NA"):
                        tail_bps = round((float(p99) - float(p1)) * 100.0, 1)
                except (ValueError, TypeError):
                    tail_bps = None
                out.append(
                    {
                        "date": d,
                        "sofr": rate_f,
                        "tail_bps": tail_bps,
                    }
                )
    except Exception as exc:
        logger.warning("NYFed SOFR fetch failed: %s", exc)
    out.sort(key=lambda x: x["date"])
    return out


def _yf_close_map(symbol: str, period: str = "6y") -> dict[str, float]:
    try:
        h = yf.Ticker(symbol).history(period=period, interval="1d", auto_adjust=False)
        if h is None or h.empty or "Close" not in h.columns:
            return {}
        closes = h["Close"].dropna()
        out: dict[str, float] = {}
        for idx, val in closes.items():
            d = idx.strftime("%Y-%m-%d") if hasattr(idx, "strftime") else str(idx)[:10]
            out[d] = float(val)
        return out
    except Exception as exc:
        logger.warning("Yahoo liquidity proxy %s failed: %s", symbol, exc)
        return {}


def _asof_lookup(sorted_dates: list[str], mapping: dict[str, float], target_date: str) -> float | None:
    if not sorted_dates:
        return None
    if target_date in mapping:
        return mapping[target_date]
    lo, hi = 0, len(sorted_dates) - 1
    best_idx = -1
    while lo <= hi:
        mid = (lo + hi) // 2
        if sorted_dates[mid] <= target_date:
            best_idx = mid
            lo = mid + 1
        else:
            hi = mid - 1
    return mapping[sorted_dates[best_idx]] if best_idx >= 0 else None


def _pct_chg_days(date_map: dict[str, float], lookback_obs: int = 63) -> tuple[float | None, float | None]:
    if not date_map:
        return None, None
    keys = sorted(date_map.keys())
    latest = date_map[keys[-1]]
    if len(keys) <= lookback_obs:
        return round(latest, 2), None
    prev = date_map[keys[-1 - lookback_obs]]
    chg = ((latest / prev) - 1.0) * 100.0 if prev > 0 else None
    return round(latest, 2), (round(chg, 2) if chg is not None else None)


def get_liquidity_bundle(
    effr_latest: float | None = None,
    force_refresh: bool = False,
) -> dict[str, Any]:
    cache = get_cache()
    if not force_refresh:
        cached = cache.get(LIQUIDITY_CACHE_KEY)
        if cached:
            return cached

    stale = cache.get(LIQUIDITY_CACHE_KEY, allow_stale=True)

    soma = _fetch_nyfed_soma()
    tga_map = _fetch_treasury_tga()
    rrp_map = _fetch_nyfed_rrp()
    sofr_list = _fetch_nyfed_sofr()

    move_map = _yf_close_map("^MOVE", period="6y")
    dxy_map = _yf_close_map("DX-Y.NYB", period="6y")
    hyg_map = _yf_close_map("HYG", period="6y")
    ief_map = _yf_close_map("IEF", period="6y")
    gld_map = _yf_close_map("GLD", period="1y")
    btc_map = _yf_close_map("BTC-USD", period="1y")
    spx_map = _yf_close_map("^GSPC", period="6y")

    if not soma and stale:
        return stale

    tga_dates = sorted(tga_map.keys())
    rrp_dates = sorted(rrp_map.keys())
    spx_dates = sorted(spx_map.keys())
    move_dates = sorted(move_map.keys())

    # HYG/IEF credit ratio series
    hyg_ief_map: dict[str, float] = {}
    for d in sorted(set(hyg_map) & set(ief_map)):
        if ief_map[d] > 0:
            hyg_ief_map[d] = hyg_map[d] / ief_map[d]

    weekly_series: list[dict[str, Any]] = []
    monthly_net_liq: dict[str, float] = {}

    for row in soma:
        d = row["date"]
        if d < "2021-01-01":
            continue
        soma_t = row["soma_t"]
        tga_t = _asof_lookup(tga_dates, tga_map, d)
        rrp_t = _asof_lookup(rrp_dates, rrp_map, d)
        if tga_t is None or rrp_t is None:
            continue
        net_liq_t = soma_t - tga_t - rrp_t
        spx_v = _asof_lookup(spx_dates, spx_map, d)
        move_v = _asof_lookup(move_dates, move_map, d)
        weekly_series.append(
            {
                "date": d,
                "net_liq_t": round(net_liq_t, 3),
                "soma_t": round(soma_t, 3),
                "tga_b": round(tga_t * 1000.0, 1),
                "rrp_b": round(rrp_t * 1000.0, 1),
                "spx": round(spx_v, 1) if spx_v is not None else None,
                "move": round(move_v, 1) if move_v is not None else None,
            }
        )
        monthly_net_liq[d[:7]] = round(net_liq_t, 4)

    latest_w = weekly_series[-1] if weekly_series else None
    latest_net = latest_w["net_liq_t"] if latest_w else None

    def _w_delta(lookback: int) -> tuple[float | None, float | None]:
        if not latest_w or len(weekly_series) <= lookback:
            return None, None
        prev = weekly_series[-1 - lookback]["net_liq_t"]
        diff_b = (latest_net - prev) * 1000.0
        pct = ((latest_net / prev) - 1.0) * 100.0 if prev > 0 else None
        return round(diff_b, 1), (round(pct, 2) if pct is not None else None)

    chg_4w_b, chg_4w_pct = _w_delta(4)
    chg_13w_b, chg_13w_pct = _w_delta(13)
    chg_52w_b, chg_52w_pct = _w_delta(52)

    move_latest, move_3m_pct = _pct_chg_days(move_map, 63)
    dxy_latest, dxy_3m_pct = _pct_chg_days(dxy_map, 63)
    hyg_ief_latest, hyg_ief_3m_pct = _pct_chg_days(hyg_ief_map, 63)
    gld_latest, gld_3m_pct = _pct_chg_days(gld_map, 63)
    btc_latest, btc_3m_pct = _pct_chg_days(btc_map, 90)

    latest_sofr = sofr_list[-1] if sofr_list else None
    sofr_rate = round(latest_sofr["sofr"], 2) if latest_sofr else None
    sofr_tail_bps = latest_sofr["tail_bps"] if latest_sofr else None
    sofr_effr_bps = (
        round((sofr_rate - float(effr_latest)) * 100.0, 1)
        if (sofr_rate is not None and effr_latest is not None)
        else None
    )

    # Howell-inspired Liquidity Regime Score (0-100)
    score = 50.0
    components: list[dict[str, Any]] = []

    if chg_13w_b is not None:
        if chg_13w_b > 150:
            score += 18
            st, note = "Bullish", f"Net liquidity expanded +${chg_13w_b:.0f}B over 13 weeks."
        elif chg_13w_b > 30:
            score += 10
            st, note = "Constructive", f"Net liquidity edged up +${chg_13w_b:.0f}B over 13 weeks."
        elif chg_13w_b < -150:
            score -= 18
            st, note = "Headwind", f"Net liquidity drained ${chg_13w_b:.0f}B over 13 weeks."
        elif chg_13w_b < -30:
            score -= 10
            st, note = "Caution", f"Net liquidity slipped ${chg_13w_b:.0f}B over 13 weeks."
        else:
            st, note = "Neutral", f"Net liquidity roughly flat ({chg_13w_b:+.0f}B over 13 weeks)."
        components.append({"name": "US Net Liquidity (13W)", "value": f"{chg_13w_b:+.0f}B", "status": st, "note": note})

    if move_latest is not None:
        if move_latest < 85:
            score += 12
            st, note = "Bullish", f"Calm Treasury vol ({move_latest:.1f}) supports low repo haircuts."
        elif move_latest <= 105:
            score += 2
            st, note = "Neutral", f"Normal Treasury vol ({move_latest:.1f}) — collateral functioning."
        elif move_latest <= 125:
            score -= 10
            st, note = "Caution", f"Elevated bond vol ({move_latest:.1f}) raises collateral haircuts."
        else:
            score -= 18
            st, note = "Headwind", f"Stress bond vol ({move_latest:.1f}) squeezes repo leverage."
        components.append({"name": "Collateral Vol (^MOVE)", "value": f"{move_latest:.1f}", "status": st, "note": note})

    if sofr_effr_bps is not None or sofr_tail_bps is not None:
        sp = sofr_effr_bps if sofr_effr_bps is not None else 0.0
        tl = sofr_tail_bps if sofr_tail_bps is not None else 0.0
        if sp > 15 or tl > 30:
            score -= 14
            st, note = "Headwind", f"Funding stress detected (SOFR−EFFR {sp:+.1f} bps, tail {tl:.0f} bps)."
        elif sp <= 8 and tl <= 20:
            score += 8
            st, note = "Bullish", f"Plentiful repo funding (SOFR−EFFR {sp:+.1f} bps, tail {tl:.0f} bps)."
        else:
            st, note = "Neutral", f"Normal repo plumbing (SOFR−EFFR {sp:+.1f} bps, tail {tl:.0f} bps)."
        components.append({"name": "Repo Plumbing (SOFR)", "value": f"{sp:+.1f} bps", "status": st, "note": note})

    if dxy_3m_pct is not None:
        if dxy_3m_pct <= -3.0:
            score += 10
            st, note = "Bullish", f"Weakening USD ({dxy_3m_pct:+.1f}% 3M) eases global dollar liquidity."
        elif dxy_3m_pct >= 3.0:
            score -= 10
            st, note = "Headwind", f"Strong USD surge ({dxy_3m_pct:+.1f}% 3M) tightens global liquidity."
        else:
            st, note = "Neutral", f"Range-bound USD ({dxy_3m_pct:+.1f}% 3M)."
        components.append({"name": "Global Dollar (DXY 3M)", "value": f"{dxy_3m_pct:+.1f}%", "status": st, "note": note})

    if hyg_ief_3m_pct is not None:
        if hyg_ief_3m_pct >= 1.5:
            score += 8
            st, note = "Bullish", f"Credit appetite expanding (HYG/IEF {hyg_ief_3m_pct:+.1f}% 3M)."
        elif hyg_ief_3m_pct <= -2.0:
            score -= 10
            st, note = "Headwind", f"Credit spreads widening (HYG/IEF {hyg_ief_3m_pct:+.1f}% 3M)."
        else:
            st, note = "Neutral", f"Credit ratio steady (HYG/IEF {hyg_ief_3m_pct:+.1f}% 3M)."
        components.append({"name": "Credit Appetite (HYG/IEF)", "value": f"{hyg_ief_3m_pct:+.1f}%", "status": st, "note": note})

    score_100 = int(round(_clamp(score)))
    if score_100 >= 65:
        cycle_phase = "Expansion (Risk-On)"
        portfolio_tilt = "5–10% cash · Favorable for growth, tech & duration"
    elif score_100 >= 45:
        cycle_phase = "Late-Cycle / Transition"
        portfolio_tilt = "10–20% cash · Selective quality; honor trim targets"
    elif score_100 >= 30:
        cycle_phase = "Tightening"
        portfolio_tilt = "20–30% cash · Trim stretched multiples; favor FCF & gold"
    else:
        cycle_phase = "Liquidity Squeeze (Defensive)"
        portfolio_tilt = "30%+ cash/T-bills · Preserve capital until liquidity inflects"

    payload = sanitize_json(
        {
            "available": bool(weekly_series),
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "source": "NYFed SOMA, ON RRP & SOFR + US Treasury Fiscal Data TGA + Yahoo (^MOVE, DXY, HYG/IEF)",
            "score_100": score_100,
            "cycle_phase": cycle_phase,
            "portfolio_tilt": portfolio_tilt,
            "snapshot": {
                "as_of_date": latest_w["date"] if latest_w else None,
                "net_liq_t": latest_net,
                "soma_t": latest_w["soma_t"] if latest_w else None,
                "tga_b": latest_w["tga_b"] if latest_w else None,
                "rrp_b": latest_w["rrp_b"] if latest_w else None,
                "chg_4w_b": chg_4w_b,
                "chg_4w_pct": chg_4w_pct,
                "chg_13w_b": chg_13w_b,
                "chg_13w_pct": chg_13w_pct,
                "chg_52w_b": chg_52w_b,
                "chg_52w_pct": chg_52w_pct,
                "sofr": sofr_rate,
                "sofr_effr_spread_bps": sofr_effr_bps,
                "sofr_tail_spread_bps": sofr_tail_bps,
                "move": move_latest,
                "move_3m_pct": move_3m_pct,
                "dxy": dxy_latest,
                "dxy_3m_pct": dxy_3m_pct,
                "hyg_ief_ratio": round(hyg_ief_latest, 3) if hyg_ief_latest is not None else None,
                "hyg_ief_3m_pct": hyg_ief_3m_pct,
                "gld_price": gld_latest,
                "gld_3m_pct": gld_3m_pct,
                "btc_price": btc_latest,
                "btc_3m_pct": btc_3m_pct,
            },
            "components": components,
            "weekly_series": weekly_series[-260:],
            "monthly_net_liq": monthly_net_liq,
        }
    )

    if weekly_series:
        cache.set(LIQUIDITY_CACHE_KEY, payload, ttl_seconds=LIQUIDITY_TTL)
    return payload
