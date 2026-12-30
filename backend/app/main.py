from __future__ import annotations

import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from app.models import sanitize_json
from app.services.analytics import analyze_ticker
from app.services.auth import (
    SESSION_COOKIE,
    SESSION_TTL_SECONDS,
    authenticate_user,
    consume_oauth_state,
    create_oauth_state,
    delete_session,
    get_optional_user,
    init_auth_db,
    register_user,
    require_user,
)
from app.services.cache import get_cache
from app.services.liquidity import get_liquidity_bundle
from app.services.macro import MACRO_CACHE_KEY, get_macro_bundle
from app.services.market_data import fetch_trending_tickers, search_tickers
from app.services.politicians import fetch_recent_congress_trades
from app.services.top_buys import get_top_buys, start_background_top_buys_scan
from app.services.alerts import (
    dispatch_webhook,
    evaluate_user_alerts,
    get_alert_settings,
    init_alerts_db,
    save_alert_settings,
    start_background_alert_watchdog,
)
from app.services.portfolio import (
    add_watchlist_symbol,
    create_manual_account,
    delete_account,
    delete_position,
    get_portfolio_dashboard,
    get_user_symbol_position,
    get_user_watchlist,
    get_watchlist_dashboard,
    import_schwab_csv,
    init_portfolio_db,
    invalidate_portfolio_cache,
    remove_watchlist_symbol,
    replace_user_watchlist,
    upsert_manual_position,
)
from app.services.schwab import (
    build_authorize_url,
    delete_schwab_connection,
    exchange_code_and_store,
    get_schwab_status,
    init_schwab_db,
    sync_all_schwab_connections,
    sync_schwab_connection,
)
from app.services.wsp_finbert import (
    get_wsp_status,
    run_wsp_comparison,
    save_active_patch,
    start_background_wsp_warmup,
)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    get_cache()
    init_auth_db()
    init_portfolio_db()
    init_schwab_db()
    init_alerts_db()
    start_background_top_buys_scan(force=False)
    start_background_wsp_warmup()
    start_background_alert_watchdog()
    yield


app = FastAPI(title="Fulcrum API", version="3.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["GET", "POST", "DELETE", "HEAD"],
    allow_headers=["*"],
)


def _set_session_cookie(response: Response, request: Request, token: str) -> None:
    proto = request.headers.get("x-forwarded-proto", request.url.scheme)
    is_secure = proto == "https"
    response.set_cookie(
        key=SESSION_COOKIE,
        value=token,
        max_age=SESSION_TTL_SECONDS,
        httponly=True,
        samesite="lax",
        secure=is_secure,
        path="/",
    )


class AuthRegisterBody(BaseModel):
    email: str
    password: str
    display_name: str = ""


class AuthLoginBody(BaseModel):
    email: str
    password: str


class ManualAccountBody(BaseModel):
    account_name: str
    owner_label: str = "Mine"
    cash_balance: float = 0.0


class ManualPositionBody(BaseModel):
    account_id: int
    symbol: str
    quantity: float
    avg_cost: float | None = None
    entry_date: str | None = None
    target_return_pct: float | None = None
    loss_limit_pct: float | None = None


class SchwabStartBody(BaseModel):
    label: str = "Schwab"
    owner_label: str = "Mine"


class WatchlistAddBody(BaseModel):
    symbol: str


class WatchlistSyncBody(BaseModel):
    symbols: list[str]


# --- Public Research Endpoints ---

@app.get("/api/health")
def health():
    cache = get_cache()
    return {"status": "ok", "version": "3.0.0", "macro_cached": cache.has_key(MACRO_CACHE_KEY)}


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


@app.get("/api/liquidity")
def liquidity(refresh: int = Query(0, ge=0, le=1)):
    try:
        macro_b = get_macro_bundle()
        effr = macro_b.get("snapshot", {}).get("effr") if macro_b else None
        return get_liquidity_bundle(effr_latest=effr, force_refresh=bool(refresh))
    except Exception as exc:
        logger.exception("Liquidity endpoint failed")
        raise HTTPException(status_code=502, detail=f"Failed to load liquidity data: {exc}")


@app.get("/api/politicians/recent")
def recent_politicians(limit: int = Query(25, ge=1, le=60), refresh: bool = Query(False)):
    return sanitize_json(fetch_recent_congress_trades(limit=limit, force_refresh=refresh))


@app.get("/api/trending")
def trending(refresh: int = Query(0, ge=0, le=1)):
    return fetch_trending_tickers(force_refresh=bool(refresh))


@app.get("/api/top-buys")
def top_buys(limit: int = Query(20, ge=1, le=30), refresh: int = Query(0, ge=0, le=1)):
    return sanitize_json(get_top_buys(limit=limit, force_refresh=bool(refresh)))


# --- Real FinBERT Weight-Space Programming (WSP) Endpoints ---

class WspRunBody(BaseModel):
    symbol: str | None = None
    name: str = "Custom WSP Patch"
    alpha_early: float = 1.0
    alpha_mid: float = 1.0
    alpha_late: float = 1.0
    head_scales_l11: list[float] = [1.0] * 12
    svd_top_k: int = 3
    risk_axis_gain: float = 1.0
    custom_text: str | None = None


class WspPatchBody(BaseModel):
    name: str = "Colab Calibrated Patch"
    alpha_early: float = 1.0
    alpha_mid: float = 1.0
    alpha_late: float = 1.0
    head_scales_l11: list[float] = [1.0] * 12
    svd_top_k: int = 3
    risk_axis_gain: float = 1.0
    source: str = "colab"
    oos_dir_acc_pct: float | None = None
    oos_ic: float | None = None
    baseline_dir_acc_pct: float | None = None
    baseline_ic: float | None = None
    calibrated_at: str | None = None
    notes: str | None = None


@app.get("/api/wsp/status")
def wsp_status():
    return sanitize_json(get_wsp_status())


@app.post("/api/wsp/finbert/run")
def wsp_finbert_run(body: WspRunBody):
    items: list[dict[str, str]] = []
    if body.symbol:
        clean = body.symbol.strip().upper()
        try:
            data = analyze_ticker(clean, force_refresh=False)
            for n in (data.get("news") or [])[:8]:
                t = str(n.get("title") or "").strip()
                if t:
                    items.append({"source": "news", "text": t})
            fd = (data.get("business_model") or {}).get("filing_diff") or {}
            for s in (fd.get("new_sentences") or [])[:5]:
                st = str(s or "").strip()
                if st:
                    items.append({"source": "sec_10q", "text": st})
        except Exception as exc:
            logger.warning("WSP run could not load ticker %s snippets: %s", clean, exc)
    if body.custom_text and body.custom_text.strip():
        items.append({"source": "custom", "text": body.custom_text.strip()})
    if not items:
        raise HTTPException(status_code=400, detail="No headlines, SEC 10-Q sentences, or custom text available to score.")
    recipe = body.model_dump(exclude={"symbol", "custom_text"})
    try:
        return sanitize_json(run_wsp_comparison(items, recipe))
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/wsp/patch")
def wsp_save_patch(body: WspPatchBody, user: dict = Depends(require_user)):
    return sanitize_json(save_active_patch(body.model_dump()))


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


# --- Private Auth Endpoints ---

@app.get("/api/auth/me")
def auth_me(request: Request):
    user = get_optional_user(request)
    return {"authenticated": bool(user), "user": user}


@app.post("/api/auth/register")
def auth_register(body: AuthRegisterBody, request: Request, response: Response):
    try:
        user, token = register_user(body.email, body.password, body.display_name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    _set_session_cookie(response, request, token)
    return {"authenticated": True, "user": user}


@app.post("/api/auth/login")
def auth_login(body: AuthLoginBody, request: Request, response: Response):
    try:
        user, token = authenticate_user(body.email, body.password)
    except ValueError as exc:
        raise HTTPException(status_code=401, detail=str(exc))
    _set_session_cookie(response, request, token)
    return {"authenticated": True, "user": user}


@app.post("/api/auth/logout")
def auth_logout(request: Request, response: Response):
    delete_session(request.cookies.get(SESSION_COOKIE))
    response.delete_cookie(SESSION_COOKIE, path="/")
    return {"ok": True}


# --- Private Portfolio Endpoints (Strictly Authenticated & Per-User Isolated) ---

@app.get("/api/portfolio")
def portfolio_dashboard(refresh: int = Query(0, ge=0, le=1), user: dict = Depends(require_user)):
    return get_portfolio_dashboard(user["id"], analyze_ticker, force_refresh=bool(refresh))


@app.get("/api/portfolio/position/{symbol}")
def portfolio_symbol_lookup(symbol: str, user: dict = Depends(require_user)):
    return get_user_symbol_position(user["id"], symbol)


@app.post("/api/portfolio/import-csv")
async def portfolio_import_csv(
    file: UploadFile = File(...),
    account_name: str = Form("Schwab Account"),
    owner_label: str = Form("Mine"),
    user: dict = Depends(require_user),
):
    raw = await file.read()
    if len(raw) > 5 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="CSV file too large (max 5MB).")
    try:
        text = raw.decode("utf-8-sig", errors="replace")
        res = import_schwab_csv(user["id"], text, account_name, owner_label)
        invalidate_portfolio_cache(user["id"], clear_stale=True)
        return res
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/portfolio/accounts")
def portfolio_create_account(body: ManualAccountBody, user: dict = Depends(require_user)):
    aid = create_manual_account(user["id"], body.account_name, body.owner_label, body.cash_balance)
    return {"id": aid}


@app.delete("/api/portfolio/accounts/{account_id}")
def portfolio_delete_account(account_id: int, user: dict = Depends(require_user)):
    delete_account(user["id"], account_id)
    invalidate_portfolio_cache(user["id"], clear_stale=True)
    return {"ok": True}


@app.post("/api/portfolio/positions")
def portfolio_upsert_position(body: ManualPositionBody, user: dict = Depends(require_user)):
    try:
        upsert_manual_position(
            user["id"],
            body.account_id,
            body.symbol,
            body.quantity,
            body.avg_cost,
            body.entry_date,
            body.target_return_pct,
            body.loss_limit_pct,
        )
        return {"ok": True}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.delete("/api/portfolio/positions/{position_id}")
def portfolio_delete_position(position_id: int, user: dict = Depends(require_user)):
    delete_position(user["id"], position_id)
    return {"ok": True}


# --- Private Saved Watchlist Endpoints (Strictly Per-User Isolated) ---

@app.get("/api/watchlist/dashboard")
def watchlist_dashboard(
    request: Request,
    symbols: str = Query("", description="Comma-separated symbols for guests"),
    refresh: int = Query(0, ge=0, le=1),
):
    user = get_optional_user(request)
    if symbols.strip():
        sym_list = [s.strip().upper() for s in symbols.split(",") if s.strip()]
    elif user:
        sym_list = get_user_watchlist(user["id"])
    else:
        sym_list = ["NET", "CRWD", "AAPL"]
    return sanitize_json(
        get_watchlist_dashboard(
            sym_list,
            user_id=user["id"] if user else None,
            analyze_fn=analyze_ticker,
            force_refresh=bool(refresh),
        )
    )


@app.get("/api/watchlist")
def watchlist_get(user: dict = Depends(require_user)):
    return {"symbols": get_user_watchlist(user["id"])}


@app.post("/api/watchlist")
def watchlist_add(body: WatchlistAddBody, user: dict = Depends(require_user)):
    try:
        return {"symbols": add_watchlist_symbol(user["id"], body.symbol)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.put("/api/watchlist")
def watchlist_replace(body: WatchlistSyncBody, user: dict = Depends(require_user)):
    return {"symbols": replace_user_watchlist(user["id"], body.symbols)}


@app.delete("/api/watchlist/{symbol}")
def watchlist_delete(symbol: str, user: dict = Depends(require_user)):
    return {"symbols": remove_watchlist_symbol(user["id"], symbol)}


# --- Official Charles Schwab OAuth2 Endpoints ---

@app.get("/api/schwab/status")
def schwab_status(user: dict = Depends(require_user)):
    return get_schwab_status(user["id"])


@app.post("/api/schwab/connect/start")
def schwab_connect_start(body: SchwabStartBody, user: dict = Depends(require_user)):
    state = create_oauth_state(user["id"], body.label, body.owner_label)
    try:
        url = build_authorize_url(state)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"authorize_url": url}


@app.get("/api/schwab/callback")
def schwab_callback(code: str = Query(...), state: str = Query(...)):
    meta = consume_oauth_state(state)
    if not meta:
        return RedirectResponse(url="/?tab=portfolio&schwab=invalid_state")
    try:
        conn_id = exchange_code_and_store(meta["user_id"], code, meta["label"], meta["owner_label"])
        sync_schwab_connection(meta["user_id"], conn_id)
        return RedirectResponse(url="/?tab=portfolio&schwab=connected")
    except Exception as exc:
        logger.exception("Schwab OAuth callback failed")
        return RedirectResponse(url=f"/?tab=portfolio&schwab=error")


@app.post("/api/schwab/sync-all")
def schwab_sync_all(user: dict = Depends(require_user)):
    res = sync_all_schwab_connections(user["id"])
    invalidate_portfolio_cache(user["id"])
    return res


@app.post("/api/schwab/sync/{conn_id}")
def schwab_sync(conn_id: int, user: dict = Depends(require_user)):
    try:
        res = sync_schwab_connection(user["id"], conn_id)
        invalidate_portfolio_cache(user["id"])
        return res
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        logger.exception("Schwab sync failed")
        raise HTTPException(status_code=502, detail=f"Schwab sync failed: {exc}")


# --- Automated Portfolio Alerts & Watchdog Endpoints ---

class AlertSettingsBody(BaseModel):
    sell_threshold: int = 62
    buy_threshold: int = 68
    earnings_days: int = 14
    schwab_reauth_days: float = 2.0
    tax_rate_pct: float = 24.0
    webhook_url: str = ""
    enabled: bool = True


@app.get("/api/alerts/settings")
def alerts_get_settings(user: dict = Depends(require_user)):
    return get_alert_settings(user["id"])


@app.post("/api/alerts/settings")
def alerts_save_settings(body: AlertSettingsBody, user: dict = Depends(require_user)):
    try:
        res = save_alert_settings(user["id"], body.model_dump())
        invalidate_portfolio_cache(user["id"])
        return res
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.get("/api/alerts")
def alerts_list(user: dict = Depends(require_user)):
    pf = get_portfolio_dashboard(user["id"], analyze_ticker)
    return {
        "alerts": pf.get("alerts", []),
        "settings": get_alert_settings(user["id"]),
    }


@app.post("/api/alerts/test-webhook")
def alerts_test_webhook(body: AlertSettingsBody, user: dict = Depends(require_user)):
    res = dispatch_webhook(
        body.webhook_url,
        "Fulcrum Alert Test",
        ["Your webhook integration is live and ready for Trim / Earnings / Schwab 7-day reminders."],
    )
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("error") or "Webhook delivery failed.")
    return res


@app.delete("/api/schwab/connections/{conn_id}")
def schwab_delete_conn(conn_id: int, user: dict = Depends(require_user)):
    delete_schwab_connection(user["id"], conn_id)
    return {"ok": True}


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
