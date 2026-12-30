from __future__ import annotations

import json
import logging
import sqlite3
import threading
import time
from datetime import datetime, timezone
from typing import Any

from app.models import sanitize_json
from app.services.cache import get_cache, get_db_path

logger = logging.getLogger(__name__)

TOP_BUYS_CACHE_KEY = "top_buys_v1"
TOP_BUYS_TTL = 4 * 3600

# Diversified, liquid 45-stock multi-sector universe
SCAN_UNIVERSE: list[str] = [
    # Mega-Cap Tech & Comm
    "NVDA", "MSFT", "AAPL", "GOOGL", "AMZN", "META", "NFLX", "DIS",
    # Semis & Cloud / Cyber
    "AVGO", "AMD", "TSM", "NET", "CRWD", "DDOG", "PANW", "PLTR", "ORCL", "CRM",
    # Financials & Payments
    "JPM", "GS", "BLK", "V", "MA",
    # Healthcare
    "LLY", "UNH", "JNJ", "ABBV", "ISRG",
    # Industrials & Aerospace/Defense
    "GE", "RTX", "LMT", "CAT", "BA",
    # Energy & Utilities / Power
    "XOM", "CVX", "CEG", "VST", "NEE",
    # Consumer & Retail
    "COST", "WMT", "TGT", "HD", "MCD",
    # REITs
    "RITM", "O",
]

_scan_lock = threading.Lock()
_scanning = False
_scanned_count = 0


def _extract_summary(d: dict[str, Any]) -> dict[str, Any] | None:
    if not d or not d.get("symbol"):
        return None
    q = d.get("quote") or {}
    br = d.get("buy_readiness") or {}
    sr = d.get("sell_readiness") or {}
    co = d.get("company") or {}
    h52 = d.get("high_52w_synthesis") or {}
    price = q.get("price")
    tgt = q.get("target_mean_price")
    upside = round(((tgt / price) - 1.0) * 100.0, 1) if (tgt and price and price > 0) else None
    buy_score = br.get("score")
    sell_score = sr.get("score")
    if buy_score is None or sell_score is None:
        return None
    return {
        "symbol": str(d["symbol"]).upper(),
        "name": co.get("short_name") or co.get("name") or d["symbol"],
        "price": round(float(price), 2) if isinstance(price, (int, float)) else None,
        "change_pct": round(float(q["day_change_pct"]), 2) if isinstance(q.get("day_change_pct"), (int, float)) else None,
        "buy_score": int(buy_score),
        "sell_score": int(sell_score),
        "action_zone": br.get("action_zone") or "Hold / Monitor",
        "sector": co.get("sector") or "Equity",
        "high_52w_label": h52.get("label"),
        "target_upside_pct": upside,
    }


def _collect_cached_entries() -> list[dict[str, Any]]:
    entries: dict[str, dict[str, Any]] = {}
    try:
        db_path = get_db_path()
        if not db_path.exists():
            return []
        with sqlite3.connect(str(db_path), timeout=5) as conn:
            rows = conn.execute(
                "SELECT key, payload FROM kv_cache WHERE key LIKE 'analysis_v12_%' OR key LIKE 'pf_fast_v1_%'"
            ).fetchall()
        for _, raw in rows:
            try:
                data = json.loads(raw)
                item = _extract_summary(data)
                if item:
                    entries[item["symbol"]] = item
            except Exception:
                continue
    except Exception as exc:
        logger.warning("Failed to scan cached analyses for top buys: %s", exc)
    return list(entries.values())


def _rank_items(items: list[dict[str, Any]], limit: int = 20) -> list[dict[str, Any]]:
    dedup: dict[str, dict[str, Any]] = {x["symbol"]: x for x in items}
    ranked = sorted(
        dedup.values(),
        key=lambda x: (int(x.get("buy_score") or 0), -int(x.get("sell_score") or 100)),
        reverse=True,
    )
    return ranked[:limit]


def _run_scan_worker(force_refresh: bool) -> None:
    global _scanning, _scanned_count
    from app.services.analytics import analyze_ticker

    collected: dict[str, dict[str, Any]] = {
        x["symbol"]: x for x in _collect_cached_entries()
    }
    cache = get_cache()
    try:
        for idx, sym in enumerate(SCAN_UNIVERSE, start=1):
            try:
                if not force_refresh and sym in collected:
                    pass
                else:
                    res = analyze_ticker(sym, force_refresh=force_refresh, portfolio_fast=True)
                    summary = _extract_summary(res)
                    if summary:
                        collected[summary["symbol"]] = summary
            except Exception as exc:
                logger.warning("Top-buys scan failed for %s: %s", sym, exc)
            finally:
                _scanned_count = idx
                # Incrementally publish progress every 5 tickers
                if idx % 5 == 0 or idx == len(SCAN_UNIVERSE):
                    ranked = _rank_items(list(collected.values()), limit=25)
                    payload = sanitize_json(
                        {
                            "updated_at": datetime.now(timezone.utc).isoformat(),
                            "scanning": idx < len(SCAN_UNIVERSE),
                            "scanned_count": idx,
                            "universe_size": len(SCAN_UNIVERSE),
                            "items": ranked,
                        }
                    )
                    cache.set(TOP_BUYS_CACHE_KEY, payload, ttl_seconds=TOP_BUYS_TTL)
            time.sleep(0.15)
    finally:
        with _scan_lock:
            _scanning = False


def start_background_top_buys_scan(force: bool = False) -> bool:
    global _scanning, _scanned_count
    cache = get_cache()
    if not force:
        cached = cache.get(TOP_BUYS_CACHE_KEY)
        if cached and not cached.get("scanning") and len(cached.get("items") or []) >= 15:
            return False
    with _scan_lock:
        if _scanning:
            return False
        _scanning = True
        _scanned_count = 0
    t = threading.Thread(target=_run_scan_worker, args=(force,), name="top-buys-scanner", daemon=True)
    t.start()
    return True


def get_top_buys(limit: int = 20, force_refresh: bool = False) -> dict[str, Any]:
    cache = get_cache()
    if force_refresh:
        start_background_top_buys_scan(force=True)
        cached = cache.get(TOP_BUYS_CACHE_KEY, allow_stale=True)
        items = _rank_items((cached.get("items") if cached else []) or _collect_cached_entries(), limit=limit)
        return sanitize_json(
            {
                "updated_at": (cached or {}).get("updated_at") or datetime.now(timezone.utc).isoformat(),
                "scanning": True,
                "scanned_count": _scanned_count,
                "universe_size": len(SCAN_UNIVERSE),
                "items": items,
            }
        )

    cached = cache.get(TOP_BUYS_CACHE_KEY)
    if cached and (cached.get("items") or []):
        items = _rank_items(cached["items"], limit=limit)
        return sanitize_json(
            {
                "updated_at": cached.get("updated_at"),
                "scanning": _scanning,
                "scanned_count": _scanned_count if _scanning else cached.get("scanned_count", len(SCAN_UNIVERSE)),
                "universe_size": len(SCAN_UNIVERSE),
                "items": items,
            }
        )

    # Not cached yet: return any already-cached analyses immediately and kick off background scan
    start_background_top_buys_scan(force=False)
    partial = _rank_items(_collect_cached_entries(), limit=limit)
    return sanitize_json(
        {
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "scanning": _scanning,
            "scanned_count": _scanned_count,
            "universe_size": len(SCAN_UNIVERSE),
            "items": partial,
        }
    )
