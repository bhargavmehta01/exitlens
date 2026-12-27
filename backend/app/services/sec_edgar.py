from __future__ import annotations

import logging
import os
from datetime import datetime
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
        "Accept": "application/json",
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


def _extract_flow_series(us_gaap: dict[str, Any], tags: list[str]) -> tuple[dict[str, float], str | None]:
    """
    Extract standalone quarterly USD flow series from XBRL tags.
    Handles Q4 derivation as FY - (Q1 + Q2 + Q3) when standalone Q4 is absent.
    Merges across priority-ordered tags only for missing end-dates so higher-priority tags win.
    """
    quarterly: dict[str, tuple[str, float]] = {}  # end -> (filed, val)
    annual: dict[str, tuple[str, float]] = {}  # end -> (filed, val)
    used_tag: str | None = None

    for tag in tags:
        node = us_gaap.get(tag)
        if not node:
            continue
        usd_entries = node.get("units", {}).get("USD", [])
        if not usd_entries:
            continue
        found_for_tag = False
        for e in usd_entries:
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
        # Track tags that contributed; continue so tag transitions (e.g. InterestExpense -> InterestExpenseNonoperating) fill recent gaps

    q_out = {end: val for end, (_, val) in quarterly.items()}

    # Derive missing Q4 where FY end exists and exactly 3 prior quarters fall inside [FY-320d, FY-20d]
    for fy_end, (_, fy_val) in annual.items():
        if fy_end in q_out:
            continue
        fy_dt = datetime.strptime(fy_end, "%Y-%m-%d")
        # Skip if another quarter already sits within 20 days of FY end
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


def _extract_instant_series(us_gaap: dict[str, Any], tags: list[str]) -> tuple[dict[str, float], str | None]:
    """Extract balance-sheet / point-in-time USD series (no start date)."""
    best: dict[str, tuple[str, int, float]] = {}  # end -> (filed, form_rank, val)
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
        usd_entries = node.get("units", {}).get("USD", [])
        if not usd_entries:
            continue
        found = False
        for e in usd_entries:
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
        if len(best) >= 16:
            break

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


def fetch_sec_financials(ticker: str, force_refresh: bool = False) -> dict[str, Any] | None:
    sym = ticker.upper().strip()
    cache_key = f"sec_data_v1_{sym}"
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

    # Extract 8-K Item 2.02 earnings release dates & recent filings
    earnings_8k_dates: list[str] = []
    recent_filings: list[dict[str, str]] = []
    recent = sub_json.get("filings", {}).get("recent", {})
    forms = recent.get("form", [])
    filing_dates = recent.get("filingDate", [])
    items_list = recent.get("items", [])
    for i in range(len(forms)):
        form = forms[i]
        fdate = filing_dates[i] if i < len(filing_dates) else ""
        items = items_list[i] if i < len(items_list) else []
        if isinstance(items, str):
            items_str = items
        else:
            items_str = ",".join(str(x) for x in items)
        if form == "8-K" and "2.02" in items_str and fdate:
            earnings_8k_dates.append(fdate)
        if form in ("10-K", "10-Q", "8-K") and len(recent_filings) < 12:
            recent_filings.append({"form": form, "date": fdate, "items": items_str})

    # Flow metrics (quarterly standalone)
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
    gross_profit, gp_tag = _extract_flow_series(us_gaap, ["GrossProfit"])
    if not gross_profit and revenue:
        cost_rev, _ = _extract_flow_series(
            us_gaap, ["CostOfRevenue", "CostOfGoodsAndServicesSold", "CostOfGoodsSold"]
        )
        gross_profit = {d: revenue[d] - cost_rev[d] for d in revenue if d in cost_rev}
        gp_tag = "derived_rev_minus_cogs"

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
    sbc, _ = _extract_flow_series(
        us_gaap, ["ShareBasedCompensation", "AllocatedShareBasedCompensationExpense"]
    )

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
        [
            "InterestExpense",
            "InterestExpenseDebt",
            "InterestExpenseNonoperating",
        ],
    )

    # Balance sheet / point-in-time metrics
    cash_pure, cash_tag = _extract_instant_series(us_gaap, ["CashAndCashEquivalentsAtCarryingValue"])
    cash_incl_st, cash_st_tag = _extract_instant_series(
        us_gaap, ["CashCashEquivalentsAndShortTermInvestments"]
    )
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

    # Build total cash & short-term marketable securities without double-counting
    cash_total: dict[str, float] = {}
    all_cash_dates = set(cash_pure) | set(cash_incl_st) | set(st_invest)
    for d in all_cash_dates:
        if d in cash_incl_st:
            cash_total[d] = cash_incl_st[d]
        elif d in cash_pure:
            cash_total[d] = cash_pure[d] + st_invest.get(d, 0.0)
        elif d in st_invest:
            cash_total[d] = st_invest[d]

    # Debt: sum convertible + long-term (current + noncurrent) cleanly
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

    total_debt: dict[str, float] = {}
    debt_dates = set(conv_debt) | set(lt_debt)
    for d in debt_dates:
        total_debt[d] = conv_debt.get(d, 0.0) + lt_debt.get(d, 0.0)

    # Deferred Revenue ("unclaimed/unearned revenue")
    deferred_rev, def_tag = _extract_instant_pair(
        us_gaap,
        ["ContractWithCustomerLiabilityCurrent"],
        ["ContractWithCustomerLiabilityNoncurrent"],
    )
    deferred_curr, _ = _extract_instant_series(us_gaap, ["ContractWithCustomerLiabilityCurrent"])
    if not deferred_rev:
        deferred_rev, def_tag = _extract_instant_pair(
            us_gaap,
            ["DeferredRevenueCurrent"],
            ["DeferredRevenueNoncurrent"],
        )
        deferred_curr, _ = _extract_instant_series(us_gaap, ["DeferredRevenueCurrent"])
    if not deferred_rev:
        deferred_rev, def_tag = _extract_instant_series(
            us_gaap, ["ContractWithCustomerLiability", "DeferredRevenue"]
        )
        deferred_curr = dict(deferred_rev)

    rpo, rpo_tag = _extract_instant_series(us_gaap, ["RevenueRemainingPerformanceObligation"])

    # Normalize quarterly panel sorted chronologically (keep last 24 quarters)
    all_q_dates = sorted(set(revenue) | set(cash_total) | set(deferred_rev))
    all_q_dates = [d for d in all_q_dates if d >= "2019-01-01"]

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

    quarters: list[dict[str, Any]] = []
    # Keep canonical quarter dates anchored on revenue dates when available
    canon_dates = sorted(d for d in revenue if d >= "2019-01-01")
    if len(canon_dates) < 4:
        canon_dates = all_q_dates

    for d in canon_dates[-24:]:
        rev = revenue.get(d)
        gp = _nearest_within(gross_profit, d)
        oi = _nearest_within(op_income, d)
        ni = _nearest_within(net_income, d)
        o_cf = _nearest_within(ocf, d)
        c_ex = _nearest_within(capex, d)
        fcf = (o_cf - abs(c_ex)) if (o_cf is not None and c_ex is not None) else (o_cf if o_cf is not None else None)
        sbc_v = _nearest_within(sbc, d)
        i_inc = _nearest_within(interest_income, d)
        i_exp = _nearest_within(interest_expense, d)
        cash_v = _nearest_within(cash_total, d)
        debt_v = _nearest_within(total_debt, d)
        def_v = _nearest_within(deferred_rev, d)
        def_c = _nearest_within(deferred_curr, d)
        rpo_v = _nearest_within(rpo, d)

        # Normalize expense sign to positive magnitude
        i_exp_pos = abs(i_exp) if i_exp is not None else None

        quarters.append(
            {
                "date": d,
                "revenue": rev,
                "gross_profit": gp,
                "operating_income": oi,
                "net_income": ni,
                "ocf": o_cf,
                "capex": abs(c_ex) if c_ex is not None else None,
                "fcf": fcf,
                "sbc": sbc_v,
                "interest_income": i_inc,
                "interest_expense": i_exp_pos,
                "cash_and_st": cash_v,
                "total_debt": debt_v,
                "net_cash": (cash_v - debt_v) if (cash_v is not None and debt_v is not None) else cash_v,
                "deferred_revenue": def_v,
                "deferred_revenue_current": def_c,
                "rpo": rpo_v,
            }
        )

    result = sanitize_json(
        {
            "available": len(quarters) > 0,
            "cik": cik,
            "entity_name": entity_name,
            "sic": sic,
            "sic_description": sic_desc,
            "quarters": quarters,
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
