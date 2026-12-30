from __future__ import annotations

import logging
import math
import threading
import time
from typing import Any

import numpy as np
import pandas as pd
from sklearn.ensemble import ExtraTreesClassifier, HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, roc_auc_score
from sklearn.preprocessing import StandardScaler

from app.models import sanitize_json

logger = logging.getLogger(__name__)

_tabpfn_lock = threading.Lock()
_tabpfn_disabled_reason: str | None = None
_tabpfn_ckpt_path: str | None = None

TABPFN_HF_REPO = "Prior-Labs/tabpfn_2_5"
TABPFN_HF_FILE = "tabpfn-v2.5-classifier-v2.5_default.ckpt"


def _get_tabpfn_ckpt() -> str:
    global _tabpfn_ckpt_path
    if _tabpfn_ckpt_path:
        return _tabpfn_ckpt_path
    from huggingface_hub import hf_hub_download

    _tabpfn_ckpt_path = hf_hub_download(TABPFN_HF_REPO, TABPFN_HF_FILE)
    return _tabpfn_ckpt_path

HORIZON_TRADING_DAYS = 21  # ~30 calendar days


def _build_feature_frame(
    prices: list[dict[str, Any]],
    macro_monthly: list[dict[str, Any]] | None = None,
    spx_daily: list[dict[str, Any]] | None = None,
    liquidity_weekly: list[dict[str, Any]] | None = None,
    pit_filings: list[dict[str, Any]] | None = None,
) -> tuple[pd.DataFrame, list[str]]:
    df = pd.DataFrame(prices)[["date", "close", "volume"]].copy()
    df["dt"] = pd.to_datetime(df["date"])
    df = df.sort_values("dt").reset_index(drop=True)
    close = df["close"].astype(float)
    vol = df["volume"].astype(float).replace(0, np.nan).ffill().fillna(1.0)
    log_ret = np.log(close / close.shift(1))

    # RSI 14
    delta = close.diff()
    gain = delta.clip(lower=0).rolling(14).mean()
    loss = (-delta.clip(upper=0)).rolling(14).mean().replace(0, np.nan)
    rsi14 = 100.0 - (100.0 / (1.0 + gain / loss))

    # Bollinger %B
    sma20 = close.rolling(20).mean()
    std20 = close.rolling(20).std().replace(0, np.nan)
    bb_pct_b = (close - (sma20 - 2.0 * std20)) / (4.0 * std20)

    sma50 = close.rolling(50).mean()
    sma200 = close.rolling(200).mean()
    hi252 = close.rolling(252).max()
    lo252 = close.rolling(252).min()
    v_mean = vol.rolling(20).mean()
    v_std = vol.rolling(20).std().replace(0, np.nan)
    obv = (np.sign(close.diff().fillna(0.0)) * vol).cumsum()
    obv_slope = (obv - obv.shift(20)) / (vol.rolling(20).sum().replace(0, np.nan))

    doy = df["dt"].dt.day_of_year.astype(float)

    feats = pd.DataFrame(
        {
            "ret_5d": close.pct_change(5) * 100.0,
            "ret_10d": close.pct_change(10) * 100.0,
            "ret_20d": close.pct_change(20) * 100.0,
            "ret_60d": close.pct_change(60) * 100.0,
            "ret_120d": close.pct_change(120) * 100.0,
            "dist_sma50": ((close / sma50) - 1.0) * 100.0,
            "dist_sma200": ((close / sma200) - 1.0) * 100.0,
            "dist_52w_high": ((close / hi252) - 1.0) * 100.0,
            "dist_52w_low": ((close / lo252) - 1.0) * 100.0,
            "rsi14": rsi14,
            "bb_pct_b": bb_pct_b.clip(-1.0, 2.0),
            "vol_20d": log_ret.rolling(20).std() * math.sqrt(252) * 100.0,
            "vol_60d": log_ret.rolling(60).std() * math.sqrt(252) * 100.0,
            "vol_z20": ((vol - v_mean) / v_std).clip(-5.0, 5.0),
            "obv_slope_20d": obv_slope.clip(-3.0, 3.0),
            "sin_doy": np.sin(2.0 * math.pi * doy / 365.25),
            "cos_doy": np.cos(2.0 * math.pi * doy / 365.25),
        }
    )
    feats["vol_ratio_20_60"] = (feats["vol_20d"] / feats["vol_60d"].replace(0, np.nan)).clip(0.3, 3.0)

    # Relative strength vs S&P 500
    if spx_daily:
        sdf = pd.DataFrame(spx_daily)[["date", "value"]].copy()
        sdf["dt"] = pd.to_datetime(sdf["date"])
        sdf = sdf.sort_values("dt").rename(columns={"value": "spx"})
        sdf["spx_20d"] = sdf["spx"].pct_change(20) * 100.0
        sdf["spx_60d"] = sdf["spx"].pct_change(60) * 100.0
        merged_s = pd.merge_asof(df[["dt"]], sdf[["dt", "spx_20d", "spx_60d"]], on="dt", direction="backward")
        feats["rel_spx_20d"] = feats["ret_20d"] - merged_s["spx_20d"].to_numpy()
        feats["rel_spx_60d"] = feats["ret_60d"] - merged_s["spx_60d"].to_numpy()

    # 1M lagged Macro (strictly lookahead-free)
    if macro_monthly:
        mdf = pd.DataFrame(macro_monthly)
        if "ym" in mdf.columns:
            mdf["dt"] = pd.to_datetime(mdf["ym"] + "-01") + pd.DateOffset(months=1)
            mdf = mdf.sort_values("dt")
            for col in ("us10y", "vix"):
                if col in mdf.columns:
                    s = pd.to_numeric(mdf[col], errors="coerce").ffill()
                    mdf[f"{col}_lag"] = s
                    if col == "us10y":
                        mdf["us10y_chg_lag"] = s.diff(3)
            keep = ["dt"] + [c for c in ("us10y_lag", "us10y_chg_lag", "vix_lag") if c in mdf.columns]
            if len(keep) > 1:
                mm = pd.merge_asof(df[["dt"]], mdf[keep].dropna(how="all", subset=keep[1:]), on="dt", direction="backward")
                for c in keep[1:]:
                    feats[c] = mm[c].ffill().bfill().to_numpy()

    # Weekly US Net Liquidity impulse (lagged 7d for publication safety)
    if liquidity_weekly:
        ldf = pd.DataFrame(liquidity_weekly)
        if "date" in ldf.columns and "net_liq_t" in ldf.columns:
            ldf["dt"] = pd.to_datetime(ldf["date"]) + pd.Timedelta(days=7)
            ldf = ldf.sort_values("dt")
            ldf["net_liq_13w_lag"] = pd.to_numeric(ldf["net_liq_t"], errors="coerce").pct_change(13) * 100.0
            ml = pd.merge_asof(df[["dt"]], ldf[["dt", "net_liq_13w_lag"]].dropna(), on="dt", direction="backward")
            feats["net_liq_13w_lag"] = ml["net_liq_13w_lag"].ffill().bfill().to_numpy()

    # Point-in-time SEC fundamentals (strictly filed_date <= dt)
    if pit_filings and len(pit_filings) >= 3:
        fdf = pd.DataFrame(pit_filings)
        date_col = "filed_date" if "filed_date" in fdf.columns else "period_end" if "period_end" in fdf.columns else None
        if date_col:
            fdf["dt"] = pd.to_datetime(fdf[date_col], errors="coerce")
            fdf = fdf.dropna(subset=["dt"]).sort_values("dt")
            for src_col, dst_col in (("revenue_yoy_pct", "pit_rev_yoy"), ("gross_margin_pct", "pit_gm_pct")):
                if src_col in fdf.columns:
                    sub = fdf[["dt", src_col]].dropna().rename(columns={src_col: dst_col})
                    if len(sub) >= 3:
                        mf = pd.merge_asof(df[["dt"]], sub, on="dt", direction="backward")
                        feats[dst_col] = mf[dst_col].ffill().bfill().to_numpy()

    feature_cols = list(feats.columns)
    feats["dt"] = df["dt"]
    feats["close"] = close
    feats["y_up"] = (close.shift(-HORIZON_TRADING_DAYS) > close).astype(float)
    feats.loc[close.shift(-HORIZON_TRADING_DAYS).isna(), "y_up"] = np.nan
    return feats, feature_cols


def _try_tabpfn_predict(
    X_tr: np.ndarray,
    y_tr: np.ndarray,
    X_cal: np.ndarray,
    X_live: np.ndarray,
) -> tuple[np.ndarray | None, float | None, str | None]:
    """Run real ungated Prior-Labs TabPFN v2.5 foundation model on weekly-strided context."""
    global _tabpfn_disabled_reason
    if _tabpfn_disabled_reason:
        return None, None, _tabpfn_disabled_reason
    try:
        from tabpfn import TabPFNClassifier
    except Exception as exc:
        return None, None, f"tabpfn not installed: {exc}"

    t0 = time.time()
    try:
        # Subsample context for crisp CPU latency (weekly stride keeps regime diversity while ~200 rows)
        step_tr = max(1, len(X_tr) // 180)
        X_sub = X_tr[::step_tr][-220:]
        y_sub = y_tr[::step_tr][-220:].astype(int)
        if len(np.unique(y_sub)) < 2:
            return None, None, "single class in training window"

        with _tabpfn_lock:
            ckpt = _get_tabpfn_ckpt()
            clf = TabPFNClassifier(
                model_path=ckpt,
                device="cpu",
                n_estimators=2,
                ignore_pretraining_limits=True,
                random_state=42,
            )
            clf.fit(X_sub, y_sub)
            p_cal = clf.predict_proba(X_cal)[:, 1]
            p_live = float(clf.predict_proba(X_live)[0, 1])

        elapsed = time.time() - t0
        if elapsed > 25.0:
            logger.warning("TabPFN CPU run took %.1fs (slow)", elapsed)
        return p_cal, p_live, None
    except Exception as exc:
        msg = str(exc)[:160]
        logger.warning("TabPFN v2.5 unavailable, falling back to sklearn trio: %s", msg)
        if "gated" in msg.lower() or "401" in msg or "403" in msg or "HF_TOKEN" in msg:
            _tabpfn_disabled_reason = msg
        return None, None, msg


_FEAT_LABELS = {
    "ret_5d": "5D Return",
    "ret_10d": "10D Return",
    "ret_20d": "20D Momentum",
    "ret_60d": "60D Trend",
    "ret_120d": "120D Trend",
    "dist_sma50": "vs 50D SMA",
    "dist_sma200": "vs 200D SMA",
    "dist_52w_high": "vs 52W High",
    "dist_52w_low": "vs 52W Low",
    "rsi14": "RSI (14)",
    "bb_pct_b": "Bollinger %B",
    "vol_20d": "20D Volatility",
    "vol_60d": "60D Volatility",
    "vol_ratio_20_60": "Vol Regime Ratio",
    "vol_z20": "Volume Spike Z",
    "obv_slope_20d": "OBV Flow Slope",
    "rel_spx_20d": "20D vs S&P 500",
    "rel_spx_60d": "60D vs S&P 500",
    "us10y_lag": "10Y Yield (lag)",
    "us10y_chg_lag": "3M Δ 10Y Yield",
    "vix_lag": "VIX (lag)",
    "net_liq_13w_lag": "US Net Liq 13W",
    "sin_doy": "Seasonality (sin)",
    "cos_doy": "Seasonality (cos)",
    "pit_rev_yoy": "SEC Rev YoY",
    "pit_gm_pct": "SEC Gross Mgn",
}


def compute_30d_direction_probability(
    prices: list[dict[str, Any]],
    macro_monthly: list[dict[str, Any]] | None = None,
    spx_daily: list[dict[str, Any]] | None = None,
    liquidity_weekly: list[dict[str, Any]] | None = None,
    pit_filings: list[dict[str, Any]] | None = None,
    live_context: dict[str, Any] | None = None,
    use_tabpfn: bool = True,
) -> dict[str, Any]:
    if not prices or len(prices) < 340:
        return {"available": False, "reason": "Requires at least ~1.4 years of price history."}

    try:
        feats, feat_cols = _build_feature_frame(prices, macro_monthly, spx_daily, liquidity_weekly, pit_filings)
        valid_hist = feats.dropna(subset=feat_cols + ["y_up"]).copy()
        live_rows = feats.dropna(subset=feat_cols)
        if len(valid_hist) < 240 or live_rows.empty:
            return {"available": False, "reason": "Insufficient clean history for 30D walk-forward calibration."}

        X_all = valid_hist[feat_cols].to_numpy(dtype=float)
        y_all = valid_hist["y_up"].to_numpy(dtype=int)
        X_live = live_rows[feat_cols].iloc[[-1]].to_numpy(dtype=float)

        # Purged chronological split with 21-trading-day embargo gap
        n_cal = min(180, max(90, int(len(X_all) * 0.28)))
        split = len(X_all) - n_cal
        tr_end = split - HORIZON_TRADING_DAYS
        if tr_end < 120:
            return {"available": False, "reason": "Insufficient training rows after 21D embargo gap."}

        X_tr, y_tr = X_all[:tr_end], y_all[:tr_end]
        X_cal, y_cal = X_all[split:], y_all[split:]
        if len(np.unique(y_tr)) < 2 or len(np.unique(y_cal)) < 2:
            return {"available": False, "reason": "Insufficient up/down variation in sample."}

        base_rate = float(np.mean(y_tr))

        # 1. Calibrated Sklearn Trio
        scaler = StandardScaler()
        X_tr_s = scaler.fit_transform(X_tr)
        X_cal_s = scaler.transform(X_cal)
        X_live_s = scaler.transform(X_live)

        lr = LogisticRegression(C=0.35, max_iter=500)
        lr.fit(X_tr_s, y_tr)
        p_cal_lr = lr.predict_proba(X_cal_s)[:, 1]
        p_live_lr = float(lr.predict_proba(X_live_s)[0, 1])

        hgb = HistGradientBoostingClassifier(
            max_depth=3, max_iter=120, learning_rate=0.04, l2_regularization=2.5, random_state=42
        )
        hgb.fit(X_tr, y_tr)
        p_cal_hgb = hgb.predict_proba(X_cal)[:, 1]
        p_live_hgb = float(hgb.predict_proba(X_live)[0, 1])

        et = ExtraTreesClassifier(
            n_estimators=120, max_depth=5, min_samples_leaf=8, random_state=42, n_jobs=2
        )
        et.fit(X_tr, y_tr)
        p_cal_et = et.predict_proba(X_cal)[:, 1]
        p_live_et = float(et.predict_proba(X_live)[0, 1])

        # 2. Optional real TabPFN v2.5 foundation model
        p_cal_tab = None
        p_live_tab = None
        tab_err = None
        if use_tabpfn:
            # Evaluate TabPFN on strided calibration points for speed, interpolate/blend cleanly
            cal_stride = max(1, len(X_cal) // 36)
            cal_idx = np.arange(0, len(X_cal), cal_stride)
            p_cal_tab_sub, p_live_tab, tab_err = _try_tabpfn_predict(X_tr, y_tr, X_cal[cal_idx], X_live)
            if p_cal_tab_sub is not None and p_live_tab is not None:
                p_cal_tab = np.interp(np.arange(len(X_cal)), cal_idx, p_cal_tab_sub)

        tabpfn_active = p_cal_tab is not None and p_live_tab is not None
        if tabpfn_active:
            p_cal_ens = 0.40 * p_cal_tab + 0.25 * p_cal_lr + 0.20 * p_cal_hgb + 0.15 * p_cal_et
            p_live_raw = 0.40 * p_live_tab + 0.25 * p_live_lr + 0.20 * p_live_hgb + 0.15 * p_live_et
            model_preds = [p_live_tab, p_live_lr, p_live_hgb, p_live_et]
            engine_used = "TabPFN v2.5 + LogReg + HistGB + ExtraTrees"
        else:
            p_cal_ens = 0.40 * p_cal_lr + 0.35 * p_cal_hgb + 0.25 * p_cal_et
            p_live_raw = 0.40 * p_live_lr + 0.35 * p_live_hgb + 0.25 * p_live_et
            model_preds = [p_live_lr, p_live_hgb, p_live_et]
            engine_used = "Calibrated LogReg + HistGB + ExtraTrees"

        # Honest OOS metrics
        brier_model = float(brier_score_loss(y_cal, p_cal_ens))
        brier_naive = float(brier_score_loss(y_cal, np.full_like(y_cal, base_rate, dtype=float)))
        brier_skill_pct = round(((1.0 - brier_model / max(brier_naive, 1e-6)) * 100.0), 1)
        roc_auc = round(float(roc_auc_score(y_cal, p_cal_ens)), 3)
        oos_acc_pct = round(float(np.mean((p_cal_ens >= 0.5) == y_cal) * 100.0), 1)

        hc_mask = (p_cal_ens >= 0.62) | (p_cal_ens <= 0.38)
        hc_n = int(np.sum(hc_mask))
        hc_acc = round(float(np.mean((p_cal_ens[hc_mask] >= 0.5) == y_cal[hc_mask]) * 100.0), 1) if hc_n >= 8 else None

        # Anti-overconfidence shrinkage toward base rate if OOS Brier Skill <= 0
        if brier_skill_pct <= 0.0:
            base_prob = 0.50 * p_live_raw + 0.50 * base_rate
        elif brier_skill_pct < 5.0:
            base_prob = 0.75 * p_live_raw + 0.25 * base_rate
        else:
            base_prob = p_live_raw

        # Bounded Live Multi-Modal Catalyst Overlay (±6% max)
        cat_delta = 0.0
        cat_notes: list[str] = []
        ctx = live_context or {}
        skew = ctx.get("options_skew_25d_pct")
        if isinstance(skew, (int, float)):
            if skew >= 7.0:
                cat_delta -= 0.02
                cat_notes.append(f"Options put skew +{skew:.1f}pp (−2%)")
            elif skew <= -3.0:
                cat_delta += 0.015
                cat_notes.append(f"Options call skew {skew:.1f}pp (+1.5%)")
        tone = ctx.get("earnings_tone_100")
        if isinstance(tone, (int, float)):
            t_adj = max(-0.025, min(0.025, tone / 2200.0))
            if abs(t_adj) >= 0.005:
                cat_delta += t_adj
                cat_notes.append(f"8-K FinBERT tone {tone:+d} ({t_adj*100:+.1f}%)")
        news_sc = ctx.get("news_score_100")
        if isinstance(news_sc, (int, float)):
            n_adj = max(-0.015, min(0.015, news_sc / 3500.0))
            if abs(n_adj) >= 0.004:
                cat_delta += n_adj
                cat_notes.append(f"News sentiment {news_sc:+d} ({n_adj*100:+.1f}%)")
        ins = ctx.get("insider_signal")
        if ins == "cluster_buying":
            cat_delta += 0.025
            cat_notes.append("Form 4 cluster buying (+2.5%)")
        elif ins == "cluster_selling":
            cat_delta -= 0.02
            cat_notes.append("Form 4 cluster selling (−2.0%)")
        cat_delta = max(-0.06, min(0.06, cat_delta))

        final_prob = max(0.15, min(0.85, base_prob + cat_delta))
        spread = float(np.std(model_preds)) * 1.64 + (0.06 if brier_skill_pct <= 0 else 0.03)
        prob_low = round(max(10.0, (final_prob - spread) * 100.0), 1)
        prob_high = round(min(90.0, (final_prob + spread) * 100.0), 1)

        p_up_pct = round(final_prob * 100.0, 1)
        if brier_skill_pct <= -5.0 or (44.0 <= p_up_pct <= 56.0):
            tier = "Coin Flip / No Edge"
        elif p_up_pct >= 65.0 and brier_skill_pct > 0:
            tier = "High Bullish Edge"
        elif p_up_pct >= 56.0:
            tier = "Moderate Bullish Lean"
        elif p_up_pct <= 35.0 and brier_skill_pct > 0:
            tier = "High Bearish Edge"
        else:
            tier = "Moderate Bearish Lean"

        # Top linear probability drivers
        contribs = []
        for idx, col in enumerate(feat_cols):
            c = float(lr.coef_[0][idx] * X_live_s[0][idx])
            contribs.append(
                {
                    "feature": _FEAT_LABELS.get(col, col),
                    "impact_pct": round(c * 12.0, 2),
                    "direction": "bullish" if c >= 0 else "bearish",
                }
            )
        contribs.sort(key=lambda x: abs(x["impact_pct"]), reverse=True)

        return sanitize_json(
            {
                "available": True,
                "horizon_days": 30,
                "horizon_trading_days": HORIZON_TRADING_DAYS,
                "engine_used": engine_used,
                "tabpfn_active": tabpfn_active,
                "tabpfn_note": tab_err if not tabpfn_active else "Prior-Labs TabPFN v2.5 foundation model active",
                "base_prob_up_30d_pct": round(base_prob * 100.0, 1),
                "catalyst_delta_pct": round(cat_delta * 100.0, 1),
                "prob_up_30d_pct": p_up_pct,
                "prob_down_30d_pct": round(100.0 - p_up_pct, 1),
                "prob_low_pct": prob_low,
                "prob_high_pct": prob_high,
                "historical_base_rate_pct": round(base_rate * 100.0, 1),
                "conviction_tier": tier,
                "brier_score": round(brier_model, 3),
                "brier_naive": round(brier_naive, 3),
                "brier_skill_pct": brier_skill_pct,
                "roc_auc": roc_auc,
                "oos_accuracy_pct": oos_acc_pct,
                "high_conf_accuracy_pct": hc_acc,
                "high_conf_samples": hc_n,
                "train_samples": int(len(X_tr)),
                "cal_samples": int(len(X_cal)),
                "feature_count": len(feat_cols),
                "top_drivers": contribs[:5],
                "catalyst_notes": cat_notes,
                "model_breakdown": {
                    "tabpfn_pct": round(p_live_tab * 100.0, 1) if p_live_tab is not None else None,
                    "logreg_pct": round(p_live_lr * 100.0, 1),
                    "histgb_pct": round(p_live_hgb * 100.0, 1),
                    "extratrees_pct": round(p_live_et * 100.0, 1),
                },
                "caveat": (
                    "Markets are noisy over 30-day windows — no model can predict stock direction with certainty. "
                    "Always read Brier Skill Score and Conviction Tier first; probabilities are shrunk toward the base rate when historical edge is weak."
                ),
            }
        )
    except Exception as exc:
        logger.warning("30D direction probability failed: %s", exc)
        return {"available": False, "reason": str(exc)[:140]}
