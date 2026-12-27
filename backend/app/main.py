from __future__ import annotations

import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.services.analytics import analyze_ticker
from app.services.cache import get_cache
from app.services.macro import MACRO_CACHE_KEY, get_macro_bundle
from app.services.market_data import search_tickers

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    get_cache()
    yield


app = FastAPI(title="ExitLens API", version="2.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET", "HEAD"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health():
    cache = get_cache()
    return {"status": "ok", "version": "2.0.0", "macro_cached": cache.has_key(MACRO_CACHE_KEY)}


@app.get("/api/search")
def search(q: str = Query(..., min_length=1, max_length=60)):
    return {"query": q, "results": search_tickers(q, limit=8)}


@app.get("/api/macro")
def macro(refresh: int = Query(0, ge=0, le=1)):
    try:
        return get_macro_bundle(force_refresh=bool(refresh))
    except Exception as exc:
        logger.exception("Macro endpoint failed")
        raise HTTPException(status_code=502, detail=f"Failed to load macro data: {exc}")


@app.get("/api/analyze/{ticker}")
def analyze(ticker: str, refresh: int = Query(0, ge=0, le=1)):
    clean = ticker.strip().upper()
    if not clean or len(clean) > 12:
        raise HTTPException(status_code=400, detail="Invalid ticker symbol.")
    try:
        return analyze_ticker(clean, force_refresh=bool(refresh))
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        logger.exception("Analysis failed for %s", clean)
        raise HTTPException(status_code=500, detail=f"Analysis failed for {clean}: {exc}")


@app.get("/api/compare")
def compare(tickers: str = Query(..., description="Comma-separated tickers, max 3")):
    syms = [t.strip().upper() for t in tickers.split(",") if t.strip()][:3]
    if not syms:
        raise HTTPException(status_code=400, detail="Provide at least one ticker.")
    items = []
    for sym in syms:
        try:
            d = analyze_ticker(sym)
            bt60 = d.get("backtest", {}).get("horizons", {}).get("60", {})
            moat = d.get("business_model", {}).get("competitive_moat", {})
            ue = d.get("business_model", {}).get("unit_economics", {})
            rm = d.get("business_model", {}).get("rate_cashflow_mechanics", {})
            ur = d.get("unclaimed_revenue", {}).get("latest", {}) or {}
            items.append(
                {
                    "symbol": d["symbol"],
                    "name": d["company"]["short_name"],
                    "price": d["quote"]["price"],
                    "market_cap": d["quote"]["market_cap"],
                    "action_zone": d["buy_readiness"]["action_zone"],
                    "buy_score": d["buy_readiness"]["score"],
                    "sell_score": d["sell_readiness"]["score"],
                    "high_52w_label": d["high_52w_synthesis"]["label"],
                    "rev_yoy_pct": ue.get("revenue_growth_yoy_pct"),
                    "rpo_yoy_pct": ur.get("rpo_yoy_pct"),
                    "gross_margin_pct": ue.get("gross_margin_pct"),
                    "cogs_pct_rev": ue.get("cogs_pct_rev"),
                    "op_margin_pct": ue.get("operating_margin_pct"),
                    "fcf_margin_pct": ue.get("fcf_margin_pct"),
                    "forward_pe": d["quote"]["forward_pe"],
                    "ev_to_revenue": d["quote"]["ev_to_revenue"],
                    "implied_10y_growth_pct": d["reverse_dcf"].get("implied_10y_growth_pct"),
                    "cash_pct_of_assets": rm.get("cash_pct_of_assets"),
                    "cash_is_material": rm.get("cash_is_material"),
                    "insider_signal": d["insiders"].get("signal"),
                    "backtest_60d_sell_hit_pct": bt60.get("sell_hit_rate_pct"),
                    "backtest_60d_buy_avg_pct": bt60.get("buy_avg_forward_ret_pct"),
                    "sharpe_5y": d["risk_profile"].get("sharpe_5y"),
                    "peer_pe_premium_flag": moat.get("peer_pe_premium_flag"),
                }
            )
        except Exception as exc:
            items.append({"symbol": sym, "error": str(exc)})
    return {"items": items}


# Serve compiled frontend static assets in production
STATIC_DIR = Path(
    os.environ.get(
        "EXITLENS_STATIC_DIR",
        str(Path(__file__).resolve().parents[2] / "frontend" / "dist"),
    )
)

if STATIC_DIR.exists():
    assets_dir = STATIC_DIR / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.api_route("/{full_path:path}", methods=["GET", "HEAD"])
    def serve_spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API endpoint not found")
        candidate = STATIC_DIR / full_path
        if full_path and candidate.exists() and candidate.is_file():
            return FileResponse(str(candidate))
        index_file = STATIC_DIR / "index.html"
        if index_file.exists():
            return FileResponse(str(index_file))
        raise HTTPException(status_code=404, detail="Frontend build not found")
