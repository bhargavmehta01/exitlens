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


app = FastAPI(title="ExitLens API", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health():
    cache = get_cache()
    return {"status": "ok", "macro_cached": cache.has_key(MACRO_CACHE_KEY)}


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

    @app.get("/{full_path:path}")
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
