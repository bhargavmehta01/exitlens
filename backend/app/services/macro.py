from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any

import httpx
import pandas as pd
import yfinance as yf

from app.models import sanitize_json
from app.services.cache import get_cache

logger = logging.getLogger(__name__)

MACRO_CACHE_KEY = "macro_bundle_v2"
MACRO_TTL_SECONDS = 12 * 3600

NYFED_EFFR_URL = "https://markets.newyorkfed.org/api/rates/unsecured/effr/search.json?startDate=2018-01-01"
BLS_API_URL = "https://api.bls.gov/publicAPI/v1/timeseries/data/"
USER_AGENT = "Mozilla/5.0 (compatible; ExitLens/1.0)"


def _fetch_nyfed_effr() -> list[dict[str, Any]]:
    try:
        with httpx.Client(timeout=15.0, headers={"User-Agent": USER_AGENT}) as client:
            resp = client.get(NYFED_EFFR_URL)
            resp.raise_for_status()
            data = resp.json()
        rates = data.get("refRates", [])
        rows = []
        for r in rates:
            dt = r.get("effectiveDate")
            val = r.get("percentRate")
            if dt and val is not None:
                rows.append(
                    {
                        "date": str(dt),
                        "value": float(val),
                        "target_from": float(r["targetRateFrom"]) if r.get("targetRateFrom") is not None else None,
                        "target_to": float(r["targetRateTo"]) if r.get("targetRateTo") is not None else None,
                    }
                )
        rows.sort(key=lambda x: x["date"])
        return rows
    except Exception as exc:
        logger.warning("NYFed EFFR fetch failed: %s", exc)
        return []


def _fetch_bls_series() -> dict[str, list[dict[str, Any]]]:
    end_year = max(datetime.now(timezone.utc).year, 2026)
    start_year = end_year - 9  # BLS v1 allows up to 10 years per call
    payload = {
        "seriesid": ["CUSR0000SA0", "CUSR0000SA0L1E", "LNS14000000"],
        "startyear": str(start_year),
        "endyear": str(end_year),
    }
    out: dict[str, list[dict[str, Any]]] = {
        "cpi_yoy": [],
        "core_cpi_yoy": [],
        "unemployment": [],
    }
    try:
        with httpx.Client(timeout=20.0, headers={"User-Agent": USER_AGENT}) as client:
            resp = client.post(BLS_API_URL, json=payload)
            resp.raise_for_status()
            data = resp.json()
        if data.get("status") != "REQUEST_SUCCEEDED":
            logger.warning("BLS API non-success status: %s %s", data.get("status"), data.get("message"))
            return out

        series_map: dict[str, list[tuple[str, float]]] = {}
        for s in data.get("Results", {}).get("series", []):
            sid = s.get("seriesID", "")
            pts: list[tuple[str, float]] = []
            for item in s.get("data", []):
                period = item.get("period", "")
                if not period.startswith("M") or period == "M13":
                    continue
                month = period[1:]
                year = item.get("year")
                val_str = item.get("value")
                try:
                    val = float(val_str)
                except (TypeError, ValueError):
                    continue
                dt = f"{year}-{month}-01"
                pts.append((dt, val))
            pts.sort(key=lambda x: x[0])
            series_map[sid] = pts

        def _compute_yoy(pts: list[tuple[str, float]]) -> list[dict[str, Any]]:
            by_ym = {d[:7]: v for d, v in pts}
            res = []
            for d, v in pts:
                y, m = int(d[:4]), d[5:7]
                prev_key = f"{y - 1}-{m}"
                prev_val = by_ym.get(prev_key)
                if prev_val and prev_val > 0:
                    yoy = (v / prev_val - 1.0) * 100.0
                    res.append({"date": d, "value": round(yoy, 2), "index": round(v, 3)})
            return res

        out["cpi_yoy"] = _compute_yoy(series_map.get("CUSR0000SA0", []))
        out["core_cpi_yoy"] = _compute_yoy(series_map.get("CUSR0000SA0L1E", []))
        out["unemployment"] = [{"date": d, "value": round(v, 2)} for d, v in series_map.get("LNS14000000", [])]
    except Exception as exc:
        logger.warning("BLS CPI fetch failed: %s", exc)
    return out


def _fetch_yahoo_macro_symbol(symbol: str, period: str = "6y") -> list[dict[str, Any]]:
    try:
        hist = yf.Ticker(symbol).history(period=period, interval="1d", auto_adjust=True)
        if hist is None or hist.empty:
            return []
        rows = []
        for idx, row in hist.iterrows():
            dt = idx.strftime("%Y-%m-%d")
            val = row.get("Close")
            if pd.notna(val):
                rows.append({"date": dt, "value": round(float(val), 4)})
        return rows
    except Exception as exc:
        logger.warning("Yahoo macro fetch failed for %s: %s", symbol, exc)
        return []


def _to_monthly_last(series: list[dict[str, Any]]) -> dict[str, float]:
    monthly: dict[str, float] = {}
    for pt in series:
        d = pt.get("date")
        v = pt.get("value")
        if d and v is not None:
            monthly[d[:7]] = float(v)
    return monthly


def _to_monthly_avg(series: list[dict[str, Any]]) -> dict[str, float]:
    buckets: dict[str, list[float]] = {}
    for pt in series:
        d = pt.get("date")
        v = pt.get("value")
        if d and v is not None:
            buckets.setdefault(d[:7], []).append(float(v))
    return {ym: round(sum(vals) / len(vals), 4) for ym, vals in buckets.items() if vals}


def _derive_milestones(
    effr_daily: list[dict[str, Any]],
    cpi_yoy: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    milestones: list[dict[str, Any]] = []
    added_keys: set[str] = set()

    def _add(date_str: str, label: str, kind: str, detail: str) -> None:
        key = f"{date_str[:7]}_{kind}"
        if key in added_keys:
            return
        added_keys.add(key)
        milestones.append({"date": date_str, "label": label, "kind": kind, "detail": detail})

    # Detect notable Fed target range changes dynamically from EFFR data
    last_target_to: float | None = None
    first_hike_seen = False
    first_cut_after_peak_seen = False
    peak_rate = max((r["target_to"] for r in effr_daily if r.get("target_to") is not None), default=0.0)
    peak_seen = False

    for r in effr_daily:
        t_to = r.get("target_to")
        t_from = r.get("target_from")
        d = r.get("date", "")
        if t_to is None or d < "2021-01-01":
            continue
        if last_target_to is not None and abs(t_to - last_target_to) >= 0.24:
            delta_bps = int(round((t_to - last_target_to) * 100))
            rng = f"{t_from:.2f}-{t_to:.2f}%" if t_from is not None else f"{t_to:.2f}%"
            if delta_bps > 0 and not first_hike_seen and last_target_to <= 0.5:
                first_hike_seen = True
                _add(d, "Fed Hike Cycle Starts", "hike", f"Fed raised target range +{delta_bps} bps to {rng}")
            elif delta_bps > 0 and t_to >= peak_rate - 0.01 and not peak_seen:
                peak_seen = True
                _add(d, f"Fed Cycle Peak ({t_to:.2f}%)", "peak", f"Fed reached cycle peak target range {rng}")
            elif delta_bps >= 75:
                _add(d, f"Fed +{delta_bps}bps Hike", "hike", f"Jumbo +{delta_bps} bps hike to {rng}")
            elif delta_bps < 0 and peak_seen and not first_cut_after_peak_seen:
                first_cut_after_peak_seen = True
                _add(d, "Fed First Rate Cut", "cut", f"Fed pivoted with {delta_bps} bps cut to {rng}")
            elif delta_bps <= -50:
                _add(d, f"Fed {delta_bps}bps Cut", "cut", f"Fed cut target range by {abs(delta_bps)} bps to {rng}")
            elif d >= "2025-01-01":
                action = "Hike" if delta_bps > 0 else "Cut"
                sign = "+" if delta_bps > 0 else ""
                _add(d, f"Fed {sign}{delta_bps}bps {action}", "hike" if delta_bps > 0 else "cut", f"Target range adjusted to {rng}")
        last_target_to = t_to

    # CPI peak milestone
    cpi_post_2021 = [c for c in cpi_yoy if c["date"] >= "2021-01-01"]
    if cpi_post_2021:
        peak_cpi = max(cpi_post_2021, key=lambda x: x["value"])
        _add(
            peak_cpi["date"],
            f"CPI Peak ({peak_cpi['value']:.1f}%)",
            "cpi",
            f"Headline CPI YoY peaked at {peak_cpi['value']:.2f}%",
        )

    milestones.sort(key=lambda x: x["date"])
    return milestones


def get_macro_bundle(force_refresh: bool = False) -> dict[str, Any]:
    cache = get_cache()
    if not force_refresh:
        cached = cache.get(MACRO_CACHE_KEY)
        if cached:
            return cached

    stale = cache.get(MACRO_CACHE_KEY, allow_stale=True)

    effr = _fetch_nyfed_effr()
    bls = _fetch_bls_series()
    tnx = _fetch_yahoo_macro_symbol("^TNX", period="6y")
    irx = _fetch_yahoo_macro_symbol("^IRX", period="6y")
    vix = _fetch_yahoo_macro_symbol("^VIX", period="6y")
    spx = _fetch_yahoo_macro_symbol("^GSPC", period="6y")

    # Fill missing pieces from stale cache if any upstream failed
    if stale:
        if not effr:
            effr = stale.get("series", {}).get("effr", [])
        if not bls.get("cpi_yoy"):
            bls["cpi_yoy"] = stale.get("series", {}).get("cpi_yoy", [])
        if not bls.get("core_cpi_yoy"):
            bls["core_cpi_yoy"] = stale.get("series", {}).get("core_cpi_yoy", [])
        if not bls.get("unemployment"):
            bls["unemployment"] = stale.get("series", {}).get("unemployment", [])
        if not tnx:
            tnx = stale.get("series", {}).get("us10y", [])
        if not irx:
            irx = stale.get("series", {}).get("us3m", [])
        if not vix:
            vix = stale.get("series", {}).get("vix", [])
        if not spx:
            spx = stale.get("series", {}).get("spx", [])

    # Build monthly aligned dict
    effr_m = _to_monthly_last(effr)
    effr_avg_m = _to_monthly_avg(effr)
    tnx_m = _to_monthly_last(tnx)
    irx_m = _to_monthly_last(irx)
    vix_m = _to_monthly_last(vix)
    spx_m = _to_monthly_last(spx)
    cpi_m = _to_monthly_last(bls.get("cpi_yoy", []))
    core_cpi_m = _to_monthly_last(bls.get("core_cpi_yoy", []))
    unemp_m = _to_monthly_last(bls.get("unemployment", []))

    all_months = sorted(set(effr_m) | set(tnx_m) | set(spx_m))
    monthly = []
    last_cpi = None
    last_core = None
    last_unemp = None
    last_effr = None
    last_effr_avg = None
    for ym in all_months:
        if ym < "2019-01":
            continue
        if ym in cpi_m:
            last_cpi = cpi_m[ym]
        if ym in core_cpi_m:
            last_core = core_cpi_m[ym]
        if ym in unemp_m:
            last_unemp = unemp_m[ym]
        if ym in effr_m:
            last_effr = effr_m[ym]
        if ym in effr_avg_m:
            last_effr_avg = effr_avg_m[ym]
        monthly.append(
            {
                "month": ym,
                "effr": last_effr,
                "effr_avg": last_effr_avg,
                "us10y": tnx_m.get(ym),
                "us3m": irx_m.get(ym),
                "cpi_yoy": last_cpi,
                "core_cpi_yoy": last_core,
                "unemployment": last_unemp,
                "vix": vix_m.get(ym),
                "spx": spx_m.get(ym),
            }
        )

    # Current snapshot & 3M/1Y deltas
    def _latest(series: list[dict[str, Any]]) -> float | None:
        return series[-1]["value"] if series else None

    def _delta_months(m_list: list[dict[str, Any]], field: str, lookback: int) -> float | None:
        vals = [row[field] for row in m_list if row.get(field) is not None]
        if len(vals) <= lookback:
            return None
        return round(vals[-1] - vals[-1 - lookback], 2)

    latest_effr = _latest(effr)
    latest_10y = _latest(tnx)
    latest_3m = _latest(irx)
    latest_cpi = _latest(bls.get("cpi_yoy", []))
    latest_core = _latest(bls.get("core_cpi_yoy", []))
    latest_unemp = _latest(bls.get("unemployment", []))
    latest_vix = _latest(vix)

    effr_3m_chg = _delta_months(monthly, "effr", 3)
    effr_12m_chg = _delta_months(monthly, "effr", 12)
    us10y_3m_chg = _delta_months(monthly, "us10y", 3)
    us10y_12m_chg = _delta_months(monthly, "us10y", 12)

    # Determine current macro regime cleanly using completed-month 1M change in monthly-average EFFR (FRED FEDFUNDS standard)
    cur_ym = datetime.now(timezone.utc).strftime("%Y-%m")
    completed_monthly = [m for m in monthly if m["month"] < cur_ym and m.get("effr_avg") is not None]
    effr_avg_1m_chg = (
        round(completed_monthly[-1]["effr_avg"] - completed_monthly[-2]["effr_avg"], 2)
        if len(completed_monthly) >= 2
        else None
    )
    if effr_avg_1m_chg is not None and effr_avg_1m_chg >= 0.05:
        rate_regime = "Rising (≥ +0.05 pp)"
    elif effr_avg_1m_chg is not None and effr_avg_1m_chg <= -0.05:
        rate_regime = "Falling (≤ -0.05 pp)"
    else:
        rate_regime = "Steady (< 0.05 pp)"

    if latest_cpi is None:
        cpi_regime = "Unknown"
    elif latest_cpi < 2.5:
        cpi_regime = "Low (<2.5%)"
    elif latest_cpi <= 4.0:
        cpi_regime = "Moderate (2.5%–4.0%)"
    else:
        cpi_regime = "Elevated (>4.0%)"

    if latest_vix is None:
        vix_regime = "Unknown"
    elif latest_vix < 16:
        vix_regime = "Calm (<16)"
    elif latest_vix <= 24:
        vix_regime = "Normal (16–24)"
    else:
        vix_regime = "Stress (>24)"

    yield_curve = round(latest_10y - latest_3m, 2) if (latest_10y is not None and latest_3m is not None) else None

    milestones = _derive_milestones(effr, bls.get("cpi_yoy", []))

    bundle = sanitize_json(
        {
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "snapshot": {
                "effr": latest_effr,
                "effr_3m_chg": effr_3m_chg,
                "effr_12m_chg": effr_12m_chg,
                "effr_date": effr[-1]["date"] if effr else None,
                "us10y": latest_10y,
                "us10y_3m_chg": us10y_3m_chg,
                "us10y_12m_chg": us10y_12m_chg,
                "us3m": latest_3m,
                "yield_curve_10y_3m": yield_curve,
                "cpi_yoy": latest_cpi,
                "cpi_date": bls["cpi_yoy"][-1]["date"] if bls.get("cpi_yoy") else None,
                "core_cpi_yoy": latest_core,
                "unemployment": latest_unemp,
                "vix": latest_vix,
                "rate_regime": rate_regime,
                "cpi_regime": cpi_regime,
                "vix_regime": vix_regime,
            },
            "series": {
                "effr": effr[-1500:],
                "us10y": tnx[-1500:],
                "us3m": irx[-1500:],
                "vix": vix[-1500:],
                "spx": spx[-1500:],
                "cpi_yoy": bls.get("cpi_yoy", []),
                "core_cpi_yoy": bls.get("core_cpi_yoy", []),
                "unemployment": bls.get("unemployment", []),
            },
            "monthly": monthly,
            "milestones": milestones,
        }
    )

    # Cache only if we got meaningful primary data
    if effr or tnx:
        cache.set(MACRO_CACHE_KEY, bundle, MACRO_TTL_SECONDS)
    return bundle
