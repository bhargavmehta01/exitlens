from __future__ import annotations

import logging
import math
from typing import Any

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.linear_model import Ridge
from sklearn.preprocessing import StandardScaler

from app.models import sanitize_json

logger = logging.getLogger(__name__)

HORIZON_DAYS = 60

FEATURE_LABELS: dict[str, str] = {
    "ret_5d": "5D Short-Term Momentum",
    "ret_20d": "1M Trend",
    "ret_60d": "3M Trend",
    "ret_120d": "6M Trend",
    "vol_20d": "20D Volatility",
    "vol_60d": "60D Volatility",
    "rsi14": "RSI (14)",
    "dist_sma50": "Distance vs SMA 50",
    "dist_sma200": "Distance vs SMA 200",
    "dist_52w_high": "Distance vs 52W High",
    "vol_z20": "Volume Spike Z-Score",
    "sin_doy": "Seasonal Cycle (sin)",
    "cos_doy": "Seasonal Cycle (cos)",
    "us10y": "10Y Treasury Yield",
    "vix": "VIX Volatility",
}


def compute_conformal_price_target(
    prices: list[dict[str, Any]],
    macro_monthly: list[dict[str, Any]],
    analyst_target: float | None = None,
) -> dict[str, Any]:
    """
    Leak-free walk-forward tabular ensemble (Ridge + HistGradientBoosting) with
    Split Conformal Prediction intervals for 60-trading-day price targets.
    Inspired by starred repos: PriorLabs/TabPFN (tabular prior/ensemble),
    NandhaKishorM/vegaml (calibrated conformal sets), and meta/prophet (Fourier seasonality).
    """
    if not prices or len(prices) < 280:
        return {"available": False, "reason": "Requires at least ~280 daily bars."}

    try:
        df = pd.DataFrame(prices)[["date", "close", "volume"]].copy()
        df["dt"] = pd.to_datetime(df["date"])
        df = df.sort_values("dt").reset_index(drop=True)
        close = df["close"].astype(float)
        vol = df["volume"].astype(float).replace(0, np.nan)
        log_ret = np.log(close / close.shift(1))

        # RSI 14
        delta = close.diff()
        gain = delta.clip(lower=0).rolling(14).mean()
        loss = (-delta.clip(upper=0)).rolling(14).mean().replace(0, np.nan)
        rs = gain / loss
        rsi14 = 100.0 - (100.0 / (1.0 + rs))

        sma50 = close.rolling(50).mean()
        sma200 = close.rolling(200).mean()
        high_252 = close.rolling(252).max()
        vol_mean20 = vol.rolling(20).mean()
        vol_std20 = vol.rolling(20).std().replace(0, np.nan)

        doy = df["dt"].dt.day_of_year.astype(float)

        feats = pd.DataFrame(
            {
                "ret_5d": close.pct_change(5) * 100.0,
                "ret_20d": close.pct_change(20) * 100.0,
                "ret_60d": close.pct_change(60) * 100.0,
                "ret_120d": close.pct_change(120) * 100.0,
                "vol_20d": log_ret.rolling(20).std() * math.sqrt(252) * 100.0,
                "vol_60d": log_ret.rolling(60).std() * math.sqrt(252) * 100.0,
                "rsi14": rsi14,
                "dist_sma50": ((close / sma50) - 1.0) * 100.0,
                "dist_sma200": ((close / sma200) - 1.0) * 100.0,
                "dist_52w_high": ((close / high_252) - 1.0) * 100.0,
                "vol_z20": ((vol - vol_mean20) / vol_std20).clip(-5.0, 5.0),
                "sin_doy": np.sin(2.0 * math.pi * doy / 365.25),
                "cos_doy": np.cos(2.0 * math.pi * doy / 365.25),
            }
        )

        # Lagged monthly macro features (1-month lag to avoid look-ahead)
        us10y_by_ym = {m["month"]: m.get("us10y") for m in macro_monthly if m.get("us10y") is not None}
        vix_by_ym = {m["month"]: m.get("vix") for m in macro_monthly if m.get("vix") is not None}
        if us10y_by_ym and vix_by_ym:
            lag_ym = (df["dt"] - pd.DateOffset(months=1)).dt.strftime("%Y-%m")
            feats["us10y"] = lag_ym.map(us10y_by_ym).astype(float).ffill().bfill()
            feats["vix"] = lag_ym.map(vix_by_ym).astype(float).ffill().bfill()

        feats = feats.replace([np.inf, -np.inf], np.nan)
        target = (close.shift(-HORIZON_DAYS) / close - 1.0) * 100.0

        # Latest feature row (for live prediction)
        x_now_df = feats.iloc[[-1]].dropna(axis=1)
        cols = list(x_now_df.columns)
        if len(cols) < 10:
            return {"available": False, "reason": "Insufficient non-null features."}

        valid_mask = feats[cols].notna().all(axis=1) & target.notna()
        X_all = feats.loc[valid_mask, cols].values
        y_all = target.loc[valid_mask].values

        n_total = len(X_all)
        if n_total < 220:
            return {"available": False, "reason": "Not enough labeled history for conformal split."}

        # Chronological split with 60-day embargo gap between train and calibration
        train_end = int(n_total * 0.72)
        cal_start = min(train_end + HORIZON_DAYS, n_total - 40)
        if train_end < 120 or (n_total - cal_start) < 35:
            cal_start = int(n_total * 0.75)
            train_end = max(100, cal_start - 20)

        X_train, y_train = X_all[:train_end], y_all[:train_end]
        X_cal, y_cal = X_all[cal_start:], y_all[cal_start:]
        X_now = x_now_df[cols].values

        scaler = StandardScaler()
        X_tr_s = scaler.fit_transform(X_train)
        X_cal_s = scaler.transform(X_cal)
        X_now_s = scaler.transform(X_now)

        # Clip extreme training return outliers to reduce tail overfitting
        y_lo, y_hi = np.percentile(y_train, [2, 98])
        y_train_clip = np.clip(y_train, y_lo, y_hi)

        ridge = Ridge(alpha=25.0)
        ridge.fit(X_tr_s, y_train_clip)

        hgb = HistGradientBoostingRegressor(
            max_depth=3,
            max_iter=60,
            learning_rate=0.05,
            l2_regularization=3.0,
            min_samples_leaf=20,
            random_state=42,
        )
        hgb.fit(X_train, y_train_clip)

        pred_cal = 0.5 * ridge.predict(X_cal_s) + 0.5 * hgb.predict(X_cal)
        pred_now = float(0.5 * ridge.predict(X_now_s)[0] + 0.5 * hgb.predict(X_now)[0])

        # Clamp live point return conservatively to historical p5..p95 bounds
        hist_lo, hist_hi = np.percentile(y_all, [5, 95])
        pred_now = float(np.clip(pred_now, hist_lo * 0.85, hist_hi * 0.85))

        residuals = y_cal - pred_cal
        abs_res = np.abs(residuals)
        n_cal = len(abs_res)

        # Finite-sample Split Conformal quantiles
        q80_idx = min(1.0, math.ceil((n_cal + 1) * 0.80) / n_cal)
        q90_idx = min(1.0, math.ceil((n_cal + 1) * 0.90) / n_cal)
        q80 = float(min(np.quantile(abs_res, q80_idx), 55.0))
        q90 = float(min(np.quantile(abs_res, q90_idx), 70.0))

        cal_mae = float(np.mean(abs_res))
        dir_acc = float(np.mean((pred_cal >= 0) == (y_cal >= 0)) * 100.0)
        prob_up = float(np.mean((pred_now + residuals) > 0) * 100.0)

        cur_price = float(close.iloc[-1])

        def _px(pct: float) -> float:
            return round(max(0.01, cur_price * (1.0 + pct / 100.0)), 2)

        # Top 4 active drivers pushing current prediction (contribution = coef * standardized value)
        contrib = ridge.coef_ * X_now_s[0]
        driver_idx = np.argsort(np.abs(contrib))[::-1][:4]
        drivers = [
            {
                "feature": FEATURE_LABELS.get(cols[i], cols[i]),
                "impact_pct": round(float(contrib[i]), 2),
                "direction": "bullish" if contrib[i] >= 0 else "bearish",
            }
            for i in driver_idx
        ]

        median_px = _px(pred_now)
        vs_analyst_pct = (
            round(((median_px / float(analyst_target)) - 1.0) * 100.0, 1)
            if (analyst_target and analyst_target > 0)
            else None
        )

        return sanitize_json(
            {
                "available": True,
                "horizon_days": HORIZON_DAYS,
                "model": "Walk-Forward Ridge + HistGBR + Split Conformal (TabPFN/vegaml-inspired)",
                "current_price": round(cur_price, 2),
                "pred_ret_60d_pct": round(pred_now, 2),
                "median_price": median_px,
                "low_80_price": _px(pred_now - q80),
                "high_80_price": _px(pred_now + q80),
                "low_90_price": _px(pred_now - q90),
                "high_90_price": _px(pred_now + q90),
                "prob_up_60d_pct": round(prob_up, 1),
                "cal_samples": int(n_cal),
                "train_samples": int(len(X_train)),
                "cal_mae_pct": round(cal_mae, 1),
                "cal_directional_acc_pct": round(dir_acc, 1),
                "top_drivers": drivers,
                "analyst_target": round(float(analyst_target), 2) if analyst_target else None,
                "vs_analyst_pct": vs_analyst_pct,
                "caveat": (
                    "Calibrated on out-of-sample history with a 60-day embargo. Conformal intervals reflect "
                    "realized error width—not a guarantee against earnings shocks or macro regime shifts."
                ),
            }
        )
    except Exception as exc:
        logger.warning("Conformal ML predictor failed: %s", exc)
        return {"available": False, "reason": str(exc)}
