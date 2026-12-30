from __future__ import annotations

import io
import logging
import math
import zipfile
from typing import Any

import httpx
import numpy as np
import pandas as pd
import yfinance as yf
from scipy import stats

from app.models import sanitize_json
from app.services.cache import get_cache

logger = logging.getLogger(__name__)

FF5_URL = "https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/ftp/F-F_Research_Data_5_Factors_2x3_daily_CSV.zip"
MOM_URL = "https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/ftp/F-F_Momentum_Factor_daily_CSV.zip"
FF_CACHE_KEY = "ff5_factors_daily_v1"
FF_TTL = 24 * 3600


def _parse_french_zip(raw_bytes: bytes) -> pd.DataFrame:
    with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
        name = zf.namelist()[0]
        text = zf.read(name).decode("latin-1", errors="ignore")
    rows = []
    for line in text.splitlines():
        parts = [p.strip() for p in line.split(",")]
        if not parts or len(parts[0]) != 8 or not parts[0].isdigit():
            if rows and (not line.strip() or "Annual" in line or "Copyright" in line):
                break
            continue
        vals = []
        ok = True
        for p in parts[1:]:
            try:
                vals.append(float(p) / 100.0)
            except ValueError:
                ok = False
                break
        if ok:
            rows.append((parts[0], *vals))
    if not rows:
        raise ValueError("No daily rows parsed from Ken French CSV.")
    n_cols = len(rows[0]) - 1
    if n_cols == 6:
        cols = ["date", "Mkt-RF", "SMB", "HML", "RMW", "CMA", "RF"]
    elif n_cols == 1:
        cols = ["date", "Mom"]
    else:
        cols = ["date"] + [f"F{i}" for i in range(n_cols)]
    df = pd.DataFrame(rows, columns=cols)
    df["dt"] = pd.to_datetime(df["date"], format="%Y%m%d")
    return df.drop(columns=["date"]).set_index("dt").sort_index()


def get_ff5_mom_daily() -> tuple[pd.DataFrame, str]:
    cache = get_cache()
    cached = cache.get(FF_CACHE_KEY)
    if cached and cached.get("rows"):
        df = pd.DataFrame(cached["rows"])
        df["dt"] = pd.to_datetime(df["dt"])
        return df.set_index("dt").sort_index(), cached.get("source", "Ken French Data Library")

    # Primary: Official Ken French 5-Factor + Momentum Daily Data
    try:
        with httpx.Client(timeout=20.0, headers={"User-Agent": "Fulcrum/3.0"}) as client:
            r5 = client.get(FF5_URL)
            r5.raise_for_status()
            rm = client.get(MOM_URL)
            rm.raise_for_status()
        df5 = _parse_french_zip(r5.content)
        dfm = _parse_french_zip(rm.content)
        merged = df5.join(dfm, how="inner").dropna().tail(520)  # ~2 years of daily factors
        if len(merged) >= 120:
            ser = merged.reset_index()
            ser["dt"] = ser["dt"].dt.strftime("%Y-%m-%d")
            cache.set(FF_CACHE_KEY, {"source": "Ken French Data Library", "rows": ser.to_dict(orient="records")}, FF_TTL)
            return merged, "Ken French Data Library"
    except Exception as exc:
        logger.warning("Ken French FF5 download failed, using ETF proxy: %s", exc)

    # Fallback: Liquid Factor ETFs
    px = yf.download(["SPY", "IWM", "IWD", "IWF", "QUAL", "MTUM"], period="2y", interval="1d", auto_adjust=True, progress=False)
    closes = px["Close"] if isinstance(px.columns, pd.MultiIndex) else px
    rets = closes.pct_change().dropna()
    df = pd.DataFrame(index=rets.index)
    rf_daily = 0.04 / 252.0
    df["Mkt-RF"] = rets["SPY"] - rf_daily
    df["SMB"] = rets["IWM"] - rets["SPY"]
    df["HML"] = rets["IWD"] - rets["IWF"]
    df["RMW"] = rets["QUAL"] - rets["SPY"]
    df["CMA"] = rets["IWD"] - rets["MTUM"]
    df["Mom"] = rets["MTUM"] - rets["SPY"]
    df["RF"] = rf_daily
    df = df.dropna().tail(520)
    ser = df.reset_index()
    ser.columns = ["dt", *df.columns]
    ser["dt"] = pd.to_datetime(ser["dt"]).dt.strftime("%Y-%m-%d")
    cache.set(FF_CACHE_KEY, {"source": "ETF Factor Proxy", "rows": ser.to_dict(orient="records")}, 6 * 3600)
    return df, "ETF Factor Proxy"


FACTOR_META = [
    ("Mkt-RF", "Market Beta (Mkt-RF)", "Sensitivity to broad US stock market swings."),
    ("SMB", "Size (SMB)", "Positive = small-cap tilt; Negative = mega-cap tilt."),
    ("HML", "Value (HML)", "Positive = value/cheap multiples; Negative = growth tilt."),
    ("RMW", "Quality / Profit (RMW)", "Positive = high-profitability compounders; Negative = unprofitable/speculative."),
    ("CMA", "Investment (CMA)", "Positive = conservative capex; Negative = aggressive spenders."),
    ("Mom", "Momentum (Mom)", "Positive = riding recent winners; Negative = contrarian/mean-reversion."),
]


def compute_portfolio_factors(
    symbols: list[str],
    weights: np.ndarray,
    closes_df: pd.DataFrame | None = None,
) -> dict[str, Any]:
    if len(symbols) < 1:
        return {"available": False}
    try:
        ff_df, source = get_ff5_mom_daily()
        if closes_df is None or closes_df.empty:
            raw = yf.download(symbols[:60], period="2y", interval="1d", auto_adjust=True, progress=False)
            if raw is None or raw.empty:
                return {"available": False}
            closes_df = raw["Close"] if isinstance(raw.columns, pd.MultiIndex) else raw[["Close"]]
            if not isinstance(raw.columns, pd.MultiIndex) and len(symbols) == 1:
                closes_df.columns = symbols[:1]

        raw_rets = closes_df.pct_change()
        valid_cols = [s for s in symbols if s in raw_rets.columns and int(raw_rets[s].notna().sum()) >= 30]
        if not valid_cols:
            return {"available": False}

        w = np.array([weights[symbols.index(s)] for s in valid_cols], dtype=float)
        w = w / max(w.sum(), 1e-9)
        p_rets = raw_rets[valid_cols].fillna(0.0).to_numpy() @ w
        port_s = pd.Series(p_rets, index=pd.to_datetime(raw_rets.index).tz_localize(None), name="port")
        ff_idx = ff_df.copy()
        ff_idx.index = pd.to_datetime(ff_idx.index).tz_localize(None)

        joined = ff_idx.join(port_s, how="inner").dropna()
        if len(joined) < 40:
            return {"available": False, "reason": "Insufficient overlapping trading days"}

        y = (joined["port"] - joined["RF"]).to_numpy(dtype=float)
        cols = [k for k, _, _ in FACTOR_META]
        X_raw = joined[cols].to_numpy(dtype=float)
        X = np.column_stack([np.ones(len(y)), X_raw])

        coef, _, _, _ = np.linalg.lstsq(X, y, rcond=None)
        y_hat = X @ coef
        resid = y - y_hat
        n, k = X.shape
        dof = max(1, n - k)
        s2 = float(np.sum(resid * resid) / dof)
        cov_b = s2 * np.linalg.pinv(X.T @ X)
        se = np.sqrt(np.maximum(np.diag(cov_b), 1e-18))
        t_stats = coef / se
        p_vals = 2.0 * (1.0 - stats.t.cdf(np.abs(t_stats), df=dof))
        ss_tot = float(np.sum((y - y.mean()) ** 2))
        r2 = float(max(0.0, 1.0 - np.sum(resid ** 2) / max(ss_tot, 1e-12)))

        ann_alpha_pct = round(float(coef[0] * 252.0 * 100.0), 2)
        factors_out = []
        warnings_out = []
        for idx, (key, name, desc) in enumerate(FACTOR_META, start=1):
            b = float(coef[idx])
            ts = float(t_stats[idx])
            pv = float(p_vals[idx])
            sig = pv < 0.10
            factors_out.append(
                {
                    "key": key,
                    "name": name,
                    "beta": round(b, 2),
                    "t_stat": round(ts, 2),
                    "p_value": round(pv, 3),
                    "significant": sig,
                    "interpretation": desc,
                }
            )
            if key == "Mkt-RF" and b > 1.25:
                warnings_out.append(f"High equity market beta ({b:.2f}x): portfolio amplifies S&P 500 drawdowns.")
            elif key == "RMW" and b < -0.35 and sig:
                warnings_out.append(f"Negative Profitability/Quality exposure ({b:.2f}): tilted toward speculative/lower-margin names.")
            elif key == "SMB" and b > 0.45 and sig:
                warnings_out.append(f"Heavy Small-Cap tilt ({b:.2f}): higher rate & credit-spread sensitivity.")
            elif key == "HML" and b < -0.45 and sig:
                warnings_out.append(f"Strong Growth/Long-Duration tilt (HML {b:.2f}): vulnerable to 10Y Treasury yield spikes.")
            elif key == "Mom" and b > 0.45 and sig:
                warnings_out.append(f"Crowded Momentum exposure ({b:.2f}): vulnerable to sudden factor rotation / whipsaws.")

        # Gold / Metals correlation check (key for precious-metals-heavy portfolios)
        gold_beta = None
        gold_corr = None
        try:
            gld = yf.download("GLD", period="2y", interval="1d", auto_adjust=True, progress=False)
            if gld is not None and not gld.empty:
                g_close = gld["Close"].squeeze()
                g_ret = g_close.pct_change().dropna()
                g_ret.index = pd.to_datetime(g_ret.index).tz_localize(None)
                gj = pd.concat([joined["port"], g_ret.rename("gld")], axis=1, sort=True).dropna()
                if len(gj) >= 40 and gj["gld"].std() > 0:
                    gold_corr = round(float(gj["port"].corr(gj["gld"])), 2)
                    gold_beta = round(float(np.cov(gj["port"], gj["gld"])[0, 1] / np.var(gj["gld"])), 2)
                    if gold_corr >= 0.50:
                        warnings_out.append(f"Elevated Precious Metals/Gold sensitivity (r={gold_corr:.2f}, β={gold_beta:.2f} vs GLD).")
        except Exception:
            pass

        return sanitize_json(
            {
                "available": True,
                "data_source": source,
                "n_days": int(n),
                "date_range": f"{joined.index[0].strftime('%Y-%m-%d')} to {joined.index[-1].strftime('%Y-%m-%d')}",
                "ann_alpha_pct": ann_alpha_pct,
                "alpha_t_stat": round(float(t_stats[0]), 2),
                "r_squared": round(r2, 3),
                "factors": factors_out,
                "gold_beta": gold_beta,
                "gold_corr": gold_corr,
                "crowding_warnings": warnings_out,
            }
        )
    except Exception as exc:
        logger.warning("Fama-French factor attribution failed: %s", exc)
        return {"available": False, "reason": str(exc)[:120]}
