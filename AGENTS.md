# AGENTS.md — Fulcrum Contributor & Agent Guide

Guide for AI coding agents and collaborators working on **Fulcrum** (formerly ExitLens), a full-stack stock research, macro sensitivity, sell-timing, point-in-time backtesting, and private multi-user portfolio analytics platform.

## 1. Architecture Overview

- **Backend**: Python 3.11+, FastAPI, Uvicorn, `yfinance`, `httpx`, `pandas`, `numpy`, `scipy`, `scikit-learn`, `cryptography`, `pydantic` (`backend/pyproject.toml`).
- **Frontend**: React 19, Vite 6, TypeScript, Tailwind CSS v4, Apache ECharts 5, `lucide-react` (`frontend/package.json`).
- **Storage**: Two SQLite databases stored under `EXITLENS_DATA_DIR` (defaults to `<repo>/data`, `/app/data` in Docker):
  - `cache.db` — TTL cache for macro data, SEC filings, peer metrics, and ticker analyses (`backend/app/services/cache.py`).
  - `exitlens.db` — users, hashed sessions, OAuth states, portfolio accounts/positions, and Fernet-encrypted Schwab connections (`backend/app/services/auth.py`, `portfolio.py`, `schwab.py`).
- **Deployment**: Multi-stage `Dockerfile` compiles `frontend/dist` and serves it from FastAPI (`GET`/`HEAD` SPA fallback at `/{full_path:path}`). `compose.yml` runs the app container plus an optional `cloudflared` tunnel sidecar driven by `CLOUDFLARE_TUNNEL_TOKEN`.

### Key Repository Layout

```text
backend/
  app/
    main.py                 # FastAPI app, API routes, SPA static serving
    models.py               # sanitize_json() and Pydantic models
    services/
      analytics.py          # Core analysis pipeline, scoring, ML anomalies, Monte Carlo, sentiment
      auth.py               # PBKDF2-SHA256 auth, HttpOnly sessions, Fernet helpers, require_user
      backtest.py           # Strict point-in-time historical replay engine
      cache.py              # SQLite TTL cache
      liquidity.py          # Free US Net Liquidity (NYFed SOMA, ON RRP, SOFR + Treasury TGA + ^MOVE/DXY/HYG/IEF)
      macro.py              # NYFed EFFR, BLS CPI/Core CPI/Unemployment, Yahoo macro series
      market_data.py        # yfinance search, OHLCV, profile, earnings, news, peer pulse
      ml_predictor.py       # Walk-forward Ridge + HistGBR + Split Conformal 60D price targets
      politicians.py        # Capitol Trades STOCK Act PTRs, ApeWisdom Reddit buzz, Congress news RSS
      portfolio.py          # Multi-account CRUD, Schwab CSV parser, SLSQP Max-Sharpe optimizer
      schwab.py             # Multi-login Schwab OAuth2 flow and position sync
      sec_edgar.py          # SEC XBRL extraction, 10-Q/10-K excerpts & QoQ diff, Form 4 parser
      top_buys.py           # Non-blocking background scanner for Top 20 Buy Stocks
  tests/
    test_analytics.py       # Live integration & isolation tests
frontend/
  src/
    App.tsx, api.ts, types.ts, index.css
    data/glossary.ts        # Plain-English definitions for InfoTip & AskExplainerDrawer
    utils/format.ts
    components/             # Section views, ECharts wrappers, InfoTip, AskExplainerDrawer,
                            # AuthModal, PortfolioSection, WatchlistCompareModal, etc.
```

### API Surface (`backend/app/main.py`)

- **Public**: `GET /api/health`, `GET /api/search`, `GET /api/macro`, `GET /api/liquidity`, `GET /api/analyze/{ticker}`, `GET /api/compare`, `GET /api/politicians/recent`, `GET /api/trending`, `GET /api/top-buys`
- **Auth**: `GET /api/auth/me`, `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`
- **Private (require session cookie)**:
  - `/api/portfolio`, `/api/portfolio/position/{symbol}`, `/api/portfolio/import-csv`, `/api/portfolio/accounts`, `/api/portfolio/accounts/{account_id}`, `/api/portfolio/positions`, `/api/portfolio/positions/{position_id}`
  - `/api/watchlist`, `/api/watchlist/{symbol}` (`GET`/`POST`/`PUT`/`DELETE`, per-user saved watchlist)
  - `/api/schwab/status`, `/api/schwab/connect/start`, `/api/schwab/callback`, `/api/schwab/sync/{conn_id}`, `/api/schwab/connections/{conn_id}`

## 2. Local Development, Testing & Build

### Backend

```bash
cd backend
uv venv && source .venv/bin/activate
uv pip install -e ".[dev]"
uvicorn app.main:app --reload --port 8000
```

Run the test suite (requires internet access for live SEC/NYFed/BLS/Yahoo checks):

```bash
cd backend
.venv/bin/pytest -v -s tests/test_analytics.py
```

### Frontend

```bash
cd frontend
npm install
npm run dev      # Vite dev server
npm run build    # Runs tsc -b && vite build (must pass with zero errors)
```

### Container Build

```bash
docker compose up -d --build
```

Verify `GET /api/health` returns `{"status":"ok",...}` and `HEAD /` returns `200`.

## 3. Data Sources & Critical Pitfalls

- **Do not use FRED (`fred.stlouisfed.org`)** — requests time out in restricted/cloud environments. Use NYFed EFFR (`_fetch_nyfed_effr`) and BLS Public API v1 (`_fetch_bls_series`, cached 12h to stay well below the 25 req/day unauthenticated cap).
- **Do not call Yahoo `quoteSummary` with raw `urllib`/`httpx`** — it returns HTTP `429`. Always go through `yfinance` (`market_data.py`, `macro.py`), including `yf.screen()` for screeners, or `curl_cffi` with `impersonate="chrome"` for Yahoo's trending endpoint (`fetch_trending_tickers`).
- **Do not call Reddit directly from the backend (`reddit.com/*.json` or `*.rss`)** — server-side requests return HTTP `403`/`429`. Use ApeWisdom (`apewisdom.io`, cached 1h) for live Reddit ticker buzz, Google News RSS (`news.google.com/rss/search`) for lawmaker headlines, and pre-filtered 1-click community links (`politicians.py`).
- **Capitol Trades BFF**: Resolve tickers via `GET /issuers?search={SYM}&pageSize=20` with exact `issuerTicker` match before querying `GET /trades?issuer={id}&pageSize=100&sortBy=-txDate` (the bare `ticker=` query param is ignored).
- **SEC EDGAR requires a contact-bearing `User-Agent`** — configure via `SEC_USER_AGENT` (e.g., `ExitLens/1.0 (you@example.com)`).
- **SEC XBRL standalone quarters**: Flow facts must filter to `70 <= (end - start).days <= 115`, and Q4 must be derived as `FY - (Q1 + Q2 + Q3)`. Never `break` out of a XBRL tag priority loop early when a company switches GAAP tags mid-history (e.g., `InterestExpense` → `InterestExpenseNonoperating`); fill missing quarters across fallback tags.
- **Form 4 XML URLs**: Strip XSLT stylesheet prefixes (e.g., `xslF345X05/`) via `primaryDocument.split("/")[-1]` and filter to open-market trades (`transactionCode in ("P", "S")`).
- **JSON safety**: Always run API payloads containing floats from `pandas`/`numpy`/`scipy` through `sanitize_json()` (`backend/app/models.py`) so `NaN` and `Inf` never break JSON serialization.
- **Macro regime methodology** (`macro.py` + `analytics.py`):
  - Use **completed calendar months only** (`ym < current_month`).
  - Use **monthly-average EFFR** (`_to_monthly_avg`) to match standard `FEDFUNDS` conventions, with a 1-month delta and `±0.05 pp` steady band.
  - Report median monthly return, median spread vs. S&P 500 (`pp`), and geometric annualized return (omit annualized return when `n < 4` months to avoid tiny-sample distortion).
  - Convert `DatetimeIndex` to `YYYY-MM` strings before joining with monthly macro dicts.
- **Point-in-time backtest integrity** (`backtest.py`):
  - Only consume SEC filings with `filed <= decision_date` (`_latest_filing_before`).
  - Lag macro observations by 1 month (`_latest_macro_before`).
  - Measure forward returns from the **next session's close** to prevent look-ahead bias.
- **Root-anchor `.gitignore` and `rsync` excludes**: Always use `/data/` (with a leading slash), never bare `data/`, or `frontend/src/data/glossary.ts` will be silently ignored/excluded and break frontend builds.
- **Cache keys**: When changing the response schema or computation logic for cached objects, bump the version suffix (e.g., `MACRO_CACHE_KEY = "macro_bundle_v2"`, `LIQUIDITY_CACHE_KEY = "liquidity_bundle_v1"`, `sec_data_v5_*`, `analysis_v12_*`, `pf_dash_v2_*`, `options_v1_*`, `ff5_factors_daily_v1`, `peer_metric_v3_*`, `yf_industry_peers_v1_*`, `politicians_v1_*`, `trending_tickers_v1`, `top_buys_v1`).
- **Real Weight-Space Programming (WSP)**: `backend/app/services/wsp_finbert.py` runs real zero-gradient PyTorch tensor edits on `ProsusAI/finbert` (109.5M params) using its task vector against `google-bert/bert-base-uncased` (`/app/data/wsp_models/finbert_task_vector_fp16.safetensors`), Layer-11 12-head attention scaling/ablation, and Classifier SVD / risk-axis gain (`/api/wsp/status`, `/api/wsp/finbert/run`, `/api/wsp/patch`). Offline Google Colab GPU notebooks live in `notebooks/01_finbert_wsp_calibration.ipynb`, `notebooks/02_qwen_7b_wsp_portfolio_reviewer.ipynb`, and `notebooks/03_tabpfn_30d_panel_benchmark.ipynb`.
- **High-ROI Analytics & Portfolio Modules**: `options_flow.py` (ATM straddle implied move, IV/HV, P/C skew, Max Pain), `factors.py` (Ken French Fama-French 5-Factor + Momentum + GLD beta), `alerts.py` (Trim/Buy/Earnings/Insider/Schwab-reauth watchdog + Discord/Slack/ntfy webhook + IRS §1091 cross-account wash-sale & tax-loss guard), and `direction_30d.py` (ungated `Prior-Labs/tabpfn_2_5` + calibrated LogReg/HistGB/ExtraTrees ensemble with 21D purged embargo, Brier Skill Score, ROC-AUC, and ±6% live catalyst overlay).
- **HTTP methods on SPA fallback**: Keep `@app.api_route("/{full_path:path}", methods=["GET", "HEAD"])` so health/uptime probes using `HEAD /` succeed.

## 4. Quantitative & UX Conventions

- **Cash materiality gate**: If cash & marketable securities are `< 10%` of Total Assets (and restricted to money market/treasuries), exclude net-interest mechanics from driving the core sell/buy signal and focus on the operating business.
- **Core-first signals**: Prioritize Remaining Performance Obligations (RPO) / order book, COGS% spread vs. peers, competitive moat, peer Forward P/E divergence, and the **52W High × Core Quality** quadrant over headline cash yield or raw deferred revenue alone.
- **Discipline layer**: Respect user-configured risk appetite, holding horizon, and target return alongside quantitative scores.
- **Glossary & inline help**: Whenever you add or rename a metric, chart, or analytical card in the frontend, add a plain-English entry in `frontend/src/data/glossary.ts` (what it is, why it matters, how to read it) and attach `<InfoTip id="..." />` so both hover tooltips and `AskExplainerDrawer` stay accurate.
- **Graceful degradation**: Optional data (missing RPO, missing 10-Q diff, unavailable news, unconfigured Schwab credentials) should return explicit `null`/empty states with clear UI messaging rather than crashing the analysis endpoint.

## 5. Security & Multi-User Isolation

- **Auth enforcement**: Every `/api/portfolio/*`, `/api/watchlist*`, and `/api/schwab/*` endpoint (except the OAuth `/api/schwab/callback`, which validates a single-use server-stored state via `consume_oauth_state`) must depend on `Depends(require_user)`.
- **Tenant isolation**: Scope every read, update, sync, and delete SQL query in `portfolio.py` and `schwab.py` by `user_id`. Never leak one user's holdings, accounts, or brokerage connections to another user or anonymous requests.
- **Secret handling**:
  - Passwords use PBKDF2-SHA256; session tokens are hashed at rest; cookies are `HttpOnly` (`exitlens_session`).
  - OAuth tokens must always be encrypted/decrypted with `encrypt_secret()` / `decrypt_secret()` (Fernet) in `auth.py`.
  - Never commit `.env`, `/data/`, SQLite `.db` files, `.secret_key`, brokerage CSV exports, or personal API tokens/account IDs.
- **Environment variables**:
  - `EXITLENS_DATA_DIR` — directory for `cache.db`, `exitlens.db`, and fallback `.secret_key`.
  - `EXITLENS_STATIC_DIR` — built frontend directory served by FastAPI.
  - `EXITLENS_ENCRYPTION_KEY` — base64 Fernet key for encrypting stored OAuth tokens (falls back to auto-generated `<data>/.secret_key` with `0o600` permissions if unset).
  - `SEC_USER_AGENT` — contact-bearing `User-Agent` header required by SEC EDGAR.
  - `SCHWAB_APP_KEY`, `SCHWAB_APP_SECRET`, `SCHWAB_CALLBACK_URL` — optional; enables live Schwab OAuth2 sync (CSV import works without these).
  - `CLOUDFLARE_TUNNEL_TOKEN` — optional; used only by the `cloudflared` service in `compose.yml`.

## 6. Agent Workflow Checklist

1. Read the relevant backend service and frontend component/type files before editing (`frontend/src/types.ts` mirrors API shapes).
2. Keep changes minimal, preserve existing scoring/backtest invariants, and bump cache key versions when payload schemas change.
3. Update `frontend/src/data/glossary.ts` and `<InfoTip />` for any new UI metric or concept.
4. Run `pytest` (when touching backend logic/data/auth/portfolio) and `npm run build` (when touching frontend code) before finishing.
5. For auth/portfolio changes, confirm anonymous requests get `401` and cross-user isolation holds.
6. Keep commits clean of `/data/`, `.env`, secrets, and personal finance data.

> **Disclaimer**: Fulcrum is for research and educational analysis only and does not provide personalized financial, tax, or investment advice.
