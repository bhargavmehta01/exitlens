from __future__ import annotations

import html
import logging
import os
import re
import time
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx

from app.models import sanitize_json
from app.services.cache import get_cache

logger = logging.getLogger(__name__)

SEC_USER_AGENT = os.environ.get("SEC_USER_AGENT", "ExitLens/1.0 (contact@mehtaghar.com)")
TICKERS_URL = "https://www.sec.gov/files/company_tickers.json"
FACTS_URL = "https://data.sec.gov/api/xbrl/companyfacts/CIK{cik}.json"
SUBMISSIONS_URL = "https://data.sec.gov/submissions/CIK{cik}.json"

TICKERS_CACHE_KEY = "sec_company_tickers_v1"
TICKERS_TTL = 24 * 3600
COMPANY_TTL = 6 * 3600


def _sec_headers() -> dict[str, str]:
    return {
        "User-Agent": SEC_USER_AGENT,
        "Accept": "application/json, text/html, application/xml;q=0.9, */*;q=0.8",
    }


def get_ticker_directory() -> list[dict[str, str]]:
    cache = get_cache()
    cached = cache.get(TICKERS_CACHE_KEY)
    if cached:
        return cached
    try:
        with httpx.Client(timeout=20.0, headers=_sec_headers()) as client:
            resp = client.get(TICKERS_URL)
            resp.raise_for_status()
            raw = resp.json()
        entries = []
        for item in raw.values():
            ticker = str(item.get("ticker", "")).upper().strip()
            title = str(item.get("title", "")).strip()
            cik = str(item.get("cik_str", "")).zfill(10)
            if ticker and cik != "0000000000":
                entries.append({"symbol": ticker, "name": title, "cik": cik})
        cache.set(TICKERS_CACHE_KEY, entries, TICKERS_TTL)
        return entries
    except Exception as exc:
        logger.warning("SEC ticker directory fetch failed: %s", exc)
        stale = cache.get(TICKERS_CACHE_KEY, allow_stale=True)
        return stale or []


def lookup_cik(ticker: str) -> str | None:
    sym = ticker.upper().strip()
    alt = sym.replace(".", "-")
    alt2 = sym.replace("-", ".")
    for entry in get_ticker_directory():
        if entry["symbol"] in (sym, alt, alt2):
            return entry["cik"]
    return None


def search_sec_tickers(query: str, limit: int = 8) -> list[dict[str, Any]]:
    q = query.strip().lower()
    if not q:
        return []
    directory = get_ticker_directory()
    exact, prefix, contains = [], [], []
    for item in directory:
        sym = item["symbol"].lower()
        name = item["name"].lower()
        if sym == q:
            exact.append(item)
        elif sym.startswith(q) or name.startswith(q):
            prefix.append(item)
        elif q in sym or q in name:
            contains.append(item)
    merged = (exact + prefix + contains)[:limit]
    return [{"symbol": x["symbol"], "name": x["name"], "exchange": "SEC", "type": "EQUITY"} for x in merged]


def _days_between(start: str, end: str) -> int:
    try:
        d1 = datetime.strptime(start, "%Y-%m-%d")
        d2 = datetime.strptime(end, "%Y-%m-%d")
        return (d2 - d1).days
    except Exception:
        return -1


def _extract_flow_series(
    us_gaap: dict[str, Any],
    tags: list[str],
    unit: str = "USD",
) -> tuple[dict[str, float], str | None]:
    """
    Extract standalone quarterly flow series from XBRL tags.
    Handles Q4 derivation as FY - (Q1 + Q2 + Q3) when standalone Q4 is absent.
    Continues across tags to fill recent gaps caused by tag transitions.
    """
    quarterly: dict[str, tuple[str, float]] = {}
    annual: dict[str, tuple[str, float]] = {}
    used_tag: str | None = None

    for tag in tags:
        node = us_gaap.get(tag)
        if not node:
            continue
        entries = node.get("units", {}).get(unit, [])
        if not entries:
            continue
        found_for_tag = False
        for e in entries:
            start = e.get("start")
            end = e.get("end")
            val = e.get("val")
            filed = e.get("filed", "")
            form = e.get("form", "")
            if not start or not end or val is None:
                continue
            if form not in ("10-Q", "10-K", "10-Q/A", "10-K/A", "8-K", "20-F"):
                continue
            days = _days_between(start, end)
            if 70 <= days <= 115:
                prev = quarterly.get(end)
                if prev is None or (filed > prev[0] and tag == used_tag):
                    quarterly[end] = (filed, float(val))
                    found_for_tag = True
            elif 330 <= days <= 390:
                prev = annual.get(end)
                if prev is None or (filed > prev[0] and tag == used_tag):
                    annual[end] = (filed, float(val))
                    found_for_tag = True
        if found_for_tag and used_tag is None:
            used_tag = tag

    q_out = {end: val for end, (_, val) in quarterly.items()}

    for fy_end, (_, fy_val) in annual.items():
        if fy_end in q_out:
            continue
        fy_dt = datetime.strptime(fy_end, "%Y-%m-%d")
        if any(abs((datetime.strptime(qe, "%Y-%m-%d") - fy_dt).days) <= 20 for qe in q_out):
            continue
        inner = []
        for qe, qv in q_out.items():
            diff = (fy_dt - datetime.strptime(qe, "%Y-%m-%d")).days
            if 45 <= diff <= 320:
                inner.append(qv)
        if len(inner) == 3:
            q_out[fy_end] = fy_val - sum(inner)

    return q_out, used_tag


def _extract_latest_ytd_flow(us_gaap: dict[str, Any], tags: list[str], target_end: str) -> float | None:
    """For Follow-the-Money cash flows: grab the longest YTD/FY flow ending on target_end."""
    best: tuple[int, str, float] | None = None
    for tag in tags:
        node = us_gaap.get(tag)
        if not node:
            continue
        for e in node.get("units", {}).get("USD", []):
            if e.get("end") != target_end or e.get("form") not in ("10-Q", "10-K"):
                continue
            start = e.get("start")
            val = e.get("val")
            filed = e.get("filed", "")
            if not start or val is None:
                continue
            dur = _days_between(start, target_end)
            if dur < 70:
                continue
            if best is None or dur > best[0] or (dur == best[0] and filed > best[1]):
                best = (dur, filed, float(val))
        if best is not None:
            return best[2]
    return None


def _extract_avg_shares_series(
    us_gaap: dict[str, Any],
    tags: list[str],
    unit: str = "shares",
) -> dict[str, float]:
    """Extract weighted-average share counts without subtracting Q1-Q3 from FY."""
    quarterly: dict[str, tuple[str, float]] = {}
    annual: dict[str, tuple[str, float]] = {}
    used_tag: str | None = None

    for tag in tags:
        node = us_gaap.get(tag)
        if not node:
            continue
        entries = node.get("units", {}).get(unit, [])
        if not entries:
            continue
        found = False
        for e in entries:
            start = e.get("start")
            end = e.get("end")
            val = e.get("val")
            filed = e.get("filed", "")
            form = e.get("form", "")
            if not start or not end or val is None:
                continue
            if form not in ("10-Q", "10-K", "10-Q/A", "10-K/A", "20-F"):
                continue
            days = _days_between(start, end)
            if 70 <= days <= 115:
                prev = quarterly.get(end)
                if prev is None or (filed > prev[0] and tag == used_tag):
                    quarterly[end] = (filed, float(val))
                    found = True
            elif 330 <= days <= 390:
                prev = annual.get(end)
                if prev is None or (filed > prev[0] and tag == used_tag):
                    annual[end] = (filed, float(val))
                    found = True
        if found and used_tag is None:
            used_tag = tag

    out = {end: val for end, (_, val) in quarterly.items()}
    for fy_end, (_, fy_val) in annual.items():
        if fy_end not in out:
            out[fy_end] = fy_val
    return out


def _extract_instant_series(
    us_gaap: dict[str, Any],
    tags: list[str],
    unit: str = "USD",
) -> tuple[dict[str, float], str | None]:
    """Extract balance-sheet / point-in-time series (no start date)."""
    best: dict[str, tuple[str, int, float]] = {}
    used_tag: str | None = None

    def _form_rank(form: str) -> int:
        if form in ("10-K", "10-Q"):
            return 3
        if form in ("10-K/A", "10-Q/A"):
            return 2
        return 1

    for tag in tags:
        node = us_gaap.get(tag)
        if not node:
            continue
        entries = node.get("units", {}).get(unit, [])
        if not entries:
            continue
        found = False
        for e in entries:
            if e.get("start"):
                continue
            end = e.get("end")
            val = e.get("val")
            filed = e.get("filed", "")
            form = e.get("form", "")
            if not end or val is None:
                continue
            if form not in ("10-Q", "10-K", "10-Q/A", "10-K/A", "20-F"):
                continue
            rank = _form_rank(form)
            prev = best.get(end)
            if prev is None:
                best[end] = (filed, rank, float(val))
                found = True
            elif tag == used_tag and (filed > prev[0] or (filed == prev[0] and rank > prev[1])):
                best[end] = (filed, rank, float(val))
        if found and used_tag is None:
            used_tag = tag

    return {end: val for end, (_, _, val) in best.items()}, used_tag


def _extract_instant_pair(
    us_gaap: dict[str, Any],
    current_tags: list[str],
    noncurrent_tags: list[str],
) -> tuple[dict[str, float], str | None]:
    curr, ct = _extract_instant_series(us_gaap, current_tags)
    nonc, nt = _extract_instant_series(us_gaap, noncurrent_tags)
    if not curr and not nonc:
        return {}, None
    dates = set(curr) | set(nonc)
    combined = {d: curr.get(d, 0.0) + nonc.get(d, 0.0) for d in dates}
    label = " + ".join(x for x in (ct, nt) if x)
    return combined, label


def _build_point_in_time_filings(us_gaap: dict[str, Any]) -> list[dict[str, Any]]:
    """
    Build strictly point-in-time historical SEC snapshots keyed by filing date (`filed`).
    Backtest ONLY sees entries with filed <= decision_date (zero look-ahead bias).
    """
    def _gather_flow(tags: list[str]) -> list[dict[str, Any]]:
        rows = []
        seen_keys: set[tuple[str, str, str]] = set()
        for tag in tags:
            node = us_gaap.get(tag)
            if not node:
                continue
            for e in node.get("units", {}).get("USD", []):
                start, end, filed, form, val = e.get("start"), e.get("end"), e.get("filed"), e.get("form"), e.get("val")
                if not (start and end and filed and val is not None):
                    continue
                if form not in ("10-Q", "10-K") or end < "2019-01-01":
                    continue
                key = (filed, start, end)
                if key in seen_keys:
                    continue
                seen_keys.add(key)
                rows.append({"filed": filed, "start": start, "end": end, "days": _days_between(start, end), "val": float(val)})
        return rows

    def _gather_inst(tags: list[str]) -> list[dict[str, Any]]:
        rows = []
        seen: set[tuple[str, str]] = set()
        for tag in tags:
            node = us_gaap.get(tag)
            if not node:
                continue
            for e in node.get("units", {}).get("USD", []):
                if e.get("start"):
                    continue
                end, filed, form, val = e.get("end"), e.get("filed"), e.get("form"), e.get("val")
                if not (end and filed and val is not None):
                    continue
                if form not in ("10-Q", "10-K") or end < "2019-01-01":
                    continue
                if (filed, end) in seen:
                    continue
                seen.add((filed, end))
                rows.append({"filed": filed, "end": end, "val": float(val)})
        return rows

    rev_rows = [r for r in _gather_flow(["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet", "InterestAndDividendIncomeOperating"]) if 70 <= r["days"] <= 115]
    gp_rows = [r for r in _gather_flow(["GrossProfit"]) if 70 <= r["days"] <= 115]
    op_rows = _gather_flow(["NetCashProvidedByUsedInOperatingActivities"])
    cap_rows = _gather_flow(["PaymentsToAcquirePropertyPlantAndEquipment"])
    rpo_rows = _gather_inst(["RevenueRemainingPerformanceObligation"])
    def_rows = _gather_inst(["ContractWithCustomerLiabilityCurrent", "DeferredRevenueCurrent", "ContractWithCustomerLiability", "DeferredRevenue"])
    eps_rows_raw = []
    for tag in ("EarningsPerShareDiluted", "EarningsPerShareBasic"):
        node = us_gaap.get(tag)
        if not node:
            continue
        for e in node.get("units", {}).get("USD/shares", []):
            start, end, filed, form, val = e.get("start"), e.get("end"), e.get("filed"), e.get("form"), e.get("val")
            if start and end and filed and val is not None and form in ("10-Q", "10-K") and 70 <= _days_between(start, end) <= 115:
                eps_rows_raw.append({"filed": filed, "end": end, "val": float(val)})
        if eps_rows_raw:
            break

    filing_dates = sorted({r["filed"] for r in rev_rows + op_rows if r["filed"] >= "2020-01-01"})
    out: list[dict[str, Any]] = []

    for fdate in filing_dates:
        avail_rev = sorted([r for r in rev_rows if r["filed"] <= fdate], key=lambda x: (x["end"], x["filed"]), reverse=True)
        if not avail_rev:
            continue
        # Deduplicate by end keeping newest filed
        rev_by_end: dict[str, float] = {}
        for r in avail_rev:
            if r["end"] not in rev_by_end:
                rev_by_end[r["end"]] = r["val"]
        sorted_ends = sorted(rev_by_end.keys(), reverse=True)
        latest_end = sorted_ends[0]
        latest_rev = rev_by_end[latest_end]
        le_dt = datetime.strptime(latest_end, "%Y-%m-%d")

        prev_rev = next(
            (rev_by_end[e] for e in sorted_ends if 345 <= (le_dt - datetime.strptime(e, "%Y-%m-%d")).days <= 385 and rev_by_end[e] > 0),
            None,
        )
        rev_yoy = round((latest_rev / prev_rev - 1.0) * 100.0, 2) if prev_rev else None
        ttm_rev = sum(rev_by_end[e] for e in sorted_ends[:4]) if len(sorted_ends) >= 4 else None

        # Gross margin at latest_end
        gp_val = next((r["val"] for r in sorted(gp_rows, key=lambda x: (x["end"], x["filed"]), reverse=True) if r["filed"] <= fdate and r["end"] == latest_end), None)
        gm_pct = round(gp_val / latest_rev * 100.0, 1) if (gp_val is not None and latest_rev > 0) else None

        # Free cash flow (latest matching YTD OCF - CapEx)
        avail_op = sorted([r for r in op_rows if r["filed"] <= fdate], key=lambda x: (x["end"], x["days"], x["filed"]), reverse=True)
        fcf_val = None
        if avail_op:
            o = avail_op[0]
            c = next((x for x in cap_rows if x["filed"] <= fdate and x["start"] == o["start"] and x["end"] == o["end"]), None)
            fcf_val = o["val"] - abs(c["val"]) if c else o["val"]

        # RPO / Deferred Rev YoY
        def _inst_yoy(rows: list[dict[str, Any]]) -> float | None:
            av = sorted([r for r in rows if r["filed"] <= fdate], key=lambda x: (x["end"], x["filed"]), reverse=True)
            by_e: dict[str, float] = {}
            for r in av:
                if r["end"] not in by_e:
                    by_e[r["end"]] = r["val"]
            if not by_e:
                return None
            se = sorted(by_e.keys(), reverse=True)
            c_e = se[0]
            c_dt = datetime.strptime(c_e, "%Y-%m-%d")
            p_v = next((by_e[e] for e in se if 345 <= (c_dt - datetime.strptime(e, "%Y-%m-%d")).days <= 385 and by_e[e] > 0), None)
            return round((by_e[c_e] / p_v - 1.0) * 100.0, 2) if p_v else None

        rpo_yoy = _inst_yoy(rpo_rows)
        def_yoy = _inst_yoy(def_rows)

        # TTM EPS
        av_eps = sorted([r for r in eps_rows_raw if r["filed"] <= fdate], key=lambda x: (x["end"], x["filed"]), reverse=True)
        eps_by_e: dict[str, float] = {}
        for r in av_eps:
            if r["end"] not in eps_by_e:
                eps_by_e[r["end"]] = r["val"]
        se_eps = sorted(eps_by_e.keys(), reverse=True)
        ttm_eps = round(sum(eps_by_e[e] for e in se_eps[:4]), 2) if len(se_eps) >= 4 else None

        out.append(
            {
                "filed": fdate,
                "end": latest_end,
                "rev_yoy_pct": rev_yoy,
                "ttm_revenue": ttm_rev,
                "gross_margin_pct": gm_pct,
                "fcf": fcf_val,
                "rpo_yoy_pct": rpo_yoy,
                "deferred_yoy_pct": def_yoy,
                "ttm_eps": ttm_eps,
            }
        )
    return out


def _extract_filing_excerpts(cik: str, recent: dict[str, Any]) -> dict[str, Any]:
    """Fetch latest 10-Q/10-K HTML and extract verbatim disclosures (inspired by desai-h/exitwise)."""
    forms = recent.get("form", [])
    idx = next((i for i, f in enumerate(forms) if f in ("10-Q", "10-K")), None)
    if idx is None:
        return {"available": False}
    form = forms[idx]
    fdate = recent["filingDate"][idx]
    report_date = recent.get("reportDate", [""])[idx] if idx < len(recent.get("reportDate", [])) else fdate
    acc = recent["accessionNumber"][idx].replace("-", "")
    doc = recent["primaryDocument"][idx]
    url = f"https://www.sec.gov/Archives/edgar/data/{int(cik)}/{acc}/{doc}"

    out: dict[str, Any] = {
        "available": True,
        "form": form,
        "filing_date": fdate,
        "report_date": report_date,
        "url": url,
        "categories": {
            "order_book_rpo": [],
            "customer_exposure": [],
            "procurement_costs": [],
            "debt_and_convertibles": [],
        },
        "conversion_rates": [],
    }
    try:
        with httpx.Client(timeout=15.0, headers=_sec_headers()) as client:
            resp = client.get(url)
            if resp.status_code != 200:
                return out
            raw_html = resp.text[:3_500_000]  # cap huge 10-K HTML for safety/speed
        cleaned = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", raw_html, flags=re.I | re.S)
        text = " ".join(html.unescape(re.sub(r"<[^>]+>", " ", cleaned)).split())
        sentences = re.split(r"(?<=[.!?]) +", text)

        patterns = {
            "order_book_rpo": r"remaining performance obligations?|contracted backlog|commitments? of \$|multi-year (?:contracts?|commitments?)|annualized revenue",
            "customer_exposure": r"customers? (?:accounted|represented|exceeded|with annualized)|(?:one|single|largest|significant|major) (?:direct )?customer|sales to .{1,40}%",
            "procurement_costs": r"co-location|bandwidth|cost of revenue (?:consists|increased|decreased)|third-party (?:data center|cloud|supplier|procurement)|gross margin (?:increased|decreased)",
            "debt_and_convertibles": r"conversion (?:price|rate)|capped calls?|senior (?:unsecured )?notes|revolving credit|credit (?:facility|agreement)",
        }
        for key, pat in patterns.items():
            hits = [s.strip() for s in sentences if 55 < len(s) < 520 and re.search(pat, s, re.I)]
            deduped = list(dict.fromkeys(hits))
            deduped.sort(key=lambda s: ("$" not in s and "%" not in s, len(s)))
            out["categories"][key] = deduped[:4]

        out["conversion_rates"] = list(
            dict.fromkeys(re.findall(r"conversion rate of ([0-9]+(?:\.[0-9]+)?) shares.{0,110}?per \$ ?1,000", text, re.I))
        )[:6]
    except Exception as exc:
        logger.warning("10-Q/10-K excerpt extraction failed for CIK %s: %s", cik, exc)
    return out


def _fetch_form4_xml(url: str, filing_date: str) -> list[dict[str, Any]]:
    try:
        with httpx.Client(timeout=10.0, headers=_sec_headers()) as client:
            resp = client.get(url)
            if resp.status_code != 200 or "<ownershipDocument" not in resp.text:
                return []
            root = ET.fromstring(resp.text)
        owner = (root.findtext(".//rptOwnerName") or "Unknown Insider").strip()
        is_dir = root.findtext(".//isDirector") in ("1", "true", "True")
        title = (root.findtext(".//officerTitle") or ("Director" if is_dir else "Insider")).strip()
        txs = []
        for tx in root.findall(".//nonDerivativeTransaction"):
            code = (tx.findtext(".//transactionCoding/transactionCode") or "").strip().upper()
            if code not in ("P", "S"):  # Open-market Purchase or Sale ONLY
                continue
            dt = (tx.findtext(".//transactionDate/value") or filing_date).strip()
            shares_s = tx.findtext(".//transactionAmounts/transactionShares/value")
            price_s = tx.findtext(".//transactionAmounts/transactionPricePerShare/value")
            try:
                shares = float(shares_s) if shares_s else 0.0
                price = float(price_s) if price_s else 0.0
            except ValueError:
                continue
            if shares <= 0:
                continue
            txs.append(
                {
                    "date": dt,
                    "filing_date": filing_date,
                    "owner": owner,
                    "title": title,
                    "type": "Buy" if code == "P" else "Sell",
                    "code": code,
                    "shares": shares,
                    "price": price,
                    "value_usd": shares * price,
                }
            )
        return txs
    except Exception:
        return []


def _extract_insider_trading(cik: str, recent: dict[str, Any]) -> dict[str, Any]:
    """Parse up to 12 most recent Form 4 XML filings for open-market insider buys/sells."""
    forms = recent.get("form", [])
    f4_items = []
    for i, f in enumerate(forms):
        if f == "4":
            acc = recent["accessionNumber"][i].replace("-", "")
            raw_doc = recent["primaryDocument"][i].split("/")[-1]
            if not raw_doc.lower().endswith(".xml"):
                continue
            url = f"https://www.sec.gov/Archives/edgar/data/{int(cik)}/{acc}/{raw_doc}"
            f4_items.append((url, recent["filingDate"][i]))
            if len(f4_items) >= 12:
                break

    if not f4_items:
        return {
            "available": False,
            "signal": "neutral",
            "summary": "No recent Form 4 open-market filings found.",
            "transactions": [],
            "buy_value_180d": 0.0,
            "sell_value_180d": 0.0,
            "unique_buyers_180d": 0,
            "unique_sellers_180d": 0,
        }

    all_txs: list[dict[str, Any]] = []
    # Max 3 workers to remain gentle on SEC rate limit
    with ThreadPoolExecutor(max_workers=3) as pool:
        futs = [pool.submit(_fetch_form4_xml, u, fd) for u, fd in f4_items]
        for fut in as_completed(futs):
            all_txs.extend(fut.result())

    # Aggregate same owner + date + code into clean line items
    agg: dict[tuple[str, str, str], dict[str, Any]] = {}
    for tx in all_txs:
        key = (tx["owner"], tx["date"], tx["code"])
        if key not in agg:
            agg[key] = {**tx}
        else:
            prev_s = agg[key]["shares"]
            prev_v = agg[key]["value_usd"]
            new_s = prev_s + tx["shares"]
            new_v = prev_v + tx["value_usd"]
            agg[key]["shares"] = new_s
            agg[key]["value_usd"] = new_v
            agg[key]["price"] = round(new_v / new_s, 2) if new_s > 0 else 0.0

    grouped = sorted(agg.values(), key=lambda x: x["date"], reverse=True)
    for g in grouped:
        g["shares"] = round(g["shares"], 0)
        g["price"] = round(g["price"], 2)
        g["value_usd"] = round(g["value_usd"], 0)

    cutoff = (datetime.now(timezone.utc) - timedelta(days=180)).strftime("%Y-%m-%d")
    recent_180 = [g for g in grouped if g["date"] >= cutoff]
    buys = [g for g in recent_180 if g["code"] == "P"]
    sells = [g for g in recent_180 if g["code"] == "S"]
    buy_val = sum(g["value_usd"] for g in buys)
    sell_val = sum(g["value_usd"] for g in sells)
    u_buyers = len({g["owner"] for g in buys})
    u_sellers = len({g["owner"] for g in sells})

    if u_buyers >= 2 and buy_val > sell_val:
        signal = "cluster_buying"
        summary = f"Cluster open-market buying: {u_buyers} insiders bought ${buy_val:,.0f} over recent filings."
    elif buy_val > 0 and buy_val > sell_val:
        signal = "net_buying"
        summary = f"Net open-market insider buying (${buy_val:,.0f} bought vs ${sell_val:,.0f} sold)."
    elif u_sellers >= 3 and sell_val >= 1_000_000 and buy_val == 0:
        signal = "cluster_selling"
        summary = f"Cluster open-market selling: {u_sellers} insiders sold ${sell_val / 1e6:.2f}M with zero open-market buys."
    elif sell_val > buy_val and sell_val > 0:
        signal = "net_selling"
        summary = f"Net insider selling (${sell_val / 1e6:.2f}M sold across {u_sellers} insiders; note: may include scheduled 10b5-1 plans)."
    else:
        signal = "neutral"
        summary = "No open-market insider buy/sell transactions in the 12 most recent Form 4 filings."

    return {
        "available": True,
        "signal": signal,
        "summary": summary,
        "buy_value_180d": round(buy_val, 0),
        "sell_value_180d": round(sell_val, 0),
        "unique_buyers_180d": u_buyers,
        "unique_sellers_180d": u_sellers,
        "transactions": grouped[:18],
    }


def _extract_filing_diff(cik: str, recent: dict[str, Any]) -> dict[str, Any]:
    """Quarter-over-quarter 10-Q/10-K risk & tone redline diff (edgartools-inspired)."""
    forms = recent.get("form", [])
    idxs = [i for i, f in enumerate(forms) if f in ("10-Q", "10-K")][:2]
    if len(idxs) < 2:
        return {"available": False}

    def _fetch_text(i: int) -> tuple[str, str, str, str]:
        form = forms[i]
        fdate = recent["filingDate"][i]
        acc = recent["accessionNumber"][i].replace("-", "")
        doc = recent["primaryDocument"][i]
        url = f"https://www.sec.gov/Archives/edgar/data/{int(cik)}/{acc}/{doc}"
        with httpx.Client(timeout=15.0, headers=_sec_headers()) as client:
            resp = client.get(url)
            if resp.status_code != 200:
                return form, fdate, url, ""
            raw = resp.text[:2_500_000]
        cleaned = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", raw, flags=re.I | re.S)
        txt = " ".join(html.unescape(re.sub(r"<[^>]+>", " ", cleaned)).split())
        return form, fdate, url, txt

    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            f_latest = pool.submit(_fetch_text, idxs[0])
            f_prior = pool.submit(_fetch_text, idxs[1])
            l_form, l_date, l_url, l_txt = f_latest.result()
            p_form, p_date, p_url, p_txt = f_prior.result()
    except Exception as exc:
        logger.warning("Filing diff failed for CIK %s: %s", cik, exc)
        return {"available": False}

    if not l_txt or not p_txt:
        return {"available": False}

    topics = [
        ("Slowdown / Deceleration", r"\b(?:slowdown|decelerat\w+|softness|elongated sales)\b"),
        ("Pricing / Discounts", r"\b(?:pricing pressure|discount\w+|price competition)\b"),
        ("Competition", r"\b(?:competit\w+)\b"),
        ("Macro / Inflation / Rates", r"\b(?:macroeconomic|inflation|interest rates?)\b"),
        ("Tariffs / Trade / Export", r"\b(?:tariffs?|export control\w*|trade restriction\w*)\b"),
        ("AI / Artificial Intelligence", r"\b(?:artificial intelligence|\bai\b)\b"),
        ("Backlog / RPO", r"\b(?:remaining performance obligations?|backlog)\b"),
        ("Cybersecurity / Outages", r"\b(?:cybersecurity|outages?|security breach\w*)\b"),
    ]
    shifts = []
    for label, pat in topics:
        c_new = len(re.findall(pat, l_txt, re.I))
        c_old = len(re.findall(pat, p_txt, re.I))
        shifts.append({"topic": label, "latest": c_new, "prior": c_old, "delta": c_new - c_old})

    def _norm(s: str) -> str:
        return re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()[:90]

    prior_fps = {_norm(s) for s in re.split(r"(?<=[.!?]) +", p_txt) if len(s) > 50}
    watch_pat = re.compile(
        r"slowdown|decelerat|pricing pressure|elongated|tariff|export control|outage|litigation|impairment|restructur|backlog|commitments? of \$",
        re.I,
    )
    new_sents = []
    seen = set()
    for s in re.split(r"(?<=[.!?]) +", l_txt):
        s_clean = s.strip()
        if not (65 < len(s_clean) < 420) or not watch_pat.search(s_clean):
            continue
        fp = _norm(s_clean)
        if fp in prior_fps or fp in seen:
            continue
        seen.add(fp)
        new_sents.append(s_clean)
    new_sents.sort(key=lambda s: ("$" not in s and "%" not in s, len(s)))

    return {
        "available": True,
        "latest_form": l_form,
        "latest_date": l_date,
        "latest_url": l_url,
        "prior_form": p_form,
        "prior_date": p_date,
        "prior_url": p_url,
        "keyword_shifts": shifts,
        "new_sentences": new_sents[:5],
    }


def _extract_earnings_8k_releases(cik: str, recent: dict[str, Any]) -> dict[str, Any]:
    """Fetch up to 2 recent SEC 8-K Item 2.02 earnings press releases (Exhibit 99.1) for management & guidance tone."""
    forms = recent.get("form", [])
    items_list = recent.get("items", [])
    accs = recent.get("accessionNumber", [])
    dates = recent.get("filingDate", [])
    idxs = []
    for i, f in enumerate(forms):
        if f != "8-K":
            continue
        it = items_list[i] if i < len(items_list) else []
        if isinstance(it, str):
            has_202 = "2.02" in it
        else:
            has_202 = any("2.02" in str(x) for x in (it or []))
        if has_202:
            idxs.append(i)
        if len(idxs) >= 2:
            break
    if not idxs:
        return {"available": False}

    def _parse_release(i: int) -> dict[str, Any] | None:
        acc_nodash = accs[i].replace("-", "")
        fdate = dates[i]
        idx_url = f"https://www.sec.gov/Archives/edgar/data/{int(cik)}/{acc_nodash}/index.json"
        try:
            with httpx.Client(timeout=10.0, headers=_sec_headers()) as client:
                ir = client.get(idx_url)
                if ir.status_code != 200:
                    return None
                files = (ir.json().get("directory") or {}).get("item") or []
                ex_name = None
                for fn_obj in files:
                    nm = str(fn_obj.get("name") or "")
                    nl = nm.lower()
                    if ("99" in nl) and nl.endswith((".htm", ".html")) and "index" not in nl:
                        ex_name = nm
                        if "99-1" in nl or "991" in nl or "99.1" in nl:
                            break
                if not ex_name:
                    return None
                ex_url = f"https://www.sec.gov/Archives/edgar/data/{int(cik)}/{acc_nodash}/{ex_name}"
                er = client.get(ex_url)
                if er.status_code != 200:
                    return None
                raw = er.text[:650_000]
            cleaned = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", raw, flags=re.I | re.S)
            txt = " ".join(html.unescape(re.sub(r"<[^>]+>", " ", cleaned)).split())
            sents = [s.strip() for s in re.split(r"(?<=[.!?]) +", txt) if 55 <= len(s.strip()) <= 360]

            quote_re = re.compile(r'["“]|chief executive|chief financial|\bceo\b|\bcfo\b|said |commented', re.I)
            guid_re = re.compile(r"guidance|outlook|for the (?:fourth|third|second|first|full) |next quarter|fiscal 202|we expect|anticipate|sees revenue|operating margin", re.I)

            quotes = []
            guidance = []
            seen = set()
            for s in sents:
                fp = s[:70].lower()
                if fp in seen:
                    continue
                if quote_re.search(s) and len(quotes) < 4:
                    seen.add(fp)
                    quotes.append(s)
                elif guid_re.search(s) and len(guidance) < 4:
                    seen.add(fp)
                    guidance.append(s)
                if len(quotes) >= 4 and len(guidance) >= 4:
                    break
            return {"date": fdate, "url": ex_url, "quotes": quotes, "guidance": guidance}
        except Exception as exc:
            logger.warning("8-K 2.02 parse failed for CIK %s: %s", cik, exc)
            return None

    with ThreadPoolExecutor(max_workers=2) as pool:
        parsed = [p for p in pool.map(_parse_release, idxs) if p and (p["quotes"] or p["guidance"])]
    if not parsed:
        return {"available": False}
    latest = parsed[0]
    prior = parsed[1] if len(parsed) > 1 else None
    return {
        "available": True,
        "latest_date": latest["date"],
        "latest_url": latest["url"],
        "latest_quotes": latest["quotes"],
        "latest_guidance": latest["guidance"],
        "prior_date": prior["date"] if prior else None,
        "prior_quotes": prior["quotes"] if prior else [],
        "prior_guidance": prior["guidance"] if prior else [],
    }


def fetch_sec_financials(ticker: str, force_refresh: bool = False) -> dict[str, Any] | None:
    sym = ticker.upper().strip()
    cache_key = f"sec_data_v5_{sym}"
    cache = get_cache()
    if not force_refresh:
        cached = cache.get(cache_key)
        if cached is not None:
            return cached if cached.get("available") else None

    cik = lookup_cik(sym)
    if not cik:
        cache.set(cache_key, {"available": False}, COMPANY_TTL)
        return None

    try:
        with httpx.Client(timeout=25.0, headers=_sec_headers()) as client:
            facts_resp = client.get(FACTS_URL.format(cik=cik))
            facts_resp.raise_for_status()
            facts_json = facts_resp.json()

            sub_resp = client.get(SUBMISSIONS_URL.format(cik=cik))
            sub_json = sub_resp.json() if sub_resp.status_code == 200 else {}
    except Exception as exc:
        logger.warning("SEC EDGAR fetch failed for %s (CIK %s): %s", sym, cik, exc)
        stale = cache.get(cache_key, allow_stale=True)
        return stale if (stale and stale.get("available")) else None

    us_gaap = facts_json.get("facts", {}).get("us-gaap", {})
    entity_name = facts_json.get("entityName") or sub_json.get("name") or sym
    sic_desc = sub_json.get("sicDescription")
    sic = sub_json.get("sic")

    recent = sub_json.get("filings", {}).get("recent", {})
    forms = recent.get("form", [])
    filing_dates = recent.get("filingDate", [])
    items_list = recent.get("items", [])

    earnings_8k_dates: list[str] = []
    recent_filings: list[dict[str, str]] = []
    for i in range(len(forms)):
        form = forms[i]
        fdate = filing_dates[i] if i < len(filing_dates) else ""
        items = items_list[i] if i < len(items_list) else []
        items_str = items if isinstance(items, str) else ",".join(str(x) for x in items)
        if form == "8-K" and "2.02" in items_str and fdate:
            earnings_8k_dates.append(fdate)
        if form in ("10-K", "10-Q", "8-K") and len(recent_filings) < 12:
            recent_filings.append({"form": form, "date": fdate, "items": items_str})

    # Core flow metrics
    revenue, rev_tag = _extract_flow_series(
        us_gaap,
        [
            "RevenueFromContractWithCustomerExcludingAssessedTax",
            "Revenues",
            "SalesRevenueNet",
            "RevenueFromContractWithCustomerIncludingAssessedTax",
            "InterestAndDividendIncomeOperating",
            "RevenuesNetOfInterestExpense",
        ],
    )
    cost_of_rev, _ = _extract_flow_series(
        us_gaap, ["CostOfRevenue", "CostOfGoodsAndServicesSold", "CostOfGoodsSold"]
    )
    gross_profit, gp_tag = _extract_flow_series(us_gaap, ["GrossProfit"])
    if not gross_profit and revenue:
        gross_profit = {d: revenue[d] - cost_of_rev[d] for d in revenue if d in cost_of_rev}
        gp_tag = "derived_rev_minus_cogs"

    rd_exp, _ = _extract_flow_series(us_gaap, ["ResearchAndDevelopmentExpense", "ResearchAndDevelopmentExpenseExcludingAcquiredInProcessCost"])
    sm_exp, _ = _extract_flow_series(us_gaap, ["SellingAndMarketingExpense", "SellingGeneralAndAdministrativeExpense"])
    op_income, _ = _extract_flow_series(us_gaap, ["OperatingIncomeLoss"])
    net_income, _ = _extract_flow_series(us_gaap, ["NetIncomeLoss", "ProfitLoss"])
    ocf, _ = _extract_flow_series(
        us_gaap, ["NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"]
    )
    capex, _ = _extract_flow_series(
        us_gaap,
        [
            "PaymentsToAcquirePropertyPlantAndEquipment",
            "PaymentsToAcquireProductiveAssets",
            "CapitalExpendituresIncurredButNotYetPaid",
        ],
    )
    sbc, _ = _extract_flow_series(us_gaap, ["ShareBasedCompensation", "AllocatedShareBasedCompensationExpense"])
    interest_income, int_inc_tag = _extract_flow_series(
        us_gaap,
        [
            "InvestmentIncomeNonoperating",
            "InvestmentIncomeInterest",
            "InterestIncomeOther",
            "InterestIncomeOperating",
            "InterestAndDividendIncomeOperating",
            "InterestAndFeeIncomeLoansAndLeases",
        ],
    )
    interest_expense, int_exp_tag = _extract_flow_series(
        us_gaap,
        ["InterestExpense", "InterestExpenseDebt", "InterestExpenseNonoperating"],
    )

    # Diluted EPS (USD/shares)
    eps_diluted, _ = _extract_flow_series(us_gaap, ["EarningsPerShareDiluted", "EarningsPerShareBasic"], unit="USD/shares")

    # D&A and Income Tax flows for EBITDA / ROIC
    da_exp, _ = _extract_flow_series(
        us_gaap,
        ["DepreciationDepletionAndAmortization", "DepreciationAndAmortization", "Depreciation"],
    )
    income_tax, _ = _extract_flow_series(us_gaap, ["IncomeTaxExpenseBenefit"])

    # Balance sheet / instant metrics
    total_assets, _ = _extract_instant_series(us_gaap, ["Assets"])
    curr_assets, _ = _extract_instant_series(us_gaap, ["AssetsCurrent"])
    curr_liab, _ = _extract_instant_series(us_gaap, ["LiabilitiesCurrent"])
    total_liab, _ = _extract_instant_series(us_gaap, ["Liabilities"])
    stockholders_equity, _ = _extract_instant_series(
        us_gaap,
        ["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"],
    )
    retained_earnings, _ = _extract_instant_series(us_gaap, ["RetainedEarningsAccumulatedDeficit"])
    accounts_receivable, _ = _extract_instant_series(
        us_gaap,
        ["AccountsReceivableNetCurrent", "ReceivablesNetCurrent", "AccountsReceivableNet"],
    )
    inventory, _ = _extract_instant_series(
        us_gaap,
        ["InventoryNet", "InventoryFinishedGoodsNetOfReserves", "InventoryGross"],
    )
    goodwill, _ = _extract_instant_series(us_gaap, ["Goodwill"])
    intangibles, _ = _extract_instant_series(us_gaap, ["IntangibleAssetsNetExcludingGoodwill"])
    lt_debt_nc, _ = _extract_instant_series(
        us_gaap,
        ["LongTermDebtNoncurrent", "ConvertibleDebtNoncurrent", "ConvertibleNotesPayable", "LongTermDebt"],
    )
    dei_facts = facts_json.get("facts", {}).get("dei", {})
    shares_out, _ = _extract_instant_series(us_gaap, ["CommonStockSharesOutstanding"], unit="shares")
    dei_shares, _ = _extract_instant_series(dei_facts, ["EntityCommonStockSharesOutstanding"], unit="shares")
    for d, v in dei_shares.items():
        if d not in shares_out:
            shares_out[d] = v
    shares_diluted = _extract_avg_shares_series(
        us_gaap,
        ["WeightedAverageNumberOfDilutedSharesOutstanding", "WeightedAverageNumberOfSharesOutstandingBasic"],
    )
    cash_pure, cash_tag = _extract_instant_series(us_gaap, ["CashAndCashEquivalentsAtCarryingValue"])
    cash_incl_st, cash_st_tag = _extract_instant_series(us_gaap, ["CashCashEquivalentsAndShortTermInvestments"])
    st_invest, st_tag = _extract_instant_series(
        us_gaap,
        [
            "AvailableForSaleSecuritiesDebtSecuritiesCurrent",
            "MarketableSecuritiesCurrent",
            "ShortTermInvestments",
            "MarketableSecurities",
            "AvailableForSaleSecuritiesCurrent",
        ],
    )
    cash_total: dict[str, float] = {}
    for d in set(cash_pure) | set(cash_incl_st) | set(st_invest):
        if d in cash_incl_st:
            cash_total[d] = cash_incl_st[d]
        elif d in cash_pure:
            cash_total[d] = cash_pure[d] + st_invest.get(d, 0.0)
        elif d in st_invest:
            cash_total[d] = st_invest[d]

    conv_debt, conv_tag = _extract_instant_pair(
        us_gaap,
        ["ConvertibleDebtCurrent", "ConvertibleNotesPayableCurrent"],
        ["ConvertibleDebtNoncurrent", "ConvertibleNotesPayable"],
    )
    lt_debt, lt_tag = _extract_instant_pair(
        us_gaap,
        ["LongTermDebtCurrent", "CommercialPaper"],
        ["LongTermDebtNoncurrent"],
    )
    if not lt_debt and not conv_debt:
        lt_debt, lt_tag = _extract_instant_pair(
            us_gaap,
            ["DebtCurrent", "ShortTermBorrowings"],
            ["LongTermDebt", "LongTermDebtAndCapitalLeaseObligations"],
        )
    total_debt = {d: conv_debt.get(d, 0.0) + lt_debt.get(d, 0.0) for d in set(conv_debt) | set(lt_debt)}

    deferred_rev, def_tag = _extract_instant_pair(
        us_gaap, ["ContractWithCustomerLiabilityCurrent"], ["ContractWithCustomerLiabilityNoncurrent"]
    )
    deferred_curr, _ = _extract_instant_series(us_gaap, ["ContractWithCustomerLiabilityCurrent"])
    if not deferred_rev:
        deferred_rev, def_tag = _extract_instant_pair(us_gaap, ["DeferredRevenueCurrent"], ["DeferredRevenueNoncurrent"])
        deferred_curr, _ = _extract_instant_series(us_gaap, ["DeferredRevenueCurrent"])
    if not deferred_rev:
        deferred_rev, def_tag = _extract_instant_series(us_gaap, ["ContractWithCustomerLiability", "DeferredRevenue"])
        deferred_curr = dict(deferred_rev)

    rpo, rpo_tag = _extract_instant_series(us_gaap, ["RevenueRemainingPerformanceObligation"])

    def _nearest_within(dmap: dict[str, float], target_date: str, max_days: int = 12) -> float | None:
        if target_date in dmap:
            return dmap[target_date]
        tdt = datetime.strptime(target_date, "%Y-%m-%d")
        best_val = None
        best_diff = max_days + 1
        for k, v in dmap.items():
            diff = abs((datetime.strptime(k, "%Y-%m-%d") - tdt).days)
            if diff < best_diff:
                best_diff = diff
                best_val = v
        return best_val

    canon_dates = sorted(d for d in revenue if d >= "2019-01-01")
    if len(canon_dates) < 4:
        canon_dates = sorted(d for d in (set(revenue) | set(cash_total) | set(deferred_rev)) if d >= "2019-01-01")

    quarters: list[dict[str, Any]] = []
    for d in canon_dates[-24:]:
        rev = revenue.get(d)
        gp = _nearest_within(gross_profit, d)
        cogs = _nearest_within(cost_of_rev, d)
        if cogs is None and rev is not None and gp is not None:
            cogs = rev - gp
        oi = _nearest_within(op_income, d)
        ni = _nearest_within(net_income, d)
        o_cf = _nearest_within(ocf, d)
        c_ex = _nearest_within(capex, d)
        fcf = (o_cf - abs(c_ex)) if (o_cf is not None and c_ex is not None) else (o_cf if o_cf is not None else None)
        cash_v = _nearest_within(cash_total, d)
        debt_v = _nearest_within(total_debt, d)
        assets_v = _nearest_within(total_assets, d)
        i_exp = _nearest_within(interest_expense, d)
        ca_v = _nearest_within(curr_assets, d)
        cl_v = _nearest_within(curr_liab, d)
        tl_v = _nearest_within(total_liab, d)
        eq_v = _nearest_within(stockholders_equity, d)
        if tl_v is None and assets_v is not None and eq_v is not None:
            tl_v = assets_v - eq_v
        sh_out_v = _nearest_within(shares_out, d)
        sh_dil_v = _nearest_within(shares_diluted, d)

        quarters.append(
            {
                "date": d,
                "revenue": rev,
                "cost_of_revenue": cogs,
                "gross_profit": gp,
                "rd_expense": _nearest_within(rd_exp, d),
                "sm_expense": _nearest_within(sm_exp, d),
                "operating_income": oi,
                "net_income": ni,
                "eps_diluted": _nearest_within(eps_diluted, d),
                "da": _nearest_within(da_exp, d),
                "income_tax": _nearest_within(income_tax, d),
                "ocf": o_cf,
                "capex": abs(c_ex) if c_ex is not None else None,
                "fcf": fcf,
                "sbc": _nearest_within(sbc, d),
                "interest_income": _nearest_within(interest_income, d),
                "interest_expense": abs(i_exp) if i_exp is not None else None,
                "total_assets": assets_v,
                "current_assets": ca_v,
                "current_liabilities": cl_v,
                "total_liabilities": tl_v,
                "stockholders_equity": eq_v,
                "retained_earnings": _nearest_within(retained_earnings, d),
                "accounts_receivable": _nearest_within(accounts_receivable, d),
                "inventory": _nearest_within(inventory, d),
                "goodwill": _nearest_within(goodwill, d),
                "intangibles": _nearest_within(intangibles, d),
                "lt_debt_noncurrent": _nearest_within(lt_debt_nc, d),
                "shares_outstanding": sh_out_v,
                "shares_diluted": sh_dil_v,
                "cash_and_st": cash_v,
                "total_debt": debt_v,
                "net_cash": (cash_v - debt_v) if (cash_v is not None and debt_v is not None) else cash_v,
                "deferred_revenue": _nearest_within(deferred_rev, d),
                "deferred_revenue_current": _nearest_within(deferred_curr, d),
                "rpo": _nearest_within(rpo, d),
            }
        )

    # Follow-the-Money YTD Cash Flow Sources & Uses (latest 10-Q/10-K reportDate)
    latest_q_end = quarters[-1]["date"] if quarters else None
    follow_money: dict[str, Any] = {"available": False}
    if latest_q_end:
        fm_vals = {
            "operating_cash_flow": _extract_latest_ytd_flow(us_gaap, ["NetCashProvidedByUsedInOperatingActivities"], latest_q_end),
            "investing_cash_flow": _extract_latest_ytd_flow(us_gaap, ["NetCashProvidedByUsedInInvestingActivities"], latest_q_end),
            "financing_cash_flow": _extract_latest_ytd_flow(us_gaap, ["NetCashProvidedByUsedInFinancingActivities"], latest_q_end),
            "capex": _extract_latest_ytd_flow(us_gaap, ["PaymentsToAcquirePropertyPlantAndEquipment"], latest_q_end),
            "acquisitions": _extract_latest_ytd_flow(us_gaap, ["PaymentsToAcquireBusinessesNetOfCashAcquired"], latest_q_end),
            "buybacks": _extract_latest_ytd_flow(us_gaap, ["PaymentsForRepurchaseOfCommonStock"], latest_q_end),
            "dividends": _extract_latest_ytd_flow(us_gaap, ["PaymentsOfDividends", "PaymentsOfDividendsCommonStock"], latest_q_end),
            "debt_issued": _extract_latest_ytd_flow(us_gaap, ["ProceedsFromIssuanceOfLongTermDebt", "ProceedsFromConvertibleDebt", "ProceedsFromIssuanceOfConvertibleDebt"], latest_q_end),
            "debt_repaid": _extract_latest_ytd_flow(us_gaap, ["RepaymentsOfLongTermDebt", "RepaymentsOfConvertibleDebt"], latest_q_end),
        }
        if any(v is not None for v in fm_vals.values()):
            follow_money = {"available": True, "period_end": latest_q_end, **{k: (abs(v) if k in ("capex", "acquisitions", "buybacks", "dividends", "debt_repaid") and v is not None else v) for k, v in fm_vals.items()}}

    # Point-in-time filing snapshots for look-ahead-free backtest
    pit_filings = _build_point_in_time_filings(us_gaap)

    # Fetch 10-Q/10-K verbatim excerpts, QoQ redline diff, 8-K 2.02 earnings releases & Form 4 insider trades
    excerpts = _extract_filing_excerpts(cik, recent) if forms else {"available": False}
    filing_diff = _extract_filing_diff(cik, recent) if forms else {"available": False}
    earnings_8k = _extract_earnings_8k_releases(cik, recent) if forms else {"available": False}
    insiders = _extract_insider_trading(cik, recent) if forms else {"available": False, "signal": "neutral", "transactions": []}

    result = sanitize_json(
        {
            "available": len(quarters) > 0,
            "cik": cik,
            "entity_name": entity_name,
            "sic": sic,
            "sic_description": sic_desc,
            "quarters": quarters,
            "point_in_time_filings": pit_filings,
            "follow_the_money": follow_money,
            "filing_excerpts": excerpts,
            "filing_diff": filing_diff,
            "earnings_8k_releases": earnings_8k,
            "insiders": insiders,
            "earnings_8k_dates": sorted(set(earnings_8k_dates), reverse=True)[:28],
            "recent_filings": recent_filings,
            "tags_used": {
                "revenue": rev_tag,
                "gross_profit": gp_tag,
                "cash": cash_st_tag or cash_tag or st_tag,
                "debt": " / ".join(x for x in (conv_tag, lt_tag) if x) or None,
                "interest_income": int_inc_tag,
                "interest_expense": int_exp_tag,
                "deferred_revenue": def_tag,
                "rpo": rpo_tag,
            },
        }
    )
    cache.set(cache_key, result, COMPANY_TTL)
    return result if result.get("available") else None
