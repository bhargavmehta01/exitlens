from __future__ import annotations

import logging
import re
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from typing import Any

import httpx
import pandas as pd
import yfinance as yf
from curl_cffi import requests as cffi_requests

from app.models import sanitize_json
from app.services.cache import get_cache
from app.services.sec_edgar import search_sec_tickers

logger = logging.getLogger(__name__)

PEER_TTL = 1800
PEER_LIST_TTL = 24 * 3600
TRENDING_CACHE_KEY = "trending_tickers_v1"
TRENDING_TTL = 600

SECTOR_FALLBACK_PEERS: dict[str, list[str]] = {
    "Industrials": ["GE", "RTX", "HON", "CAT", "LMT", "UNP", "DE"],
    "Real Estate": ["PLD", "AMT", "EQIX", "O", "SPG", "NLY", "AGNC"],
    "Utilities": ["NEE", "SO", "DUK", "CEG", "VST", "AEP", "SRE"],
    "Financial Services": ["JPM", "BAC", "BLK", "GS", "MS", "SPGI", "CB"],
    "Basic Materials": ["LIN", "SHW", "FCX", "NEM", "APD", "ECL", "NUE"],
    "Communication Services": ["GOOGL", "META", "NFLX", "DIS", "TMUS", "VZ", "T"],
    "Energy": ["XOM", "CVX", "COP", "SLB", "EOG", "MPC"],
    "Healthcare": ["LLY", "UNH", "JNJ", "ABBV", "MRK", "ISRG", "TMO"],
    "Consumer Cyclical": ["AMZN", "HD", "MCD", "NKE", "SBUX", "LOW", "BKNG"],
    "Consumer Defensive": ["WMT", "COST", "PG", "KO", "PEP", "TGT", "CL"],
    "Technology": ["MSFT", "NVDA", "AAPL", "ORCL", "AVGO", "ADBE", "CRM"],
}

CURATED_PEERS: dict[str, dict[str, Any]] = {
    "cloud_infra": {
        "label": "Cloud, Edge & Cybersecurity Software",
        "etf": "IGV",
        "tickers": ["NET", "CRWD", "DDOG", "SNOW", "ZS", "PANW", "AKAM", "FSLY", "OKTA", "MDB"],
    },
    "semiconductors": {
        "label": "Semiconductors & AI Compute",
        "etf": "SMH",
        "tickers": ["NVDA", "AMD", "AVGO", "TSM", "MRVL", "QCOM", "INTC", "MU"],
    },
    "big_tech": {
        "label": "Mega-Cap Platforms & Cloud Hyperscalers",
        "etf": "XLK",
        "tickers": ["AAPL", "MSFT", "GOOGL", "AMZN", "META", "ORCL", "CRM"],
    },
    "banks": {
        "label": "Major Banks & Financials",
        "etf": "XLF",
        "tickers": ["JPM", "BAC", "C", "WFC", "GS", "MS"],
    },
    "payments": {
        "label": "Payments & Fintech",
        "etf": "XLF",
        "tickers": ["V", "MA", "PYPL", "SQ", "XYZ", "ADYEY", "FIS", "AFRM"],
    },
    "consumer": {
        "label": "Consumer & Retail",
        "etf": "XLY",
        "tickers": ["COST", "WMT", "TGT", "HD", "NKE", "SBUX", "MCD"],
    },
    "healthcare": {
        "label": "Healthcare & Biotech",
        "etf": "XLV",
        "tickers": ["LLY", "UNH", "JNJ", "ABBV", "MRK", "ISRG", "TMO"],
    },
    "energy": {
        "label": "Energy & Oil/Gas",
        "etf": "XLE",
        "tickers": ["XOM", "CVX", "COP", "SLB", "EOG", "MPC"],
    },
    "ev_auto": {
        "label": "Automotive & EV",
        "etf": "XLY",
        "tickers": ["TSLA", "GM", "F", "RIVN", "TM", "STLA"],
    },
}

SECTOR_TO_ETF = {
    "Technology": "XLK",
    "Financial Services": "XLF",
    "Healthcare": "XLV",
    "Consumer Cyclical": "XLY",
    "Consumer Defensive": "XLP",
    "Energy": "XLE",
    "Industrials": "XLI",
    "Communication Services": "XLC",
    "Utilities": "XLU",
    "Real Estate": "XLRE",
    "Basic Materials": "XLB",
}


def search_tickers(query: str, limit: int = 8) -> list[dict[str, Any]]:
    q = query.strip()
    if not q:
        return []
    results: list[dict[str, Any]] = []
    seen: set[str] = set()
    try:
        yf_search = yf.Search(q, max_results=limit)
        for item in yf_search.quotes or []:
            sym = str(item.get("symbol", "")).upper().strip()
            qtype = str(item.get("quoteType", "")).upper()
            if not sym or sym in seen or qtype not in ("EQUITY", "ETF", ""):
                continue
            name = item.get("longname") or item.get("shortname") or sym
            results.append(
                {
                    "symbol": sym,
                    "name": name,
                    "exchange": item.get("exchDisp") or item.get("exchange"),
                    "type": qtype or "EQUITY",
                    "sector": item.get("sector"),
                }
            )
            seen.add(sym)
    except Exception as exc:
        logger.warning("yfinance search failed for %s: %s", q, exc)

    if len(results) < limit:
        for item in search_sec_tickers(q, limit=limit):
            if item["symbol"] not in seen:
                results.append(item)
                seen.add(item["symbol"])
            if len(results) >= limit:
                break
    return results[:limit]


def _clean_peer_symbols(raw_list: list[Any], exclude_sym: str) -> list[str]:
    out: list[str] = []
    ex = exclude_sym.upper()
    for item in raw_list:
        s = str(item or "").upper().strip()
        if not s or s == ex or s in out:
            continue
        if re.fullmatch(r"[A-Z]{1,5}(?:-[A-Z])?", s):
            out.append(s)
    return out


def _fetch_yf_industry_peers(industry_key: str) -> list[str]:
    key = industry_key.strip().lower()
    if not key:
        return []
    cache = get_cache()
    ck = f"yf_industry_peers_v1_{key}"
    cached = cache.get(ck)
    if isinstance(cached, list):
        return cached
    syms: list[str] = []
    try:
        tc = yf.Industry(key).top_companies
        if tc is not None and not tc.empty:
            syms = _clean_peer_symbols(tc.index.tolist(), "")[:15]
        if syms:
            cache.set(ck, syms, PEER_LIST_TTL)
    except Exception as exc:
        logger.warning("yf.Industry peer lookup failed for %s: %s", key, exc)
    return syms


def _fetch_yf_sector_peers(sector_key: str) -> list[str]:
    key = sector_key.strip().lower()
    if not key:
        return []
    cache = get_cache()
    ck = f"yf_sector_peers_v1_{key}"
    cached = cache.get(ck)
    if isinstance(cached, list):
        return cached
    syms: list[str] = []
    try:
        tc = yf.Sector(key).top_companies
        if tc is not None and not tc.empty:
            syms = _clean_peer_symbols(tc.index.tolist(), "")[:15]
        if syms:
            cache.set(ck, syms, PEER_LIST_TTL)
    except Exception as exc:
        logger.warning("yf.Sector peer lookup failed for %s: %s", key, exc)
    return syms


def _pick_peer_group(
    symbol: str,
    sector: str | None,
    industry: str | None,
    industry_key: str | None = None,
    sector_key: str | None = None,
    quote_type: str | None = None,
) -> tuple[str, str, list[str]]:
    sym = symbol.upper()
    etf = SECTOR_TO_ETF.get(sector or "", "SPY")

    # Never compare ETFs / funds / indices against corporate operating stocks
    if (quote_type or "").upper() in ("ETF", "MUTUALFUND", "INDEX"):
        return "Exchange-Traded Fund (ETF)", etf, []

    # 1. Exact curated match for flagship tickers
    for _, group in CURATED_PEERS.items():
        if sym in group["tickers"]:
            peers = [t for t in group["tickers"] if t != sym][:8]
            return group["label"], group["etf"], peers

    # 2. Dynamic exact industry peers from Yahoo Finance (covers ALL industries)
    if industry_key:
        ind_peers = _clean_peer_symbols(_fetch_yf_industry_peers(industry_key), sym)[:8]
        if len(ind_peers) >= 3:
            label = f"{industry} Peers" if industry else "Industry Peers"
            return label, etf, ind_peers

    # 3. Dynamic same-sector peers from Yahoo Finance
    if sector_key:
        sec_peers = _clean_peer_symbols(_fetch_yf_sector_peers(sector_key), sym)[:8]
        if len(sec_peers) >= 3:
            return f"{sector or 'Sector'} Peers", etf, sec_peers

    # 4. Same-sector static fallback (never unrelated Big Tech!)
    if sector and sector in SECTOR_FALLBACK_PEERS:
        fb = [t for t in SECTOR_FALLBACK_PEERS[sector] if t != sym][:8]
        return f"{sector} Peers", etf, fb

    # 5. Unknown sector -> return empty list instead of bogus unrelated companies
    return "No Verified Industry Peers", etf, []


def _fetch_single_peer(sym: str) -> dict[str, Any] | None:
    cache = get_cache()
    ck = f"peer_metric_v3_{sym}"
    cached = cache.get(ck)
    if cached:
        return cached
    try:
        t = yf.Ticker(sym)
        info = t.info or {}
        hist = t.history(period="7mo", interval="1d", auto_adjust=True)
        ret_3m = None
        ret_6m = None
        price = info.get("currentPrice") or info.get("regularMarketPrice")
        if hist is not None and not hist.empty:
            closes = hist["Close"].dropna()
            if len(closes) > 0:
                price = float(closes.iloc[-1])
            if len(closes) > 63:
                ret_3m = (float(closes.iloc[-1]) / float(closes.iloc[-64]) - 1.0) * 100.0
            if len(closes) > 126:
                ret_6m = (float(closes.iloc[-1]) / float(closes.iloc[-127]) - 1.0) * 100.0

        rev_growth = info.get("revenueGrowth")
        gross_margin = info.get("grossMargins")
        op_margin = info.get("operatingMargins")
        prof_margin = info.get("profitMargins")
        gm_pct = round(gross_margin * 100.0, 1) if gross_margin is not None else None
        cogs_pct = round(100.0 - gm_pct, 1) if gm_pct is not None else None
        out = sanitize_json(
            {
                "symbol": sym,
                "name": info.get("shortName") or info.get("longName") or sym,
                "quote_type": (info.get("quoteType") or "EQUITY").upper(),
                "price": round(price, 2) if price else None,
                "market_cap": info.get("marketCap"),
                "revenue_growth_pct": round(rev_growth * 100.0, 1) if rev_growth is not None else None,
                "gross_margin_pct": gm_pct,
                "cogs_pct_rev": cogs_pct,
                "op_margin_pct": round(op_margin * 100.0, 1) if op_margin is not None else None,
                "profit_margin_pct": round(prof_margin * 100.0, 1) if prof_margin is not None else None,
                "trailing_pe": round(float(info["trailingPE"]), 1) if info.get("trailingPE") else None,
                "forward_pe": round(float(info["forwardPE"]), 1) if info.get("forwardPE") else None,
                "price_to_sales": round(float(info["priceToSalesTrailing12Months"]), 1) if info.get("priceToSalesTrailing12Months") else None,
                "ev_to_revenue": round(float(info["enterpriseToRevenue"]), 1) if info.get("enterpriseToRevenue") else None,
                "free_cashflow": info.get("freeCashflow"),
                "ret_3m_pct": round(ret_3m, 1) if ret_3m is not None else None,
                "ret_6m_pct": round(ret_6m, 1) if ret_6m is not None else None,
            }
        )
        cache.set(ck, out, PEER_TTL)
        return out
    except Exception as exc:
        logger.warning("Peer fetch failed for %s: %s", sym, exc)
        return None


def fetch_peer_pulse(
    symbol: str,
    sector: str | None,
    industry: str | None,
    industry_key: str | None = None,
    sector_key: str | None = None,
    quote_type: str | None = None,
) -> dict[str, Any]:
    label, etf, peer_syms = _pick_peer_group(
        symbol, sector, industry, industry_key=industry_key, sector_key=sector_key, quote_type=quote_type
    )
    peers_raw: list[dict[str, Any]] = []
    etf_data: dict[str, Any] | None = None

    with ThreadPoolExecutor(max_workers=6) as pool:
        futs = {pool.submit(_fetch_single_peer, s): s for s in peer_syms}
        etf_fut = pool.submit(_fetch_single_peer, etf)
        for fut in as_completed(futs):
            res = fut.result()
            if res:
                peers_raw.append(res)
        etf_data = etf_fut.result()

    # Keep true equities with fundamental coverage, preserving relevance order, capped to top 5
    order = {s: i for i, s in enumerate(peer_syms)}
    peers_raw.sort(key=lambda x: order.get(x["symbol"], 99))
    eq_peers = [p for p in peers_raw if (p.get("quote_type") or "EQUITY") == "EQUITY"]
    with_fin = [
        p
        for p in eq_peers
        if any(p.get(k) is not None for k in ("gross_margin_pct", "op_margin_pct", "revenue_growth_pct", "forward_pe"))
    ]
    peers = (with_fin if len(with_fin) >= 2 else eq_peers)[:5]

    rev_growths = [p["revenue_growth_pct"] for p in peers if p.get("revenue_growth_pct") is not None]
    rets_3m = [p["ret_3m_pct"] for p in peers if p.get("ret_3m_pct") is not None]
    avg_rev_g = round(sum(rev_growths) / len(rev_growths), 1) if rev_growths else None
    avg_3m = round(sum(rets_3m) / len(rets_3m), 1) if rets_3m else None
    neg_3m = sum(1 for r in rets_3m if r < -5.0)
    slow_rev = sum(1 for g in rev_growths if g < 5.0)

    if (avg_3m is not None and avg_3m < -6.0) or (len(rev_growths) >= 3 and slow_rev >= len(rev_growths) / 2):
        signal = "slowing"
    elif (avg_3m is not None and avg_3m > 6.0) and (avg_rev_g is None or avg_rev_g >= 10.0):
        signal = "strong"
    else:
        signal = "mixed"

    return {
        "group_label": label,
        "sector_etf": etf,
        "etf_ret_3m_pct": etf_data.get("ret_3m_pct") if etf_data else None,
        "etf_ret_6m_pct": etf_data.get("ret_6m_pct") if etf_data else None,
        "avg_revenue_growth_pct": avg_rev_g,
        "avg_ret_3m_pct": avg_3m,
        "peers_down_over_5pct": neg_3m,
        "signal": signal,
        "peers": peers,
    }


def _safe_date_str(val: Any) -> str | None:
    if val is None:
        return None
    if hasattr(val, "strftime"):
        try:
            return val.strftime("%Y-%m-%d")
        except Exception:
            pass
    s = str(val)
    return s[:10] if len(s) >= 10 else None


def fetch_stock_market_data(symbol: str) -> dict[str, Any]:
    sym = symbol.upper().strip()
    t = yf.Ticker(sym)
    info = t.info or {}
    if not info or (info.get("regularMarketPrice") is None and info.get("currentPrice") is None and info.get("previousClose") is None):
        hist_check = t.history(period="5d")
        if hist_check is None or hist_check.empty:
            raise ValueError(f"Ticker '{sym}' not found or has no market data.")

    hist = t.history(period="5y", interval="1d", auto_adjust=True)
    if hist is None or hist.empty:
        raise ValueError(f"No historical price data found for '{sym}'.")

    prices = []
    for idx, row in hist.iterrows():
        c = row.get("Close")
        if pd.isna(c):
            continue
        prices.append(
            {
                "date": idx.strftime("%Y-%m-%d"),
                "open": round(float(row["Open"]), 4) if pd.notna(row.get("Open")) else None,
                "high": round(float(row["High"]), 4) if pd.notna(row.get("High")) else None,
                "low": round(float(row["Low"]), 4) if pd.notna(row.get("Low")) else None,
                "close": round(float(c), 4),
                "volume": int(row["Volume"]) if pd.notna(row.get("Volume")) else 0,
            }
        )

    # Upcoming earnings calendar
    calendar_raw = {}
    try:
        cal = t.calendar
        if isinstance(cal, dict):
            calendar_raw = cal
    except Exception:
        pass

    next_earn_dates = calendar_raw.get("Earnings Date") or []
    next_earn_date = _safe_date_str(next_earn_dates[0]) if next_earn_dates else None

    # Historical earnings dates & EPS surprise
    earnings_history = []
    try:
        ed = t.earnings_dates
        if ed is not None and not ed.empty:
            for idx, row in ed.iterrows():
                dt = idx.strftime("%Y-%m-%d")
                est = row.get("EPS Estimate")
                act = row.get("Reported EPS")
                surp = row.get("Surprise(%)")
                earnings_history.append(
                    {
                        "date": dt,
                        "eps_estimate": float(est) if pd.notna(est) else None,
                        "eps_actual": float(act) if pd.notna(act) else None,
                        "surprise_pct": float(surp) if pd.notna(surp) else None,
                        "source": "yahoo",
                    }
                )
    except Exception as exc:
        logger.warning("earnings_dates fetch failed for %s: %s", sym, exc)

    # News items (handle yfinance v0.2.50+ nested content schema and legacy flat schema)
    news_items = []
    try:
        raw_news = t.news or []
        for item in raw_news[:8]:
            content = item.get("content") if isinstance(item.get("content"), dict) else item
            title = content.get("title") or item.get("title")
            if not title:
                continue
            pub_raw = content.get("pubDate") or content.get("displayTime") or item.get("providerPublishTime")
            pub_date = None
            if isinstance(pub_raw, (int, float)):
                pub_date = datetime.fromtimestamp(pub_raw, tz=timezone.utc).strftime("%Y-%m-%d")
            elif isinstance(pub_raw, str):
                pub_date = pub_raw[:10]
            provider = content.get("provider", {})
            publisher = provider.get("displayName") if isinstance(provider, dict) else (item.get("publisher") or "")
            canon = content.get("canonicalUrl", {})
            link = (canon.get("url") if isinstance(canon, dict) else None) or content.get("clickThroughUrl", {}).get("url") if isinstance(content.get("clickThroughUrl"), dict) else None
            if not link:
                link = item.get("link") or (canon.get("url") if isinstance(canon, dict) else None)
            news_items.append(
                {
                    "title": title,
                    "publisher": publisher,
                    "date": pub_date,
                    "url": link,
                }
            )
    except Exception as exc:
        logger.warning("news fetch failed for %s: %s", sym, exc)

    # Fallback quarterly financials from yfinance (for foreign ADRs / non-SEC filers)
    yf_quarters: list[dict[str, Any]] = []
    try:
        inc = t.quarterly_income_stmt
        bal = t.quarterly_balance_sheet
        cf = t.quarterly_cashflow
        if inc is not None and not inc.empty:
            cols = sorted(list(inc.columns))

            def _get_val(df: Any, col: Any, names: list[str]) -> float | None:
                if df is None or df.empty or col not in df.columns:
                    return None
                for n in names:
                    if n in df.index:
                        v = df.loc[n, col]
                        if pd.notna(v):
                            return float(v)
                return None

            for col in cols[-12:]:
                d = col.strftime("%Y-%m-%d") if hasattr(col, "strftime") else str(col)[:10]
                rev = _get_val(inc, col, ["Total Revenue", "Operating Revenue"])
                cogs_v = _get_val(inc, col, ["Cost Of Revenue", "Reconciled Cost Of Revenue"])
                gp = _get_val(inc, col, ["Gross Profit"])
                oi = _get_val(inc, col, ["Operating Income", "EBIT"])
                ni = _get_val(inc, col, ["Net Income"])
                da_v = _get_val(cf, col, ["Depreciation And Amortization", "Depreciation Amortization Depletion"])
                tax_v = _get_val(inc, col, ["Tax Provision"])
                i_inc = _get_val(inc, col, ["Interest Income", "Interest Income Non Operating"])
                i_exp = _get_val(inc, col, ["Interest Expense", "Interest Expense Non Operating"])
                o_cf = _get_val(cf, col, ["Operating Cash Flow"])
                capex = _get_val(cf, col, ["Capital Expenditure"])
                sbc = _get_val(cf, col, ["Stock Based Compensation"])
                fcf = (o_cf - abs(capex)) if (o_cf is not None and capex is not None) else None
                assets_v = _get_val(bal, col, ["Total Assets"])
                ca_v = _get_val(bal, col, ["Current Assets"])
                cl_v = _get_val(bal, col, ["Current Liabilities"])
                tl_v = _get_val(bal, col, ["Total Liabilities Net Minority Interest", "Total Liabilities"])
                eq_v = _get_val(bal, col, ["Stockholders Equity", "Common Stock Equity", "Total Equity Gross Minority Interest"])
                re_v = _get_val(bal, col, ["Retained Earnings"])
                ar_v = _get_val(bal, col, ["Accounts Receivable", "Receivables"])
                inv_v = _get_val(bal, col, ["Inventory"])
                gw_v = _get_val(bal, col, ["Goodwill"])
                intang_v = _get_val(bal, col, ["Other Intangible Assets"])
                lt_debt_v = _get_val(bal, col, ["Long Term Debt", "Long Term Debt And Capital Lease Obligation"])
                sh_v = _get_val(bal, col, ["Ordinary Shares Number", "Share Issued"])
                cash_v = _get_val(bal, col, ["Cash Cash Equivalents And Short Term Investments", "Cash And Cash Equivalents"])
                debt_v = _get_val(bal, col, ["Total Debt"])
                def_v = _get_val(bal, col, ["Current Deferred Revenue", "Deferred Revenue"])
                yf_quarters.append(
                    {
                        "date": d,
                        "revenue": rev,
                        "cost_of_revenue": cogs_v,
                        "gross_profit": gp,
                        "operating_income": oi,
                        "net_income": ni,
                        "da": da_v,
                        "income_tax": tax_v,
                        "ocf": o_cf,
                        "capex": abs(capex) if capex is not None else None,
                        "fcf": fcf,
                        "sbc": sbc,
                        "interest_income": i_inc,
                        "interest_expense": abs(i_exp) if i_exp is not None else None,
                        "total_assets": assets_v,
                        "current_assets": ca_v,
                        "current_liabilities": cl_v,
                        "total_liabilities": tl_v,
                        "stockholders_equity": eq_v,
                        "retained_earnings": re_v,
                        "accounts_receivable": ar_v,
                        "inventory": inv_v,
                        "goodwill": gw_v,
                        "intangibles": intang_v,
                        "lt_debt_noncurrent": lt_debt_v,
                        "shares_outstanding": sh_v,
                        "cash_and_st": cash_v,
                        "total_debt": debt_v,
                        "net_cash": (cash_v - debt_v) if (cash_v is not None and debt_v is not None) else cash_v,
                        "deferred_revenue": def_v,
                        "deferred_revenue_current": def_v,
                        "rpo": None,
                    }
                )
    except Exception as exc:
        logger.warning("yfinance fallback financials failed for %s: %s", sym, exc)

    return sanitize_json(
        {
            "symbol": sym,
            "info": {
                "longName": info.get("longName") or info.get("shortName") or sym,
                "shortName": info.get("shortName") or sym,
                "sector": info.get("sector"),
                "sector_key": info.get("sectorKey"),
                "industry": info.get("industry"),
                "industry_key": info.get("industryKey"),
                "quote_type": info.get("quoteType"),
                "category": info.get("category"),
                "country": info.get("country"),
                "website": info.get("website"),
                "exchange": info.get("exchange"),
                "currency": info.get("currency", "USD"),
                "employees": info.get("fullTimeEmployees"),
                "summary": info.get("longBusinessSummary") or "",
                "price": info.get("currentPrice") or info.get("regularMarketPrice") or prices[-1]["close"],
                "previous_close": info.get("previousClose") or info.get("regularMarketPreviousClose"),
                "market_cap": info.get("marketCap"),
                "enterprise_value": info.get("enterpriseValue"),
                "trailing_pe": info.get("trailingPE"),
                "forward_pe": info.get("forwardPE"),
                "price_to_sales": info.get("priceToSalesTrailing12Months"),
                "ev_to_revenue": info.get("enterpriseToRevenue"),
                "ev_to_ebitda": info.get("enterpriseToEbitda"),
                "peg_ratio": info.get("pegRatio") or info.get("trailingPegRatio"),
                "beta": info.get("beta"),
                "dividend_yield": info.get("dividendYield"),
                "fifty_two_week_high": info.get("fiftyTwoWeekHigh"),
                "fifty_two_week_low": info.get("fiftyTwoWeekLow"),
                "target_mean_price": info.get("targetMeanPrice"),
                "target_high_price": info.get("targetHighPrice"),
                "target_low_price": info.get("targetLowPrice"),
                "recommendation_key": info.get("recommendationKey"),
                "analyst_count": info.get("numberOfAnalystOpinions"),
                "revenue_growth": info.get("revenueGrowth"),
                "earnings_growth": info.get("earningsGrowth"),
                "gross_margin": info.get("grossMargins"),
                "operating_margin": info.get("operatingMargins"),
                "profit_margin": info.get("profitMargins"),
                "total_cash": info.get("totalCash"),
                "total_debt": info.get("totalDebt"),
                "free_cashflow": info.get("freeCashflow"),
                "operating_cashflow": info.get("operatingCashflow"),
                "shares_outstanding": info.get("sharesOutstanding"),
                "short_percent_of_float": info.get("shortPercentOfFloat"),
            },
            "prices": prices,
            "calendar": {
                "next_earnings_date": next_earn_date,
                "is_estimate": bool(calendar_raw.get("Is Earnings Date Estimate", True)),
                "eps_avg": calendar_raw.get("Earnings Average"),
                "eps_low": calendar_raw.get("Earnings Low"),
                "eps_high": calendar_raw.get("Earnings High"),
                "rev_avg": calendar_raw.get("Revenue Average"),
                "rev_low": calendar_raw.get("Revenue Low"),
                "rev_high": calendar_raw.get("Revenue High"),
            },
            "earnings_history": earnings_history,
            "news": news_items,
            "yf_quarters": yf_quarters,
        }
    )


def _fmt_volume(val: float | int | None) -> str | None:
    if val is None or val <= 0:
        return None
    v = float(val)
    if v >= 1e9:
        return f"{v / 1e9:.1f}B vol"
    if v >= 1e6:
        return f"{v / 1e6:.1f}M vol"
    if v >= 1e3:
        return f"{v / 1e3:.0f}K vol"
    return f"{int(v)} vol"


def _screen_to_items(screener_id: str, limit: int = 10) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    res = yf.screen(screener_id, count=limit)
    quotes = res.get("quotes", []) if isinstance(res, dict) else []
    for q in quotes[:limit]:
        sym = (q.get("symbol") or "").upper().strip()
        if not sym:
            continue
        price = q.get("regularMarketPrice")
        chg = q.get("regularMarketChangePercent")
        vol = q.get("regularMarketVolume")
        items.append(
            {
                "symbol": sym,
                "name": q.get("shortName") or q.get("longName") or sym,
                "price": round(float(price), 2) if isinstance(price, (int, float)) else None,
                "change_pct": round(float(chg), 2) if isinstance(chg, (int, float)) else None,
                "meta": _fmt_volume(vol) if isinstance(vol, (int, float)) else None,
            }
        )
    return items


def fetch_trending_tickers(force_refresh: bool = False) -> dict[str, Any]:
    cache = get_cache()
    if not force_refresh:
        cached = cache.get(TRENDING_CACHE_KEY)
        if cached:
            return cached

    yahoo_trending: list[dict[str, Any]] = []
    try:
        r = cffi_requests.get(
            "https://query1.finance.yahoo.com/v1/finance/trending/US?count=20",
            impersonate="chrome",
            timeout=10,
        )
        if r.status_code == 200:
            raw_quotes = (((r.json().get("finance") or {}).get("result") or [{}])[0]).get("quotes") or []
            syms: list[str] = []
            for q in raw_quotes:
                s = (q.get("symbol") or "").upper().strip()
                if s and re.fullmatch(r"[A-Z]{1,5}(?:-[A-Z])?", s) and s not in syms:
                    syms.append(s)
                if len(syms) >= 10:
                    break

            price_map: dict[str, tuple[float | None, float | None]] = {}
            if syms:
                try:
                    df = yf.download(
                        syms,
                        period="5d",
                        progress=False,
                        auto_adjust=False,
                        group_by="ticker",
                    )
                    if df is not None and not df.empty:
                        for s in syms:
                            try:
                                sub = df[s] if isinstance(df.columns, pd.MultiIndex) and s in df.columns.get_level_values(0) else df
                                closes = sub["Close"].dropna()
                                if len(closes) >= 2:
                                    last = float(closes.iloc[-1])
                                    prev = float(closes.iloc[-2])
                                    chg = ((last / prev) - 1.0) * 100.0 if prev > 0 else None
                                    price_map[s] = (round(last, 2), round(chg, 2) if chg is not None else None)
                                elif len(closes) == 1:
                                    price_map[s] = (round(float(closes.iloc[-1]), 2), None)
                            except Exception:
                                continue
                except Exception as exc:
                    logger.warning("Failed to batch-price Yahoo trending symbols: %s", exc)

            for s in syms:
                px, chg = price_map.get(s, (None, None))
                yahoo_trending.append(
                    {
                        "symbol": s,
                        "name": s,
                        "price": px,
                        "change_pct": chg,
                        "meta": None,
                    }
                )
    except Exception as exc:
        logger.warning("Yahoo trending fetch failed: %s", exc)

    most_actives: list[dict[str, Any]] = []
    try:
        most_actives = _screen_to_items("most_actives", limit=10)
    except Exception as exc:
        logger.warning("yfinance most_actives screener failed: %s", exc)

    day_gainers: list[dict[str, Any]] = []
    try:
        day_gainers = _screen_to_items("day_gainers", limit=10)
    except Exception as exc:
        logger.warning("yfinance day_gainers screener failed: %s", exc)

    day_losers: list[dict[str, Any]] = []
    try:
        day_losers = _screen_to_items("day_losers", limit=10)
    except Exception as exc:
        logger.warning("yfinance day_losers screener failed: %s", exc)

    congress_top: list[dict[str, Any]] = []
    try:
        with httpx.Client(timeout=8, follow_redirects=True, headers={"User-Agent": "ExitLens/3.0 (research-app)"}) as client:
            r_ct = client.get("https://bff.capitoltrades.com/issuers", params={"sortBy": "-countTrades", "pageSize": 14})
            if r_ct.status_code == 200:
                for row in r_ct.json().get("data", []):
                    raw_t = (row.get("issuerTicker") or "").strip().upper()
                    sym = raw_t.split(":")[0] if raw_t else ""
                    if not sym or not sym.isascii() or not re.fullmatch(r"[A-Z]{1,5}(?:[.\-][A-Z])?", sym):
                        continue
                    st = row.get("stats") or {}
                    cnt_t = st.get("countTrades")
                    cnt_p = st.get("countPoliticians")
                    meta = f"{cnt_t} trades · {cnt_p} members" if (cnt_t and cnt_p) else None
                    congress_top.append(
                        {
                            "symbol": sym,
                            "name": (row.get("issuerName") or sym).strip(),
                            "price": None,
                            "change_pct": None,
                            "meta": meta,
                        }
                    )
                    if len(congress_top) >= 10:
                        break
    except Exception as exc:
        logger.warning("Capitol Trades top issuers fetch failed: %s", exc)

    reddit_trending: list[dict[str, Any]] = []
    try:
        from app.services.politicians import _get_apewisdom_map

        aw = _get_apewisdom_map()
        ranked = sorted(aw.items(), key=lambda kv: kv[1].get("rank") or 9999)[:10]
        for sym, info in ranked:
            rank = info.get("rank")
            mentions = info.get("mentions")
            reddit_trending.append(
                {
                    "symbol": sym,
                    "name": sym,
                    "price": None,
                    "change_pct": None,
                    "meta": f"#{rank} · {mentions} mentions" if rank else None,
                }
            )
    except Exception as exc:
        logger.warning("ApeWisdom reddit_trending fetch failed: %s", exc)

    payload = sanitize_json(
        {
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "categories": {
                "yahoo_trending": yahoo_trending,
                "most_actives": most_actives,
                "day_gainers": day_gainers,
                "day_losers": day_losers,
                "congress_top": congress_top,
                "reddit_trending": reddit_trending,
            },
        }
    )

    if any(payload["categories"].values()):
        cache.set(TRENDING_CACHE_KEY, payload, ttl_seconds=TRENDING_TTL)
    return payload
