from __future__ import annotations

import logging
import re
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from typing import Any
from urllib.parse import quote_plus

import httpx

from app.services.cache import get_cache

logger = logging.getLogger(__name__)

CT_BASE = "https://bff.capitoltrades.com"
APEWISDOM_BASE = "https://apewisdom.io/api/v1.0/filter/all-stocks/page"
GNEWS_RSS_BASE = "https://news.google.com/rss/search"
HTTP_HEADERS = {"User-Agent": "ExitLens/3.0 (research-app; python-httpx)"}

COMMITTEES_CACHE_KEY = "ct_committees_v1"
COMMITTEES_TTL = 7 * 24 * 3600
APEWISDOM_CACHE_KEY = "apewisdom_top300_v1"
APEWISDOM_TTL = 3600
RECENT_TRADES_CACHE_KEY = "ct_recent_trades_v1"
RECENT_TRADES_TTL = 1800
POLITICIANS_TTL = 6 * 3600


def _bracket_label(val: float | int | None) -> str:
    if val is None or val <= 0:
        return "Undisclosed"
    v = float(val)
    if v <= 15_000:
        return "$1K–$15K"
    if v <= 50_000:
        return "$15K–$50K"
    if v <= 100_000:
        return "$50K–$100K"
    if v <= 250_000:
        return "$100K–$250K"
    if v <= 500_000:
        return "$250K–$500K"
    if v <= 1_000_000:
        return "$500K–$1M"
    if v <= 5_000_000:
        return "$1M–$5M"
    return "$5M+"


def _clean_committee_name(name: str) -> str:
    s = name.strip()
    for prefix in (
        "House Select Committee on the ",
        "House Select Committee on ",
        "Senate Select Committee on ",
        "House Permanent Select Committee on ",
        "Select Committee on ",
        "Committee on ",
        "Joint ",
    ):
        if s.startswith(prefix):
            s = s[len(prefix) :]
            break
    if len(s) > 36:
        s = s[:33].rstrip() + "…"
    return s


def _get_committee_map() -> dict[str, str]:
    cache = get_cache()
    cached = cache.get(COMMITTEES_CACHE_KEY)
    if isinstance(cached, dict) and cached:
        return cached

    comm_map: dict[str, str] = {}
    try:
        with httpx.Client(timeout=8, follow_redirects=True, headers=HTTP_HEADERS) as client:
            r = client.get(f"{CT_BASE}/committees", params={"pageSize": 100})
            if r.status_code == 200:
                for row in r.json().get("data", []):
                    cid = (row.get("_committeeId") or "").strip().lower()
                    cname = (row.get("committeeName") or "").strip()
                    if cid and cname:
                        comm_map[cid] = _clean_committee_name(cname)
        if comm_map:
            cache.set(COMMITTEES_CACHE_KEY, comm_map, ttl_seconds=COMMITTEES_TTL)
    except Exception as exc:
        logger.warning("Failed to fetch Capitol Trades committees: %s", exc)
    return comm_map


def _get_apewisdom_map() -> dict[str, dict[str, Any]]:
    cache = get_cache()
    cached = cache.get(APEWISDOM_CACHE_KEY)
    if isinstance(cached, dict) and cached:
        return cached

    result: dict[str, dict[str, Any]] = {}
    try:
        with httpx.Client(timeout=8, follow_redirects=True, headers=HTTP_HEADERS) as client:
            for page in (1, 2, 3):
                r = client.get(f"{APEWISDOM_BASE}/{page}")
                if r.status_code != 200:
                    break
                for item in r.json().get("results", []):
                    t = (item.get("ticker") or "").upper().strip()
                    if not t:
                        continue
                    rank = item.get("rank")
                    rank_prev = item.get("rank_24h_ago")
                    mentions = item.get("mentions")
                    mentions_prev = item.get("mentions_24h_ago")
                    result[t] = {
                        "rank": rank,
                        "rank_24h_ago": rank_prev,
                        "rank_change_24h": (rank_prev - rank) if (isinstance(rank, int) and isinstance(rank_prev, int)) else None,
                        "mentions": mentions,
                        "mentions_24h_ago": mentions_prev,
                        "mentions_change_24h": (mentions - mentions_prev) if (isinstance(mentions, int) and isinstance(mentions_prev, int)) else None,
                        "upvotes": item.get("upvotes"),
                    }
        if result:
            cache.set(APEWISDOM_CACHE_KEY, result, ttl_seconds=APEWISDOM_TTL)
    except Exception as exc:
        logger.warning("Failed to fetch ApeWisdom Reddit data: %s", exc)
    return result


def _fetch_congress_news_rss(symbol: str) -> list[dict[str, Any]]:
    articles: list[dict[str, Any]] = []
    query = f"{symbol} (Congress OR Pelosi OR Senator OR lawmaker OR politician) stock trade"
    try:
        with httpx.Client(timeout=8, follow_redirects=True, headers=HTTP_HEADERS) as client:
            r = client.get(
                GNEWS_RSS_BASE,
                params={"q": query, "hl": "en-US", "gl": "US", "ceid": "US:en"},
            )
            if r.status_code != 200:
                return articles
            root = ET.fromstring(r.text)
            for item in root.findall("./channel/item")[:6]:
                title = (item.findtext("title") or "").strip()
                link = (item.findtext("link") or "").strip()
                source = (item.findtext("source") or "News").strip()
                pub_raw = (item.findtext("pubDate") or "").strip()
                date_str = None
                if pub_raw:
                    try:
                        date_str = parsedate_to_datetime(pub_raw).strftime("%Y-%m-%d")
                    except Exception:
                        date_str = pub_raw[:16]
                # Strip trailing " - Source" suffix added by Google News RSS
                if source and title.endswith(f" - {source}"):
                    title = title[: -(len(source) + 3)].strip()
                if title and link:
                    articles.append(
                        {
                            "title": title,
                            "source": source,
                            "date": date_str,
                            "url": link,
                        }
                    )
    except Exception as exc:
        logger.warning("Failed to fetch Congress news RSS for %s: %s", symbol, exc)
    return articles


def _party_code(raw: str | None) -> str:
    p = (raw or "").strip().lower()
    if p.startswith("d"):
        return "D"
    if p.startswith("r"):
        return "R"
    return "I"


def _normalize_trade(row: dict[str, Any], comm_map: dict[str, str]) -> dict[str, Any]:
    issuer = row.get("issuer") or {}
    pol = row.get("politician") or {}
    asset = row.get("asset") or {}

    raw_ticker = (issuer.get("issuerTicker") or asset.get("assetTicker") or "").strip()
    ticker = raw_ticker.split(":")[0].upper() if raw_ticker else ""

    first = (pol.get("firstName") or "").strip()
    last = (pol.get("lastName") or "").strip()
    politician_name = f"{first} {last}".strip() or "Unknown Member"

    chamber_raw = (row.get("chamber") or pol.get("chamber") or "").strip().lower()
    chamber = "Senate" if chamber_raw.startswith("s") else "House"

    gap = row.get("reportingGap")
    gap_days = int(gap) if isinstance(gap, (int, float)) else None
    val = row.get("value")
    val_num = float(val) if isinstance(val, (int, float)) else None

    raw_tx = (row.get("txType") or "").strip().lower()
    if "buy" in raw_tx or "purchase" in raw_tx:
        tx_type = "buy"
    elif "sell" in raw_tx or "sale" in raw_tx:
        tx_type = "sell"
    else:
        tx_type = raw_tx or "other"

    owner_raw = (row.get("owner") or "").strip().lower()
    if owner_raw in ("", "not-disclosed"):
        owner = "Undisclosed"
    elif owner_raw == "self":
        owner = "Self"
    elif owner_raw == "spouse":
        owner = "Spouse"
    elif owner_raw == "joint":
        owner = "Joint"
    elif owner_raw == "child":
        owner = "Child"
    else:
        owner = owner_raw.replace("-", " ").title()

    comm_ids = row.get("committees") or []
    committees = [
        comm_map.get(cid.lower(), cid.upper())
        for cid in comm_ids[:2]
        if isinstance(cid, str) and cid.strip()
    ]

    return {
        "tx_id": row.get("_txId"),
        "ticker": ticker,
        "issuer_name": (issuer.get("issuerName") or ticker).strip(),
        "tx_date": row.get("txDate"),
        "filing_date": row.get("filingDate"),
        "reporting_gap_days": gap_days,
        "late_filing": bool(gap_days is not None and gap_days > 45),
        "politician": politician_name,
        "party": _party_code(pol.get("party")),
        "chamber": chamber,
        "state": (pol.get("_stateId") or "").upper(),
        "tx_type": tx_type,
        "owner": owner,
        "asset_type": (asset.get("assetType") or "stock").replace("-", " ").title(),
        "price": round(float(row["price"]), 2) if isinstance(row.get("price"), (int, float)) else None,
        "value_usd": val_num,
        "size_label": _bracket_label(val_num),
        "committees": committees,
        "filing_url": row.get("filingURL") or None,
        "labels": row.get("labels") or [],
    }


def _build_community_spots(symbol: str, company_name: str | None, issuer_id: int | None) -> list[dict[str, str]]:
    q_sym = quote_plus(symbol)
    q_name = quote_plus(f"{symbol} {re.sub(r'[^A-Za-z0-9 ]+', '', company_name or '').strip()}".strip())
    ct_url = (
        f"https://www.capitoltrades.com/issuers/{issuer_id}"
        if issuer_id is not None
        else f"https://www.capitoltrades.com/trades?search={q_sym}"
    )
    return [
        {
            "label": "r/unusual_whales",
            "category": "Reddit",
            "url": f"https://www.reddit.com/r/unusual_whales/search/?q={q_sym}&sort=new",
        },
        {
            "label": "r/PelosiTracker",
            "category": "Reddit",
            "url": f"https://www.reddit.com/r/PelosiTracker/search/?q={q_sym}&sort=new",
        },
        {
            "label": "r/wallstreetbets",
            "category": "Reddit",
            "url": f"https://www.reddit.com/r/wallstreetbets/search/?q={q_sym}&sort=new",
        },
        {
            "label": "r/stocks",
            "category": "Reddit",
            "url": f"https://www.reddit.com/r/stocks/search/?q={q_sym}+congress+OR+insider&sort=new",
        },
        {
            "label": "Capitol Trades",
            "category": "Tracker",
            "url": ct_url,
        },
        {
            "label": "Quiver Quant",
            "category": "Tracker",
            "url": f"https://www.quiverquant.com/congresstrading/stock/{q_sym}",
        },
        {
            "label": "Unusual Whales",
            "category": "Tracker",
            "url": f"https://unusualwhales.com/politics/search?query={q_name}",
        },
    ]


def fetch_politician_trades(
    symbol: str,
    company_name: str | None = None,
    force_refresh: bool = False,
) -> dict[str, Any]:
    sym = symbol.upper().strip()
    cache = get_cache()
    ck = f"politicians_v1_{sym}"
    if not force_refresh:
        cached = cache.get(ck)
        if cached:
            return cached

    comm_map = _get_committee_map()
    apewisdom_map = _get_apewisdom_map()
    news = _fetch_congress_news_rss(sym)

    issuer_id: int | None = None
    issuer_stats: dict[str, Any] | None = None
    transactions: list[dict[str, Any]] = []
    ct_available = False

    try:
        with httpx.Client(timeout=10, follow_redirects=True, headers=HTTP_HEADERS) as client:
            r_iss = client.get(f"{CT_BASE}/issuers", params={"search": sym, "pageSize": 20})
            if r_iss.status_code == 200:
                ct_available = True
                for item in r_iss.json().get("data", []):
                    t_raw = (item.get("issuerTicker") or "").strip().upper()
                    t_base = t_raw.split(":")[0]
                    if t_raw == f"{sym}:US" or t_base == sym:
                        issuer_id = item.get("_issuerId")
                        st = item.get("stats") or {}
                        issuer_stats = {
                            "count_politicians": st.get("countPoliticians"),
                            "count_trades": st.get("countTrades"),
                            "volume_usd": st.get("volume"),
                            "date_first_traded": st.get("dateFirstTraded"),
                            "date_last_traded": st.get("dateLastTraded"),
                        }
                        break

            if issuer_id is not None:
                r_tr = client.get(
                    f"{CT_BASE}/trades",
                    params={"issuer": issuer_id, "pageSize": 100, "sortBy": "-txDate"},
                )
                if r_tr.status_code == 200:
                    raw_rows = r_tr.json().get("data", [])
                    transactions = [_normalize_trade(row, comm_map) for row in raw_rows]
    except Exception as exc:
        logger.warning("Capitol Trades lookup failed for %s: %s", sym, exc)

    # Compute 12-month summary window
    cutoff_date = (datetime.now(timezone.utc) - timedelta(days=365)).strftime("%Y-%m-%d")
    recent_12m = [t for t in transactions if (t.get("tx_date") or "") >= cutoff_date]

    buys_12m = [t for t in recent_12m if t["tx_type"] == "buy"]
    sells_12m = [t for t in recent_12m if t["tx_type"] == "sell"]

    buy_usd_12m = round(sum(float(t["value_usd"] or 0.0) for t in buys_12m), 0)
    sell_usd_12m = round(sum(float(t["value_usd"] or 0.0) for t in sells_12m), 0)
    unique_buyers_12m = len({t["politician"] for t in buys_12m})
    unique_sellers_12m = len({t["politician"] for t in sells_12m})

    dem_buys_12m = sum(1 for t in buys_12m if t["party"] == "D")
    dem_sells_12m = sum(1 for t in sells_12m if t["party"] == "D")
    rep_buys_12m = sum(1 for t in buys_12m if t["party"] == "R")
    rep_sells_12m = sum(1 for t in sells_12m if t["party"] == "R")

    bipartisan_buying = dem_buys_12m > 0 and rep_buys_12m > 0
    bipartisan_selling = dem_sells_12m > 0 and rep_sells_12m > 0
    late_filings_12m = sum(1 for t in recent_12m if t.get("late_filing"))

    gaps = [t["reporting_gap_days"] for t in recent_12m if t.get("reporting_gap_days") is not None]
    avg_gap_days = round(sum(gaps) / len(gaps), 1) if gaps else None

    if bipartisan_buying and len(buys_12m) >= len(sells_12m):
        signal = "bipartisan_buying"
    elif bipartisan_selling and len(sells_12m) > len(buys_12m):
        signal = "bipartisan_selling"
    elif len(buys_12m) > len(sells_12m) and len(buys_12m) >= 2:
        signal = "net_buying"
    elif len(sells_12m) > len(buys_12m) and len(sells_12m) >= 2:
        signal = "net_selling"
    elif len(buys_12m) + len(sells_12m) > 0:
        signal = "mixed"
    else:
        signal = "neutral"

    if recent_12m:
        parts = [
            f"Over the past 12 months: {len(buys_12m)} buys (${buy_usd_12m / 1e3:,.0f}K est.) "
            f"and {len(sells_12m)} sells (${sell_usd_12m / 1e3:,.0f}K est.) across {len({t['politician'] for t in recent_12m})} members."
        ]
        if bipartisan_buying and len(buys_12m) >= len(sells_12m):
            parts.append("Bipartisan buying detected (D & R).")
        elif bipartisan_selling and len(sells_12m) > len(buys_12m):
            parts.append("Bipartisan selling detected (D & R).")
        if avg_gap_days is not None:
            parts.append(f"Avg disclosure lag: {avg_gap_days:.0f}d" + (f" ({late_filings_12m} late >45d)." if late_filings_12m else "."))
        summary = " ".join(parts)
    elif transactions:
        summary = f"No disclosed US Congress trades in the past 12 months ({len(transactions)} older filings shown)."
    elif ct_available:
        summary = f"No US Congress STOCK Act trades on record for {sym}."
    else:
        summary = "Congressional disclosure feed temporarily unavailable — use the tracker links on the right."

    aw_hit = apewisdom_map.get(sym)
    reddit_buzz = {
        "available": bool(apewisdom_map),
        "in_top_300": aw_hit is not None,
        "rank": aw_hit["rank"] if aw_hit else None,
        "rank_24h_ago": aw_hit["rank_24h_ago"] if aw_hit else None,
        "rank_change_24h": aw_hit["rank_change_24h"] if aw_hit else None,
        "mentions": aw_hit["mentions"] if aw_hit else 0,
        "mentions_24h_ago": aw_hit["mentions_24h_ago"] if aw_hit else None,
        "mentions_change_24h": aw_hit["mentions_change_24h"] if aw_hit else None,
        "upvotes": aw_hit["upvotes"] if aw_hit else 0,
        "source": "ApeWisdom (r/wallstreetbets, r/stocks, r/investing, r/options, r/StockMarket)",
    }

    spots = _build_community_spots(sym, company_name, issuer_id)
    ct_url = next((s["url"] for s in spots if s["label"] == "Capitol Trades"), f"https://www.capitoltrades.com/trades?search={quote_plus(sym)}")

    payload: dict[str, Any] = {
        "available": ct_available or bool(transactions),
        "source": "Capitol Trades (Official US House & Senate STOCK Act PTRs)",
        "signal": signal,
        "summary": summary,
        "recent_12m_buys": len(buys_12m),
        "recent_12m_sells": len(sells_12m),
        "recent_12m_buy_usd": buy_usd_12m,
        "recent_12m_sell_usd": sell_usd_12m,
        "unique_buyers_12m": unique_buyers_12m,
        "unique_sellers_12m": unique_sellers_12m,
        "dem_buys_12m": dem_buys_12m,
        "dem_sells_12m": dem_sells_12m,
        "rep_buys_12m": rep_buys_12m,
        "rep_sells_12m": rep_sells_12m,
        "bipartisan_buying": bipartisan_buying,
        "bipartisan_selling": bipartisan_selling,
        "late_filings_12m": late_filings_12m,
        "avg_reporting_gap_days": avg_gap_days,
        "issuer_stats": issuer_stats,
        "capitol_trades_url": ct_url,
        "transactions": transactions[:40],
        "reddit_buzz": reddit_buzz,
        "congress_news": news,
        "spots": spots,
    }

    if ct_available or reddit_buzz["available"] or news:
        cache.set(ck, payload, ttl_seconds=POLITICIANS_TTL)
    return payload


def fetch_recent_congress_trades(limit: int = 25, force_refresh: bool = False) -> dict[str, Any]:
    cache = get_cache()
    cached = None if force_refresh else cache.get(RECENT_TRADES_CACHE_KEY)
    if cached and isinstance(cached, dict):
        return {
            **cached,
            "trades": (cached.get("trades") or [])[:limit],
        }

    comm_map = _get_committee_map()
    trades: list[dict[str, Any]] = []
    available = False
    try:
        with httpx.Client(timeout=10, follow_redirects=True, headers=HTTP_HEADERS) as client:
            r = client.get(f"{CT_BASE}/trades", params={"pageSize": 60})
            if r.status_code == 200:
                available = True
                for row in r.json().get("data", []):
                    norm = _normalize_trade(row, comm_map)
                    if norm["ticker"] and norm["ticker"].isascii():
                        trades.append(norm)
    except Exception as exc:
        logger.warning("Failed to fetch recent Congress trades: %s", exc)

    payload = {
        "available": available,
        "source": "Capitol Trades (Latest STOCK Act PTRs)",
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "trades": trades,
    }
    if available and trades:
        cache.set(RECENT_TRADES_CACHE_KEY, payload, ttl_seconds=RECENT_TRADES_TTL)

    return {
        **payload,
        "trades": trades[:limit],
    }
