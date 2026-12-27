# ExitLens

A full-stack stock intelligence tool that explains a company's business model, quantifies how interest rates, inflation (CPI), and macro regimes affect both its cash flows and stock price, maps earnings & macro events onto price history, checks SEC EDGAR deferred revenue / RPO ("unclaimed revenue") and peer growth trends ahead of upcoming earnings, and computes a transparent 6-pillar **Sell-Timing Readiness Score**.

## Data Sources (Zero API Keys Required)

- **SEC EDGAR** (`company_tickers.json`, `companyfacts`, `submissions`): Quarterly/annual income statement, cash flow, cash & marketable securities, debt, interest/investment income, interest expense, deferred revenue (contract liabilities), Remaining Performance Obligations (RPO), and authoritative `8-K` Item `2.02` earnings release dates.
- **NYFed Markets API**: Effective Federal Funds Rate (EFFR) & target range.
- **BLS Public API v1**: Headline CPI (`CUSR0000SA0`), Core CPI (`CUSR0000SA0L1E`), and Unemployment (`LNS14000000`).
- **Yahoo Finance (`yfinance`)**: 5Y daily OHLCV, `^TNX` (10Y Treasury Yield), `^IRX` (3M T-Bill), `^VIX`, `^GSPC`, company profile, upcoming earnings calendar, earnings surprise history, news, and peer metrics.

## Local Development

### Backend

```bash
cd backend
uv venv && source .venv/bin/activate
uv pip install -e ".[dev]"
uvicorn app.main:app --reload --port 8000
```

### Frontend

```bash
cd frontend
npm install
npm run dev
```

### Docker

```bash
docker compose up -d --build
# App available at http://127.0.0.1:8110
```

> **Disclaimer**: ExitLens is an educational and analytical research tool using public market, macro, and SEC filing data. It does not constitute personalized financial, tax, or investment advice.
