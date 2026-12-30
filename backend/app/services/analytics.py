from __future__ import annotations

import bisect
import math
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any

import numpy as np
import pandas as pd
from scipy import stats
from sklearn.ensemble import IsolationForest
from sklearn.preprocessing import StandardScaler

from app.models import sanitize_json
from app.services.backtest import run_point_in_time_backtest
from app.services.cache import get_cache
from app.services.liquidity import get_liquidity_bundle
from app.services.macro import get_macro_bundle
from app.services.market_data import fetch_peer_pulse, fetch_stock_market_data
from app.services.direction_30d import compute_30d_direction_probability
from app.services.ml_predictor import compute_conformal_price_target
from app.services.options_flow import fetch_options_flow
from app.services.politicians import fetch_politician_trades
from app.services.sec_edgar import fetch_sec_financials
from app.services.wsp_finbert import get_wsp_status, score_texts_active

ANALYSIS_TTL = 6 * 3600  # 6 hours (fast repeat loads)
PORTFOLIO_FAST_TTL = 6 * 3600  # 6 hours


def _pct(a: float | None, b: float | None) -> float | None:
    if a is None or b is None or b == 0:
        return None
    return round((a / b - 1.0) * 100.0, 2)


def _clamp(val: float, lo: float = 0.0, hi: float = 100.0) -> float:
    return max(lo, min(hi, val))


def _format_money(val: float | None) -> str:
    if val is None:
        return "N/A"
    sign = "-" if val < 0 else ""
    v = abs(val)
    if v >= 1e12:
        return f"{sign}${v / 1e12:.2f}T"
    if v >= 1e9:
        return f"{sign}${v / 1e9:.2f}B"
    if v >= 1e6:
        return f"{sign}${v / 1e6:.1f}M"
    return f"{sign}${v:,.0f}"


def _classify_archetype(info: dict[str, Any], latest_gm: float | None, has_deferred: bool) -> dict[str, Any]:
    ind = (info.get("industry") or "").lower()
    sec = (info.get("sector") or "").lower()
    summary = (info.get("summary") or "").lower()
    qtype = (info.get("quote_type") or "").upper()

    if qtype in ("ETF", "MUTUALFUND", "INDEX"):
        return {
            "archetype": "Exchange-Traded Fund (ETF)",
            "monetization": "Tracks a basket of underlying securities, commodities, or thematic indices for a low management fee.",
            "key_drivers": ["Underlying index / commodity price trend", "Expense ratio & tracking error", "Macro rate & liquidity flows"],
            "moat_pillars": ["Diversification across underlying holdings", "Deep secondary-market liquidity"],
            "moat_risks": ["Underlying sector/commodity drawdown", "Tracking drag or fee competition"],
        }
    if "reit" in ind or "real estate" in sec:
        if "mortgage" in ind:
            return {
                "archetype": "Mortgage REIT (mREIT)",
                "monetization": "Invests in agency/non-agency MBS, mortgage servicing rights (MSRs), and loans—earning net interest spread minus repo/hedging funding costs.",
                "key_drivers": ["Book value per share (BVPS)", "Net interest spread & repo funding costs", "MBS spreads & yield-curve slope", "Dividend coverage & leverage"],
                "moat_pillars": ["Scaled hedging & securitization platform", "Mortgage origination/servicing synergy", "Diversified funding & liquidity access"],
                "moat_risks": ["Interest-rate volatility (^MOVE) eroding BVPS", "Prepayment / extension risk", "Repo spread widening & dividend cuts"],
            }
        return {
            "archetype": "Equity REIT / Real Estate",
            "monetization": "Owns and leases income-producing properties, distributing most taxable income as dividends funded by FFO/AFFO.",
            "key_drivers": ["Funds From Operations (FFO/AFFO)", "Occupancy & same-store NOI growth", "Debt maturities & cap rates", "Interest-rate sensitivity"],
            "moat_pillars": ["Irreplaceable property locations & long leases", "Inflation-linked rent escalators"],
            "moat_risks": ["Higher refinancing costs", "Cap-rate expansion", "Tenant vacancy or sector oversupply"],
        }
    if "aerospace" in ind or "defense" in ind:
        return {
            "archetype": "Aerospace & Defense Prime",
            "monetization": "Designs, builds, and services commercial aircraft, defense platforms, and space systems under multi-year backlog & government contracts.",
            "key_drivers": ["Commercial & defense delivery cadence", "Multi-year funded backlog & book-to-bill", "Program margins & free cash flow", "Supply-chain & FAA/DoD certification execution"],
            "moat_pillars": ["Decades-long regulatory & safety certification barriers", "Global duopoly / oligopoly position & installed-base aftermarket", "Sovereign defense switching costs"],
            "moat_risks": ["Fixed-price contract cost overruns", "Regulatory grounding or quality delays", "Tier-1 supplier bottlenecks & labor costs"],
        }
    if "utilities" in sec or "power" in ind:
        return {
            "archetype": "Utility / Independent Power Producer",
            "monetization": "Generates, transmits, or sells electricity and capacity across regulated rate bases or wholesale power markets.",
            "key_drivers": ["Power & capacity auction pricing", "AI data-center & grid load growth", "Capital spending & balance-sheet leverage", "Regulatory returns & fuel costs"],
            "moat_pillars": ["Capital-intensive generation & transmission assets", "Nuclear/gas baseload scarcity & regional permits"],
            "moat_risks": ["Wholesale power price cyclicality", "Capex overruns & rate-case pushback", "Higher long-term borrowing costs"],
        }
    if "bank" in ind or ("credit services" in ind and "bank" in summary):
        return {
            "archetype": "Net Interest Financial",
            "monetization": "Earns net interest spread (loan & securities yields minus deposit/funding costs) plus fee income.",
            "key_drivers": ["Net interest margin (NIM)", "Loan & deposit growth", "Credit loss provisions", "Capital ratios & fee income"],
            "moat_pillars": ["Low-cost deposit franchise", "Regulatory & capital scale barrier", "Embedded corporate/institutional relationships"],
            "moat_risks": ["Rapid yield-curve inversions", "Credit cycle defaults", "Fintech deposit disintermediation"],
        }
    if "asset management" in ind or "capital markets" in ind or "insurance" in ind or "financial" in sec:
        return {
            "archetype": "Asset Manager / Financial Franchise",
            "monetization": "Earns management fees, performance fees, trading spreads, or underwriting premiums tied to AUM, market levels, and risk pricing.",
            "key_drivers": ["AUM & net client inflows", "Fee-rate stability & operating margin", "Market beta & credit cycle conditions", "Capital returns (buybacks/dividends)"],
            "moat_pillars": ["Sticky institutional distribution & brand trust", "Scale operating leverage & proprietary benchmarks"],
            "moat_risks": ["Passive fee compression", "Market drawdowns shrinking fee-earning AUM", "Redemption/credit-cycle stress"],
        }
    if "basic materials" in sec or any(k in ind for k in ("gold", "silver", "mining", "metals", "copper", "steel")):
        return {
            "archetype": "Materials / Mining Producer",
            "monetization": "Produces industrial or precious metals/chemicals whose cash flows track realized commodity prices and unit production costs.",
            "key_drivers": ["Realized commodity prices", "All-in sustaining cost (AISC)", "Production volumes & reserve life", "Capital discipline & balance sheet"],
            "moat_pillars": ["Low-cost, long-life ore bodies or chemical plants", "Permitting & logistics barriers"],
            "moat_risks": ["Commodity price swings", "Input/energy cost inflation", "Geopolitical/permitting risk"],
        }
    if "semiconductor" in ind:
        return {
            "archetype": "Semiconductor / Compute Cycle",
            "monetization": "Designs/sells chips, accelerators, or fabless platforms tied to data-center, AI, or device capex cycles.",
            "key_drivers": ["Hyperscaler & enterprise capex", "Gross margin & product mix", "Inventory cycle & lead times", "Supply/export policy"],
            "moat_pillars": ["Software/CUDA or IP ecosystem lock-in", "Process-node & R&D scale barrier", "High customer switching costs in design-wins"],
            "moat_risks": ["Customer custom-silicon (ASIC) in-housing", "Cyclical capex digestion", "Export restrictions & foundry concentration"],
        }
    if has_deferred and sec in ("technology", "communication services") and any(k in ind for k in ("software", "cloud", "information technology")):
        return {
            "archetype": "Recurring Cloud / SaaS Platform",
            "monetization": "Sells recurring subscriptions & usage-based services billed upfront (creating contracted order book / RPO) and recognized over contract life.",
            "key_drivers": ["Remaining performance obligations (RPO)", "Net dollar retention & expansion", "Procurement / hosting cost efficiency (COGS %)", "Enterprise IT security & network budgets"],
            "moat_pillars": ["High switching costs & multi-year RPO contracts", "Global edge/network effect & data flywheel", "Platform consolidation lowering customer TCO"],
            "moat_risks": ["Hyperscaler bundling (AWS/Azure/GCP)", "Price/procurement pressure from rivals", "Slowing enterprise seat/consumption expansion"],
        }
    if sec in ("technology", "communication services") and ("software" in ind or "internet" in ind or "interactive media" in ind):
        return {
            "archetype": "Digital Platform / Ecosystem",
            "monetization": "High-margin software, advertising, or marketplace ecosystem leveraging strong network effects and operating leverage.",
            "key_drivers": ["Active users / ARPU", "Ad or cloud demand elasticity", "Operating margin & buybacks", "AI monetization & capex"],
            "moat_pillars": ["Two-sided network effects & distribution", "Proprietary data & high switching costs", "Scale-driven R&D efficiency"],
            "moat_risks": ["AI search/interface disruption", "Regulatory/antitrust constraints", "Rising AI infrastructure capex"],
        }
    if "industrial" in sec:
        return {
            "archetype": "Industrial / Manufacturing Operator",
            "monetization": "Manufactures specialized equipment, infrastructure systems, or logistics services sold to commercial and government customers.",
            "key_drivers": ["Order backlog & book-to-bill", "Pricing vs. input/procurement costs", "Capacity utilization & margins", "Macro industrial capex cycle"],
            "moat_pillars": ["Installed-base aftermarket & service revenue", "Engineering scale & switching costs"],
            "moat_risks": ["Cyclical capex downturns", "Supply-chain & raw-material inflation", "Fixed-cost deleverage"],
        }
    if "retail" in ind or "consumer" in sec or "apparel" in ind or "restaurants" in ind or "leisure" in ind:
        return {
            "archetype": "Consumer / Retail Franchise",
            "monetization": "Drives unit volume, brand pricing power, and inventory turnover across consumer discretionary or staple spending.",
            "key_drivers": ["Same-store sales / volume", "Procurement & input cost inflation", "Inventory turnover", "Consumer real wage growth"],
            "moat_pillars": ["Brand equity & customer habit", "Purchasing/procurement scale advantage", "Distribution footprint"],
            "moat_risks": ["Input cost compression", "Private-label substitution", "Consumer discretionary slowdown"],
        }
    if "oil" in ind or "energy" in sec:
        return {
            "archetype": "Commodity / Energy Producer",
            "monetization": "Generates cash flows tied to realized commodity prices, production volumes, and disciplined capital allocation.",
            "key_drivers": ["Crude/gas prices", "Breakeven cost per barrel", "Capex discipline & dividends", "Global supply/demand balance"],
            "moat_pillars": ["Low-cost reserve acreage", "Integrated refining/logistics infrastructure", "Scale capital discipline"],
            "moat_risks": ["Commodity price volatility", "Reserve depletion & capex inflation", "Energy transition policy"],
        }
    if "health" in sec or "drug" in ind or "biotech" in ind or "medical" in ind:
        return {
            "archetype": "Healthcare / Life Sciences",
            "monetization": "Patented therapeutics, devices, or managed care services with relatively inelastic demand and long R&D cycles.",
            "key_drivers": ["Pipeline approvals & exclusivity", "Volume & reimbursement pricing", "Operating margin stability", "Regulatory/policy shifts"],
            "moat_pillars": ["Patent protection & clinical data barriers", "Physician workflow switching costs", "FDA regulatory moat"],
            "moat_risks": ["Patent cliff expiration", "Reimbursement/pricing regulation", "Clinical trial setbacks"],
        }
    if (latest_gm or 0) >= 60:
        return {
            "archetype": "High-Margin Asset-Light Compounder",
            "monetization": "Generates high gross margins with strong cash conversion and pricing power.",
            "key_drivers": ["Revenue durability", "COGS & margin expansion", "Free cash flow conversion", "Valuation multiple sensitivity"],
            "moat_pillars": ["Pricing power evidenced by high gross margin", "Brand / intellectual property protection", "Capital-light compounding"],
            "moat_risks": ["New low-cost entrants", "Demand cyclicality", "Multiple compression"],
        }
    return {
        "archetype": "Diversified Operating Business",
        "monetization": "Generates revenue through goods or services sold across commercial or consumer end-markets.",
        "key_drivers": ["Top-line volume & pricing", "Procurement & COGS discipline", "Operating leverage", "Free cash flow generation"],
        "moat_pillars": ["Established distribution & customer base", "Operating scale"],
        "moat_risks": ["Competitive margin pressure", "Input cost volatility", "Macro demand slowdown"],
    }


def _extract_plain_english_summary(summary: str, max_sentences: int = 3) -> str:
    if not summary:
        return "Business description unavailable for this ticker."
    parts = [s.strip() for s in summary.replace("\n", " ").split(". ") if s.strip()]
    picked = parts[:max_sentences]
    text = ". ".join(picked)
    if text and not text.endswith("."):
        text += "."
    return text


def _build_quarters_and_business_model(
    info: dict[str, Any],
    sec: dict[str, Any] | None,
    yf_quarters: list[dict[str, Any]],
    macro_monthly: list[dict[str, Any]],
    peer_pulse: dict[str, Any],
) -> dict[str, Any]:
    quarters = (sec.get("quarters") if sec and sec.get("quarters") else yf_quarters) or []
    source = "SEC EDGAR (XBRL)" if (sec and sec.get("quarters")) else "Yahoo Finance"
    effr_by_month = {m["month"]: m.get("effr") for m in macro_monthly}

    def _find_yoy_val(q_date: str, key: str) -> float | None:
        dt = datetime.strptime(q_date, "%Y-%m-%d")
        best = None
        best_diff = 25
        for q in quarters:
            v = q.get(key)
            if v is None:
                continue
            qdt = datetime.strptime(q["date"], "%Y-%m-%d")
            diff = abs((dt - qdt).days - 365)
            if diff < best_diff:
                best_diff = diff
                best = v
        return best

    enriched_q = []
    for q in quarters:
        rev = q.get("revenue")
        gp = q.get("gross_profit")
        cogs = q.get("cost_of_revenue")
        if cogs is None and rev is not None and gp is not None:
            cogs = rev - gp
        oi = q.get("operating_income")
        fcf = q.get("fcf")
        sbc = q.get("sbc")
        rd = q.get("rd_expense")
        sm = q.get("sm_expense")
        prev_rev = _find_yoy_val(q["date"], "revenue")
        i_inc = q.get("interest_income")
        i_exp = q.get("interest_expense")
        net_int = ((i_inc or 0.0) - (i_exp or 0.0)) if (i_inc is not None or i_exp is not None) else None

        enriched_q.append(
            {
                **q,
                "label": f"{q['date'][:4]} Q{((int(q['date'][5:7]) - 1) // 3) + 1}",
                "gross_margin_pct": round(gp / rev * 100.0, 1) if (gp is not None and rev and rev > 0) else None,
                "cogs_pct_rev": round(cogs / rev * 100.0, 1) if (cogs is not None and rev and rev > 0) else None,
                "rd_pct_rev": round(rd / rev * 100.0, 1) if (rd is not None and rev and rev > 0) else None,
                "sm_pct_rev": round(sm / rev * 100.0, 1) if (sm is not None and rev and rev > 0) else None,
                "op_margin_pct": round(oi / rev * 100.0, 1) if (oi is not None and rev and rev > 0) else None,
                "fcf_margin_pct": round(fcf / rev * 100.0, 1) if (fcf is not None and rev and rev > 0) else None,
                "sbc_pct_rev": round(sbc / rev * 100.0, 1) if (sbc is not None and rev and rev > 0) else None,
                "rev_yoy_pct": _pct(rev, prev_rev) if (rev is not None and prev_rev is not None and prev_rev > 0) else None,
                "net_interest": net_int,
                "effr": effr_by_month.get(q["date"][:7]),
            }
        )

    last4 = enriched_q[-4:] if len(enriched_q) >= 4 else enriched_q

    def _ttm(field: str) -> float | None:
        vals = [q[field] for q in last4 if q.get(field) is not None]
        if not vals:
            return None
        return float(sum(vals)) * (4.0 / len(vals)) if len(vals) < 4 else float(sum(vals))

    ttm_rev = _ttm("revenue")
    ttm_gp = _ttm("gross_profit")
    ttm_cogs = _ttm("cost_of_revenue")
    ttm_rd = _ttm("rd_expense")
    ttm_sm = _ttm("sm_expense")
    ttm_oi = _ttm("operating_income")
    ttm_fcf = _ttm("fcf")
    ttm_sbc = _ttm("sbc")
    ttm_int_inc = _ttm("interest_income")
    ttm_int_exp = _ttm("interest_expense")

    def _latest_q_val(field: str) -> float | None:
        for q in reversed(enriched_q):
            if q.get(field) is not None:
                return float(q[field])
        return None

    latest_cash = _latest_q_val("cash_and_st")
    if latest_cash is None:
        latest_cash = info.get("total_cash")
    latest_debt = _latest_q_val("total_debt")
    if latest_debt is None:
        latest_debt = info.get("total_debt")
    latest_assets = _latest_q_val("total_assets")
    net_cash = (latest_cash - (latest_debt or 0.0)) if latest_cash is not None else None

    # Quant Feedback #1: Cash < 10% of Total Assets Materiality Gate
    cash_pct_of_assets = (
        round((latest_cash / latest_assets) * 100.0, 1)
        if (latest_cash is not None and latest_assets and latest_assets > 0)
        else None
    )
    cash_is_material = bool(cash_pct_of_assets is not None and cash_pct_of_assets >= 10.0)
    if cash_pct_of_assets is None:
        cash_materiality_note = "Total assets unavailable — treat treasury cash strictly as secondary to the core business."
    elif cash_is_material:
        cash_materiality_note = (
            f"Cash & short-term securities are {cash_pct_of_assets:.1f}% of total assets (≥10% threshold). "
            "Included only as a secondary treasury factor — core business execution & moat remain primary."
        )
    else:
        cash_materiality_note = (
            f"Cash & short-term investments are {cash_pct_of_assets:.1f}% of total assets (<10% threshold). "
            "Per quant discipline, treasury cash is treated as non-core and excluded from thesis weighting."
        )

    gross_margin = (ttm_gp / ttm_rev * 100.0) if (ttm_gp is not None and ttm_rev and ttm_rev > 0) else (
        info.get("gross_margin") * 100.0 if info.get("gross_margin") is not None else None
    )
    cogs_pct = (
        round(ttm_cogs / ttm_rev * 100.0, 1)
        if (ttm_cogs is not None and ttm_rev and ttm_rev > 0)
        else (round(100.0 - gross_margin, 1) if gross_margin is not None else None)
    )
    rd_pct = round(ttm_rd / ttm_rev * 100.0, 1) if (ttm_rd is not None and ttm_rev and ttm_rev > 0) else None
    sm_pct = round(ttm_sm / ttm_rev * 100.0, 1) if (ttm_sm is not None and ttm_rev and ttm_rev > 0) else None
    op_margin = (ttm_oi / ttm_rev * 100.0) if (ttm_oi is not None and ttm_rev and ttm_rev > 0) else (
        info.get("operating_margin") * 100.0 if info.get("operating_margin") is not None else None
    )
    fcf_margin = (ttm_fcf / ttm_rev * 100.0) if (ttm_fcf is not None and ttm_rev and ttm_rev > 0) else (
        (info["free_cashflow"] / ttm_rev * 100.0) if (info.get("free_cashflow") and ttm_rev and ttm_rev > 0) else None
    )
    sbc_pct = (ttm_sbc / ttm_rev * 100.0) if (ttm_sbc is not None and ttm_rev and ttm_rev > 0) else None

    latest_rev_yoy = next((q["rev_yoy_pct"] for q in reversed(enriched_q) if q.get("rev_yoy_pct") is not None), None)
    if latest_rev_yoy is None and info.get("revenue_growth") is not None:
        latest_rev_yoy = round(info["revenue_growth"] * 100.0, 1)

    rule_of_40 = round(latest_rev_yoy + fcf_margin, 1) if (latest_rev_yoy is not None and fcf_margin is not None) else None

    # Competitive Cost / Procurement & Margin Spread vs Peers
    peers = peer_pulse.get("peers", [])
    peer_gms = [p["gross_margin_pct"] for p in peers if p.get("gross_margin_pct") is not None]
    peer_cogs = [p["cogs_pct_rev"] for p in peers if p.get("cogs_pct_rev") is not None]
    peer_ops = [p["op_margin_pct"] for p in peers if p.get("op_margin_pct") is not None]
    peer_revs = [p["revenue_growth_pct"] for p in peers if p.get("revenue_growth_pct") is not None]
    peer_fpes = sorted([p["forward_pe"] for p in peers if p.get("forward_pe") and p["forward_pe"] > 0])

    peer_med_gm = round(float(np.median(peer_gms)), 1) if peer_gms else None
    peer_med_cogs = round(float(np.median(peer_cogs)), 1) if peer_cogs else None
    peer_med_op = round(float(np.median(peer_ops)), 1) if peer_ops else None
    peer_med_rev_g = round(float(np.median(peer_revs)), 1) if peer_revs else None
    peer_med_fpe = round(float(np.median(peer_fpes)), 1) if peer_fpes else None
    peer_fpe_p25 = round(float(np.percentile(peer_fpes, 25)), 1) if len(peer_fpes) >= 3 else None
    peer_fpe_p75 = round(float(np.percentile(peer_fpes, 75)), 1) if len(peer_fpes) >= 3 else None

    fwd_pe = info.get("forward_pe")
    fpe_vs_peer_ratio = (
        round(fwd_pe / peer_med_fpe, 2) if (fwd_pe and peer_med_fpe and peer_med_fpe > 0 and len(peer_fpes) >= 3) else None
    )
    # Exitwise rule: Forward P/E > 1.5x median of >=3 profitable peers adds a valuation warning
    peer_pe_premium_flag = bool(fpe_vs_peer_ratio is not None and fpe_vs_peer_ratio > 1.5)

    cogs_spread = round(cogs_pct - peer_med_cogs, 1) if (cogs_pct is not None and peer_med_cogs is not None) else None
    gm_spread = round(gross_margin - peer_med_gm, 1) if (gross_margin is not None and peer_med_gm is not None) else None
    op_spread = round(op_margin - peer_med_op, 1) if (op_margin is not None and peer_med_op is not None) else None
    rev_spread = round(latest_rev_yoy - peer_med_rev_g, 1) if (latest_rev_yoy is not None and peer_med_rev_g is not None) else None

    # Gross margin trend (latest quarter vs 4 quarters ago)
    gm_vals = [q for q in enriched_q if q.get("gross_margin_pct") is not None]
    gm_delta_yoy = None
    if len(gm_vals) >= 5:
        gm_delta_yoy = round(gm_vals[-1]["gross_margin_pct"] - gm_vals[-5]["gross_margin_pct"], 1)

    if cogs_spread is not None and cogs_spread <= -3.0:
        cost_verdict = "advantage"
        cost_summary = f"Procurement / COGS efficiency edge: {cogs_pct:.1f}% of revenue vs {peer_med_cogs:.1f}% peer median ({cogs_spread:+.1f} pp lower cost burden)."
    elif cogs_spread is not None and cogs_spread >= 3.0:
        cost_verdict = "disadvantage"
        cost_summary = f"Higher cost of revenue vs peers: {cogs_pct:.1f}% of revenue vs {peer_med_cogs:.1f}% peer median ({cogs_spread:+.1f} pp heavier cost structure)."
    else:
        cost_verdict = "inline"
        cost_summary = f"COGS efficiency ({cogs_pct if cogs_pct is not None else '—'}%) is broadly in line with peer median ({peer_med_cogs if peer_med_cogs is not None else '—'}%)."

    # Cash-flow rate mechanics (now clearly marked secondary & gated by 10% asset rule)
    cash_vals_4 = [q["cash_and_st"] for q in last4 if q.get("cash_and_st") is not None]
    debt_vals_4 = [q["total_debt"] for q in last4 if q.get("total_debt") is not None]
    avg_cash = sum(cash_vals_4) / len(cash_vals_4) if cash_vals_4 else latest_cash
    avg_debt = sum(debt_vals_4) / len(debt_vals_4) if debt_vals_4 else latest_debt

    implied_cash_yield = (
        round((ttm_int_inc / avg_cash) * 100.0, 2) if (ttm_int_inc is not None and avg_cash and avg_cash > 1e7) else None
    )
    implied_debt_cost = (
        round((ttm_int_exp / avg_debt) * 100.0, 2) if (ttm_int_exp is not None and avg_debt and avg_debt > 1e7) else None
    )

    low_rate_inc = [q["interest_income"] for q in enriched_q if q["date"][:4] in ("2020", "2021") and q.get("interest_income") is not None]
    high_rate_inc = [q["interest_income"] for q in enriched_q if q["date"][:4] >= "2023" and q.get("interest_income") is not None]
    low_rate_avg_q_inc = sum(low_rate_inc) / len(low_rate_inc) if low_rate_inc else None
    high_rate_avg_q_inc = sum(high_rate_inc) / len(high_rate_inc) if high_rate_inc else None
    ttm_net_interest = ((ttm_int_inc or 0.0) - (ttm_int_exp or 0.0)) if (ttm_int_inc is not None or ttm_int_exp is not None) else None

    est_100bps_impact = round((latest_cash or 0.0) * 0.01, 0) if (latest_cash is not None and cash_is_material) else None
    if est_100bps_impact is not None and latest_debt and latest_debt > (latest_cash or 0.0) * 1.5 and implied_debt_cost and implied_debt_cost >= 4.0:
        est_100bps_impact = round(((latest_cash or 0.0) - latest_debt * 0.25) * 0.01, 0)

    is_bank = "bank" in (info.get("industry") or "").lower()
    if is_bank:
        rate_effect = "mixed_nim"
        rate_label = "NIM Spread Sensitive (Bank)"
        rate_headline = "Banks earn wider asset spreads as rates rise, offset by rising deposit costs & credit risk."
        rate_explanation = (
            f"As a bank, {info.get('shortName') or info.get('longName')}'s core business IS interest spread (NIM), not a non-core treasury cash pile."
        )
    elif not cash_is_material and cash_pct_of_assets is not None:
        rate_effect = "non_core_immaterial"
        rate_label = "Non-Core Treasury (<10% of Assets)"
        rate_headline = f"Cash is only {cash_pct_of_assets:.1f}% of assets — keep focus on the core business."
        rate_explanation = (
            f"Because cash & short-term investments ({_format_money(latest_cash)}) are under 10% of total assets ({_format_money(latest_assets)}), "
            "short-term treasury yields do not materially drive the investment thesis. Evaluate this stock on core revenue growth, order book, and procurement costs instead."
        )
    elif (net_cash is not None and net_cash > 0 and (ttm_net_interest is None or ttm_net_interest > 0)) and (
        (ttm_int_inc or 0.0) >= (ttm_int_exp or 0.0) * 1.15
    ):
        rate_effect = "tailwind"
        rate_label = "Secondary Treasury Tailwind"
        inc_str = _format_money(ttm_int_inc) if ttm_int_inc is not None else "interest income"
        exp_str = _format_money(ttm_int_exp) if ttm_int_exp is not None else "$0"
        yield_str = f" (~{implied_cash_yield:.2f}% yield)" if implied_cash_yield is not None else ""
        debt_str = f" vs ~{implied_debt_cost:.2f}% debt cost" if implied_debt_cost is not None else ""
        rate_headline = f"Net cash of {_format_money(net_cash)} ({cash_pct_of_assets or 0:.1f}% of assets) adds a secondary interest cushion."
        rate_explanation = (
            f"TTM interest/investment income is {inc_str}{yield_str} vs {exp_str}{debt_str} interest expense (net {_format_money(ttm_net_interest)}). "
            "Note: Treat this strictly as a balance-sheet bonus, NOT the core thesis — durable moat, order book, and cost efficiency drive long-term returns."
        )
    elif (net_cash is not None and net_cash < 0) and ((ttm_int_exp or 0.0) > (ttm_int_inc or 0.0) * 1.5):
        rate_effect = "headwind"
        rate_label = "Rate-Hike Cash-Flow Headwind"
        rate_headline = f"Net debt of {_format_money(abs(net_cash))} means higher rates lift refinancing costs."
        rate_explanation = (
            f"With {_format_money(latest_debt)} in debt vs {_format_money(latest_cash)} in cash, TTM interest expense ({_format_money(ttm_int_exp)}) exceeds interest income ({_format_money(ttm_int_inc)})."
        )
    else:
        rate_effect = "neutral"
        rate_label = "Balanced Treasury Exposure"
        rate_headline = "Cash interest income and debt service costs are roughly balanced."
        rate_explanation = (
            f"Cash & marketable securities ({_format_money(latest_cash)}) vs debt ({_format_money(latest_debt)}) leave TTM net interest at {_format_money(ttm_net_interest)}."
        )

    ev_rev = info.get("ev_to_revenue")
    valuation_tension = None
    if (ev_rev and ev_rev >= 12) or (fwd_pe and fwd_pe >= 40):
        valuation_tension = "High-multiple stock: Valuation multiples remain highly sensitive to sharp 10Y yield spikes regardless of treasury cash yield."

    has_deferred = any((q.get("deferred_revenue") or 0) > 0 for q in enriched_q[-4:])
    arch = _classify_archetype(info, gross_margin, has_deferred)

    return {
        "source": source,
        "sic_description": sec.get("sic_description") if sec else None,
        "archetype": arch["archetype"],
        "monetization": arch["monetization"],
        "key_drivers": arch["key_drivers"],
        "moat_pillars": arch["moat_pillars"],
        "moat_risks": arch["moat_risks"],
        "plain_english_summary": _extract_plain_english_summary(info.get("summary", ""), 4),
        "unit_economics": {
            "ttm_revenue": ttm_rev,
            "ttm_gross_profit": ttm_gp,
            "ttm_operating_income": ttm_oi,
            "ttm_fcf": ttm_fcf or info.get("free_cashflow"),
            "revenue_growth_yoy_pct": latest_rev_yoy,
            "gross_margin_pct": round(gross_margin, 1) if gross_margin is not None else None,
            "gross_margin_delta_yoy_pp": gm_delta_yoy,
            "cogs_pct_rev": cogs_pct,
            "rd_pct_rev": rd_pct,
            "sm_pct_rev": sm_pct,
            "operating_margin_pct": round(op_margin, 1) if op_margin is not None else None,
            "fcf_margin_pct": round(fcf_margin, 1) if fcf_margin is not None else None,
            "sbc_pct_rev": round(sbc_pct, 1) if sbc_pct is not None else None,
            "rule_of_40": rule_of_40,
            "cash_to_debt_ratio": round(latest_cash / latest_debt, 2) if (latest_cash is not None and latest_debt and latest_debt > 0) else None,
        },
        "competitive_moat": {
            "cost_verdict": cost_verdict,
            "cost_summary": cost_summary,
            "company_cogs_pct": cogs_pct,
            "peer_median_cogs_pct": peer_med_cogs,
            "cogs_spread_pp": cogs_spread,
            "company_gross_margin_pct": round(gross_margin, 1) if gross_margin is not None else None,
            "peer_median_gross_margin_pct": peer_med_gm,
            "gm_spread_pp": gm_spread,
            "company_op_margin_pct": round(op_margin, 1) if op_margin is not None else None,
            "peer_median_op_margin_pct": peer_med_op,
            "op_spread_pp": op_spread,
            "company_rev_growth_pct": latest_rev_yoy,
            "peer_median_rev_growth_pct": peer_med_rev_g,
            "rev_growth_spread_pp": rev_spread,
            "company_forward_pe": round(fwd_pe, 1) if fwd_pe else None,
            "peer_median_forward_pe": peer_med_fpe,
            "peer_fpe_p25": peer_fpe_p25,
            "peer_fpe_p75": peer_fpe_p75,
            "fpe_vs_peer_ratio": fpe_vs_peer_ratio,
            "peer_pe_premium_flag": peer_pe_premium_flag,
        },
        "rate_cashflow_mechanics": {
            "rate_cashflow_effect": rate_effect,
            "cash_is_material": cash_is_material,
            "cash_pct_of_assets": cash_pct_of_assets,
            "total_assets": latest_assets,
            "materiality_note": cash_materiality_note,
            "label": rate_label,
            "headline": rate_headline,
            "explanation": rate_explanation,
            "valuation_tension": valuation_tension,
            "cash_and_st": latest_cash,
            "total_debt": latest_debt,
            "net_cash": net_cash,
            "ttm_interest_income": ttm_int_inc,
            "ttm_interest_expense": ttm_int_exp,
            "ttm_net_interest": ttm_net_interest,
            "implied_cash_yield_pct": implied_cash_yield,
            "implied_debt_cost_pct": implied_debt_cost,
            "est_100bps_annual_impact": est_100bps_impact,
            "low_rate_avg_q_int_income": low_rate_avg_q_inc,
            "high_rate_avg_q_int_income": high_rate_avg_q_inc,
        },
        "follow_the_money": sec.get("follow_the_money", {"available": False}) if sec else {"available": False},
        "filing_excerpts": sec.get("filing_excerpts", {"available": False}) if sec else {"available": False},
        "filing_diff": sec.get("filing_diff", {"available": False}) if sec else {"available": False},
        "quarterly_history": enriched_q[-16:],
        "tags_used": sec.get("tags_used") if sec else None,
        "recent_filings": sec.get("recent_filings", [])[:8] if sec else [],
        "all_quarters": enriched_q,
    }


def _detect_ml_anomalies(prices: list[dict[str, Any]]) -> dict[str, Any]:
    """IsolationForest price/volume/volatility anomaly detector inspired by tradytics/surpriver."""
    if len(prices) < 80:
        return {"available": False, "recent_count_30d": 0, "anomalies": []}
    df = pd.DataFrame(prices).copy()
    df["date"] = df["date"].astype(str)
    close = df["close"].astype(float)
    high = df["high"].fillna(close).astype(float)
    low = df["low"].fillna(close).astype(float)
    vol = df["volume"].fillna(0).astype(float)

    df["ret_1d"] = close.pct_change() * 100.0
    df["ret_5d"] = close.pct_change(5) * 100.0
    vol_mean20 = vol.rolling(20).mean()
    vol_std20 = vol.rolling(20).std().replace(0, np.nan)
    df["vol_zscore"] = (vol - vol_mean20) / vol_std20
    df["range_pct"] = ((high - low) / close.replace(0, np.nan)) * 100.0
    df["vol_ratio"] = vol.rolling(5).mean() / vol.rolling(60).mean().replace(0, np.nan)

    feat_cols = ["ret_1d", "ret_5d", "vol_zscore", "range_pct", "vol_ratio"]
    sub = df.dropna(subset=feat_cols).copy()
    if len(sub) < 60:
        return {"available": False, "recent_count_30d": 0, "anomalies": []}

    try:
        X = StandardScaler().fit_transform(sub[feat_cols].to_numpy(dtype=float))
        iso = IsolationForest(n_estimators=120, contamination=0.025, random_state=42)
        preds = iso.fit_predict(X)
        scores = iso.decision_function(X)
        sub["is_anom"] = preds == -1
        sub["score"] = scores
    except Exception:
        return {"available": False, "recent_count_30d": 0, "anomalies": []}

    anom_rows = sub[sub["is_anom"]].sort_values("date", ascending=False)
    cutoff_30 = df["date"].iloc[-31] if len(df) > 31 else df["date"].iloc[0]

    anomalies = []
    for _, r in anom_rows.head(16).iterrows():
        ret1 = float(r["ret_1d"])
        vz = float(r["vol_zscore"])
        if ret1 >= 2.0 and vz >= 1.0:
            kind = "accumulation"
        elif ret1 <= -2.0 and vz >= 1.0:
            kind = "distribution"
        else:
            kind = "volatility_shock"
        anomalies.append(
            {
                "date": str(r["date"]),
                "close": round(float(r["close"]), 2),
                "ret_1d_pct": round(ret1, 2),
                "vol_zscore": round(vz, 2),
                "range_pct": round(float(r["range_pct"]), 2),
                "kind": kind,
                "score": round(float(r["score"]), 3),
            }
        )

    recent_30 = [a for a in anomalies if a["date"] >= cutoff_30]
    return {
        "available": True,
        "method": "Isolation Forest (ret_1d, ret_5d, volume z-score, intraday range, 5d/60d volume ratio)",
        "recent_count_30d": len(recent_30),
        "latest_kind": anomalies[0]["kind"] if anomalies else None,
        "anomalies": anomalies,
    }


def _compute_technicals_risk_and_seasonality(
    prices: list[dict[str, Any]],
    macro: dict[str, Any],
) -> tuple[dict[str, Any], dict[str, Any], list[dict[str, Any]]]:
    df = pd.DataFrame(prices)
    df["date"] = pd.to_datetime(df["date"])
    df = df.sort_values("date").reset_index(drop=True)
    closes = df["close"].astype(float)
    highs = df["high"].fillna(closes).astype(float)
    lows = df["low"].fillna(closes).astype(float)
    vols = df["volume"].fillna(0).astype(float)

    df["sma50"] = closes.rolling(50).mean()
    df["sma200"] = closes.rolling(200).mean()

    # RSI-14
    delta = closes.diff()
    gain = delta.clip(lower=0).ewm(alpha=1 / 14, min_periods=14, adjust=False).mean()
    loss = (-delta.clip(upper=0)).ewm(alpha=1 / 14, min_periods=14, adjust=False).mean()
    rsi = 100.0 - (100.0 / (1.0 + gain / loss.replace(0, np.nan)))

    # ATR-14 & Trailing Stops (Conservative 1.5x, Balanced 2.5x, Aggressive 3.5x)
    prev_close_s = closes.shift(1)
    tr = pd.concat([highs - lows, (highs - prev_close_s).abs(), (lows - prev_close_s).abs()], axis=1).max(axis=1)
    df["atr14"] = tr.rolling(14).mean()
    high_20_roll = closes.rolling(20).max()
    df["atr_stop_bal"] = high_20_roll - 2.5 * df["atr14"]

    # MACD (12, 26, 9) & Bollinger %B (20, 2)
    ema12 = closes.ewm(span=12, adjust=False).mean()
    ema26 = closes.ewm(span=26, adjust=False).mean()
    macd_line = ema12 - ema26
    macd_sig = macd_line.ewm(span=9, adjust=False).mean()
    macd_hist = macd_line - macd_sig

    bb_mid = closes.rolling(20).mean()
    bb_std = closes.rolling(20).std()
    bb_pct_b = (closes - (bb_mid - 2 * bb_std)) / (4 * bb_std).replace(0, np.nan)

    # OBV 20D trend
    obv = (np.sign(closes.diff().fillna(0)) * vols).cumsum()
    obv_slope_20d = float(obv.iloc[-1] - obv.iloc[-21]) if len(obv) > 21 else 0.0

    last_close = float(closes.iloc[-1])
    prev_close = float(closes.iloc[-2]) if len(closes) >= 2 else last_close
    sma50 = float(df["sma50"].iloc[-1]) if pd.notna(df["sma50"].iloc[-1]) else None
    sma200 = float(df["sma200"].iloc[-1]) if pd.notna(df["sma200"].iloc[-1]) else None
    rsi14 = float(rsi.iloc[-1]) if pd.notna(rsi.iloc[-1]) else None
    atr14 = float(df["atr14"].iloc[-1]) if pd.notna(df["atr14"].iloc[-1]) else None
    h20 = float(high_20_roll.iloc[-1]) if pd.notna(high_20_roll.iloc[-1]) else last_close

    def _trailing_ret(days: int) -> float | None:
        return round((last_close / float(closes.iloc[-1 - days]) - 1.0) * 100.0, 2) if len(closes) > days else None

    lookback_1y = closes.iloc[-252:] if len(closes) >= 252 else closes
    high_52w = float(lookback_1y.max())
    low_52w = float(lookback_1y.min())

    dd_1y = ((lookback_1y / lookback_1y.cummax()) - 1.0) * 100.0
    dd_5y = ((closes / closes.cummax()) - 1.0) * 100.0
    max_dd_1y = float(dd_1y.min())
    max_dd_5y = float(dd_5y.min())

    # 10th-percentile empirical downside stress (Exitwise concept!)
    def _stress_pct(horizon: int) -> float | None:
        if len(closes) < horizon + 60:
            return None
        rets = (closes.shift(-horizon) / closes - 1.0).dropna() * 100.0
        p10 = float(np.percentile(rets, 10))
        return round(max(0.0, -p10), 1)

    stress_5d = _stress_pct(5)
    stress_20d = _stress_pct(20)
    stress_60d = _stress_pct(60)

    # QuantStats-style risk profile (using current 3M T-bill as risk-free rate)
    rf_pct = float(macro.get("snapshot", {}).get("us3m") or 4.0)
    rf_daily = rf_pct / 100.0 / 252.0
    daily_ret = closes.pct_change().dropna()
    ann_ret = float(((closes.iloc[-1] / closes.iloc[0]) ** (252.0 / max(len(closes), 1)) - 1.0) * 100.0) if len(closes) > 10 else 0.0
    ann_vol = float(daily_ret.std() * math.sqrt(252) * 100.0) if len(daily_ret) >= 20 else None
    ann_vol_1y = float(daily_ret.tail(252).std() * math.sqrt(252) * 100.0) if len(daily_ret) >= 20 else None

    excess_daily = daily_ret - rf_daily
    sharpe = (float(excess_daily.mean()) / float(daily_ret.std()) * math.sqrt(252)) if (len(daily_ret) >= 40 and daily_ret.std() > 1e-8) else None
    downside_std = float(daily_ret[daily_ret < 0].std()) if (daily_ret < 0).sum() >= 10 else None
    sortino = (float(excess_daily.mean()) / downside_std * math.sqrt(252)) if (downside_std and downside_std > 1e-8) else None
    calmar = (ann_ret / abs(max_dd_5y)) if max_dd_5y < -1.0 else None

    # Underwater drawdown series vs S&P 500 (sampled weekly)
    spx_series = macro.get("series", {}).get("spx", [])
    spx_df = pd.DataFrame(spx_series) if spx_series else pd.DataFrame()
    spx_dd_map: dict[str, float] = {}
    if not spx_df.empty:
        spx_df["date"] = spx_df["date"].astype(str)
        spx_df = spx_df.sort_values("date")
        sv = spx_df["value"].astype(float)
        sdd = ((sv / sv.cummax()) - 1.0) * 100.0
        for dt_s, ddv in zip(spx_df["date"], sdd):
            spx_dd_map[dt_s] = round(float(ddv), 2)

    underwater = []
    for i in range(0, len(df), 5):
        dt_s = df["date"].iloc[i].strftime("%Y-%m-%d")
        underwater.append(
            {
                "date": dt_s,
                "stock_dd_pct": round(float(dd_5y.iloc[i]), 2),
                "spx_dd_pct": spx_dd_map.get(dt_s),
            }
        )

    # Monthly seasonality (Jan-Dec)
    df_m = df.set_index("date")["close"].resample("ME").last().pct_change().dropna() * 100.0
    month_names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    seasonality = []
    for m_idx in range(1, 13):
        vals = df_m[df_m.index.month == m_idx]
        if len(vals) == 0:
            seasonality.append({"month": month_names[m_idx - 1], "avg_return_pct": 0.0, "win_rate_pct": 0.0, "samples": 0})
        else:
            seasonality.append(
                {
                    "month": month_names[m_idx - 1],
                    "avg_return_pct": round(float(vals.mean()), 2),
                    "win_rate_pct": round(float((vals > 0).mean() * 100.0), 0),
                    "samples": int(len(vals)),
                }
            )

    price_series = [
        {
            "date": row["date"].strftime("%Y-%m-%d"),
            "close": round(float(row["close"]), 2),
            "volume": int(row["volume"]),
            "sma50": round(float(row["sma50"]), 2) if pd.notna(row["sma50"]) else None,
            "sma200": round(float(row["sma200"]), 2) if pd.notna(row["sma200"]) else None,
            "atr_stop": round(float(row["atr_stop_bal"]), 2) if pd.notna(row["atr_stop_bal"]) else None,
        }
        for _, row in df.iterrows()
    ]

    technicals = {
        "price": round(last_close, 2),
        "day_change_pct": round((last_close / prev_close - 1.0) * 100.0, 2) if prev_close else 0.0,
        "sma50": round(sma50, 2) if sma50 is not None else None,
        "sma200": round(sma200, 2) if sma200 is not None else None,
        "pct_vs_sma50": _pct(last_close, sma50),
        "pct_vs_sma200": _pct(last_close, sma200),
        "rsi14": round(rsi14, 1) if rsi14 is not None else None,
        "atr14": round(atr14, 2) if atr14 is not None else None,
        "atr_stops": {
            "conservative": round(max(0.0, h20 - 1.5 * atr14), 2) if atr14 else None,
            "balanced": round(max(0.0, h20 - 2.5 * atr14), 2) if atr14 else None,
            "aggressive": round(max(0.0, h20 - 3.5 * atr14), 2) if atr14 else None,
        },
        "macd_hist": round(float(macd_hist.iloc[-1]), 3) if pd.notna(macd_hist.iloc[-1]) else None,
        "bb_pct_b": round(float(bb_pct_b.iloc[-1]), 2) if pd.notna(bb_pct_b.iloc[-1]) else None,
        "obv_trend": "accumulation" if obv_slope_20d > 0 else "distribution",
        "high_52w": round(high_52w, 2),
        "low_52w": round(low_52w, 2),
        "pct_from_52w_high": _pct(last_close, high_52w),
        "pct_from_52w_low": _pct(last_close, low_52w),
        "ret_1m_pct": _trailing_ret(21),
        "ret_3m_pct": _trailing_ret(63),
        "ret_6m_pct": _trailing_ret(126),
        "ret_1y_pct": _trailing_ret(252),
        "ret_3y_pct": _trailing_ret(756),
        "max_dd_1y_pct": round(max_dd_1y, 1),
        "max_dd_5y_pct": round(max_dd_5y, 1),
        "ann_volatility_pct": round(ann_vol_1y, 1) if ann_vol_1y is not None else None,
        "price_series": price_series,
    }
    risk_profile = {
        "risk_free_rate_pct": round(rf_pct, 2),
        "ann_return_5y_pct": round(ann_ret, 1),
        "ann_volatility_5y_pct": round(ann_vol, 1) if ann_vol is not None else None,
        "sharpe_5y": round(sharpe, 2) if sharpe is not None else None,
        "sortino_5y": round(sortino, 2) if sortino is not None else None,
        "calmar_5y": round(calmar, 2) if calmar is not None else None,
        "max_dd_5y_pct": round(max_dd_5y, 1),
        "stress_downside_5d_pct": stress_5d,
        "stress_downside_20d_pct": stress_20d,
        "stress_downside_60d_pct": stress_60d,
        "underwater": underwater,
    }
    return technicals, risk_profile, seasonality


def _compute_valuation_bands(
    prices: list[dict[str, Any]],
    all_quarters: list[dict[str, Any]],
    shares: float | None,
) -> dict[str, Any]:
    if not prices or not all_quarters or not shares or shares <= 0:
        return {"available": False, "series": []}
    # Compute rolling TTM revenue per quarter
    q_ttm = []
    for i in range(3, len(all_quarters)):
        revs = [all_quarters[j].get("revenue") for j in range(i - 3, i + 1)]
        if all(r is not None and r > 0 for r in revs):
            q_ttm.append({"date": all_quarters[i]["date"], "ttm_rev": sum(revs)})
    if len(q_ttm) < 4:
        return {"available": False, "series": []}

    # Align weekly prices with lagged TTM revenue (+45 days filing lag)
    series = []
    ps_vals = []
    for i in range(0, len(prices), 5):
        p_date = prices[i]["date"]
        price = float(prices[i]["close"])
        # latest quarter ending at least 35 days earlier
        ttm_r = None
        for q in q_ttm:
            diff = (datetime.strptime(p_date, "%Y-%m-%d") - datetime.strptime(q["date"], "%Y-%m-%d")).days
            if diff >= 35:
                ttm_r = q["ttm_rev"]
        if ttm_r and ttm_r > 0:
            ps = (price * shares) / ttm_r
            ps_vals.append(ps)
            series.append({"date": p_date, "ps": round(ps, 2)})

    if len(ps_vals) < 12:
        return {"available": False, "series": []}
    cur = ps_vals[-1]
    pctile = round(float(stats.percentileofscore(ps_vals, cur)), 0)
    return {
        "available": True,
        "metric": "Price / Sales (Approx., constant shares)",
        "current": round(cur, 2),
        "min": round(float(np.min(ps_vals)), 2),
        "p25": round(float(np.percentile(ps_vals, 25)), 2),
        "median": round(float(np.median(ps_vals)), 2),
        "p75": round(float(np.percentile(ps_vals, 75)), 2),
        "max": round(float(np.max(ps_vals)), 2),
        "current_percentile": pctile,
        "series": series,
    }


def _compute_reverse_dcf(
    ev: float | None,
    ttm_rev: float | None,
    fcf_margin_pct: float | None,
    us10y: float | None,
    beta: float | None,
) -> dict[str, Any]:
    if not ev or ev <= 0 or not ttm_rev or ttm_rev <= 0:
        return {"available": False}
    target_margin = max((fcf_margin_pct or 18.0) / 100.0, 0.12)
    rf = (us10y or 4.5) / 100.0
    b = max(0.7, min(2.0, beta or 1.2))
    wacc = max(0.075, min(0.135, rf + b * 0.048))
    terminal_mult = 15.0

    def _pv(g: float) -> float:
        rev = ttm_rev
        pv_sum = 0.0
        for yr in range(1, 11):
            rev *= (1.0 + g)
            fcf = rev * target_margin
            pv_sum += fcf / ((1.0 + wacc) ** yr)
        terminal = (rev * target_margin * terminal_mult) / ((1.0 + wacc) ** 10)
        return pv_sum + terminal

    lo, hi = -0.10, 0.65
    for _ in range(40):
        mid = (lo + hi) / 2.0
        if _pv(mid) < ev:
            lo = mid
        else:
            hi = mid
    implied_g = round(((lo + hi) / 2.0) * 100.0, 1)
    return {
        "available": True,
        "implied_10y_growth_pct": implied_g,
        "assumed_fcf_margin_pct": round(target_margin * 100.0, 1),
        "assumed_wacc_pct": round(wacc * 100.0, 1),
        "terminal_fcf_multiple": terminal_mult,
    }


def _compute_macro_analysis(
    prices: list[dict[str, Any]],
    macro: dict[str, Any],
    rate_mechanics: dict[str, Any],
    symbol: str,
) -> dict[str, Any]:
    df = pd.DataFrame(prices)
    df["date"] = pd.to_datetime(df["date"])
    df = df.set_index("date").sort_index()
    stock_m = df["close"].resample("ME").last()
    stock_m.index = stock_m.index.strftime("%Y-%m")
    stock_ret = stock_m.pct_change() * 100.0

    macro_df = pd.DataFrame(macro.get("monthly", []))
    if macro_df.empty:
        return {"available": False}
    macro_df = macro_df.sort_values("month").set_index("month")
    macro_df["spx_ret"] = macro_df["spx"].pct_change() * 100.0
    macro_df["d_10y"] = macro_df["us10y"].diff()
    effr_col = macro_df["effr_avg"].fillna(macro_df["effr"]) if "effr_avg" in macro_df.columns else macro_df["effr"]
    macro_df["d_effr"] = effr_col.diff(1)
    macro_df["d_effr_3m"] = effr_col.diff(3)
    macro_df["d_cpi"] = macro_df["cpi_yoy"].diff()

    # Exclude incomplete current calendar month so medians & buckets reflect completed months only
    cur_ym = datetime.now(timezone.utc).strftime("%Y-%m")
    joined = macro_df.join(stock_ret.rename("stock_ret"), how="inner").dropna(subset=["stock_ret", "spx_ret"]).copy()
    joined = joined[joined.index < cur_ym]
    joined["excess_ret"] = joined["stock_ret"] - joined["spx_ret"]
    reg_df = joined.dropna(subset=["stock_ret", "spx_ret", "d_10y", "d_cpi"])
    ols_result: dict[str, Any] = {
        "n_months": int(len(reg_df)),
        "beta_spx": None,
        "beta_10y_per_100bps": None,
        "beta_cpi_per_1pp": None,
        "r_squared": None,
        "p_10y": None,
        "p_cpi": None,
    }
    if len(reg_df) >= 18:
        X = np.column_stack(
            [
                np.ones(len(reg_df)),
                reg_df["spx_ret"].to_numpy(dtype=float),
                reg_df["d_10y"].to_numpy(dtype=float),
                reg_df["d_cpi"].to_numpy(dtype=float),
            ]
        )
        y = reg_df["stock_ret"].to_numpy(dtype=float)
        coef, _, _, _ = np.linalg.lstsq(X, y, rcond=None)
        resid = y - (X @ coef)
        ss_res = float(np.sum(resid ** 2))
        ss_tot = float(np.sum((y - np.mean(y)) ** 2))
        r2 = 1.0 - (ss_res / ss_tot) if ss_tot > 0 else 0.0
        dof = max(len(y) - X.shape[1], 1)
        try:
            cov = (ss_res / dof) * np.linalg.inv(X.T @ X)
            se = np.sqrt(np.maximum(np.diag(cov), 1e-12))
            p_vals = [float(2 * (1 - stats.t.cdf(abs(t), dof))) for t in (coef / se)]
        except Exception:
            p_vals = [None, None, None, None]
        ols_result = {
            "n_months": int(len(reg_df)),
            "alpha_monthly_pct": round(float(coef[0]), 2),
            "beta_spx": round(float(coef[1]), 2),
            "beta_10y_per_100bps": round(float(coef[2]), 2),
            "beta_cpi_per_1pp": round(float(coef[3]), 2),
            "r_squared": round(float(r2), 2),
            "p_10y": round(p_vals[2], 3) if p_vals[2] is not None else None,
            "p_cpi": round(p_vals[3], 3) if p_vals[3] is not None else None,
        }

    def _corr(col: str) -> float | None:
        sub = joined[["stock_ret", col]].dropna()
        if len(sub) < 12:
            return None
        r, _ = stats.pearsonr(sub["stock_ret"], sub[col])
        return round(float(r), 2) if not math.isnan(r) else None

    correlations = {
        "spx": _corr("spx_ret"),
        "d_10y": _corr("d_10y"),
        "d_effr": _corr("d_effr"),
        "d_cpi": _corr("d_cpi"),
        "cpi_level": _corr("cpi_yoy"),
        "vix": _corr("vix"),
    }

    def _regime_stats(mask: pd.Series, label: str) -> dict[str, Any]:
        sub = joined.loc[mask].dropna(subset=["stock_ret"])
        vals = sub["stock_ret"]
        n = int(len(vals))
        if n == 0:
            return {
                "regime": label,
                "months": 0,
                "ann_return_pct": None,
                "geom_ann_return_pct": None,
                "median_monthly_pct": None,
                "vs_spx_median_pct": None,
                "win_rate_pct": None,
            }
        # Geometric compounded annualized return (omit for tiny <4 month samples)
        geom_ann = None
        if n >= 4:
            compounded = float(np.prod(1.0 + np.clip(vals.to_numpy(dtype=float) / 100.0, -0.95, 5.0)))
            geom_ann = round((compounded ** (12.0 / n) - 1.0) * 100.0, 1)
        excess_vals = sub["excess_ret"].dropna()
        vs_spx_med = round(float(excess_vals.median()), 1) if len(excess_vals) > 0 else None
        return {
            "regime": label,
            "months": n,
            "ann_return_pct": geom_ann,
            "geom_ann_return_pct": geom_ann,
            "median_monthly_pct": round(float(vals.median()), 1),
            "vs_spx_median_pct": vs_spx_med,
            "win_rate_pct": round(float((vals > 0).mean() * 100.0), 0),
        }

    # Standard monthly-average EFFR buckets (±0.05 pp steady band, matching FRED FEDFUNDS convention)
    d_effr = joined["d_effr"].dropna()
    valid_effr = joined["d_effr"].notna()
    rate_regimes = [
        _regime_stats(valid_effr & (joined["d_effr"] >= 0.05), "Rising (≥ +0.05 pp)"),
        _regime_stats(valid_effr & (joined["d_effr"].abs() < 0.05), "Steady (< 0.05 pp)"),
        _regime_stats(valid_effr & (joined["d_effr"] <= -0.05), "Falling (≤ -0.05 pp)"),
    ]

    cpi_regimes = [
        _regime_stats(joined["cpi_yoy"] < 2.5, "Low (<2.5%)"),
        _regime_stats((joined["cpi_yoy"] >= 2.5) & (joined["cpi_yoy"] <= 4.0), "Moderate (2.5%–4.0%)"),
        _regime_stats(joined["cpi_yoy"] > 4.0, "Elevated (>4.0%)"),
    ]
    vix_regimes = [
        _regime_stats(joined["vix"] < 16, "Calm (<16)"),
        _regime_stats((joined["vix"] >= 16) & (joined["vix"] <= 24), "Normal (16–24)"),
        _regime_stats(joined["vix"] > 24, "Stress (>24)"),
    ]

    roll_corr_series = []
    if len(joined) >= 8:
        rc = joined["stock_ret"].rolling(6).corr(joined["d_10y"])
        roll_corr_series = [{"month": str(ym), "corr_10y": round(float(val), 2)} for ym, val in rc.dropna().items()]

    first_close_m = float(stock_m.loc[stock_m.index.isin(joined.index)].iloc[0]) if len(joined) else 1.0
    first_spx_m = float(joined["spx"].iloc[0]) if len(joined) and joined["spx"].iloc[0] else 1.0
    monthly_overlay = [
        {
            "month": str(ym),
            "stock_idx": round(float(stock_m.get(ym)) / first_close_m * 100.0, 1) if stock_m.get(ym) is not None else None,
            "spx_idx": round(float(row["spx"]) / first_spx_m * 100.0, 1) if pd.notna(row["spx"]) else None,
            "effr": round(float(row["effr"]), 2) if pd.notna(row["effr"]) else None,
            "us10y": round(float(row["us10y"]), 2) if pd.notna(row["us10y"]) else None,
            "cpi_yoy": round(float(row["cpi_yoy"]), 2) if pd.notna(row["cpi_yoy"]) else None,
            "stock_ret": round(float(row["stock_ret"]), 2),
        }
        for ym, row in joined.iterrows()
    ]

    patterns: list[str] = []
    b10 = ols_result.get("beta_10y_per_100bps")
    bspx = ols_result.get("beta_spx")
    bcpi = ols_result.get("beta_cpi_per_1pp")
    snap = macro.get("snapshot", {})

    if b10 is not None:
        patterns.append(
            f"10Y Yield Sensitivity: Holding S&P 500 constant, a +100 bps jump in the 10Y yield corresponds to {symbol} moving {b10:+.1f}%/month (p={ols_result['p_10y']})."
        )
    if bspx is not None:
        patterns.append(f"Market Beta: 5Y monthly beta vs S&P 500 is {bspx:.2f} (model R² = {ols_result['r_squared']:.2f}).")
    if rate_mechanics.get("cash_is_material") and rate_mechanics.get("rate_cashflow_effect") == "tailwind":
        patterns.append(
            f"Secondary Treasury Cushion: Cash ({rate_mechanics.get('cash_pct_of_assets'):.1f}% of assets) earns higher interest in elevated-rate regimes — helpful, though valuation multiples still govern equity volatility."
        )
    valid_rate = [r for r in rate_regimes if r["months"] >= 3 and r["median_monthly_pct"] is not None]
    if valid_rate:
        best_r = max(valid_rate, key=lambda x: x["median_monthly_pct"])
        worst_r = min(valid_rate, key=lambda x: x["median_monthly_pct"])
        patterns.append(
            f"Fed Funds Regime Split: Best median month in '{best_r['regime']}' ({best_r['median_monthly_pct']:+.1f}%/mo, {best_r['vs_spx_median_pct']:+.1f}% vs S&P 500) vs '{worst_r['regime']}' ({worst_r['median_monthly_pct']:+.1f}%/mo, {worst_r['vs_spx_median_pct']:+.1f}% vs S&P 500)."
        )
    if bcpi is not None and abs(bcpi) >= 0.5:
        patterns.append(
            f"Inflation Beta: +1.0 pp jump in CPI YoY corresponds to {bcpi:+.1f}% monthly excess return (current: {snap.get('cpi_regime')})."
        )

    return {
        "available": True,
        "date_range": f"{joined.index[0]} to {joined.index[-1]}" if len(joined) else None,
        "methodology_note": (
            "Completed calendar months using monthly-average EFFR (FRED FEDFUNDS standard, ±0.05 pp steady band). "
            "vs. S&P 500 is the median monthly return spread (pp). Geometric annualized return is omitted for buckets <4 months."
        ),
        "snapshot": snap,
        "ols": ols_result,
        "correlations": correlations,
        "rate_regimes": rate_regimes,
        "cpi_regimes": cpi_regimes,
        "vix_regimes": vix_regimes,
        "rolling_corr_10y": roll_corr_series,
        "monthly_overlay": monthly_overlay,
        "derived_patterns": patterns,
    }


def _compute_earnings_playbook(
    prices: list[dict[str, Any]],
    yahoo_earnings: list[dict[str, Any]],
    sec_8k_dates: list[str],
    calendar: dict[str, Any],
) -> dict[str, Any]:
    dates = [p["date"] for p in prices]
    closes = [p["close"] for p in prices]
    today_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")

    merged: list[dict[str, Any]] = [e for e in yahoo_earnings if e["date"] <= today_str]
    for s_date in sec_8k_dates:
        if s_date > today_str or (dates and s_date < dates[0]):
            continue
        sdt = datetime.strptime(s_date, "%Y-%m-%d")
        if any(abs((datetime.strptime(m["date"], "%Y-%m-%d") - sdt).days) <= 5 for m in merged):
            continue
        merged.append({"date": s_date, "eps_estimate": None, "eps_actual": None, "surprise_pct": None, "source": "sec_8k"})

    merged.sort(key=lambda x: x["date"], reverse=True)

    events = []
    for m in merged:
        d = m["date"]
        if not dates or d < dates[0]:
            continue
        idx = bisect.bisect_left(dates, d)
        if idx >= len(dates):
            continue
        base_close = closes[idx]
        events.append(
            {
                "date": dates[idx],
                "reported_date": d,
                "close": round(base_close, 2),
                "eps_estimate": round(m["eps_estimate"], 2) if m.get("eps_estimate") is not None else None,
                "eps_actual": round(m["eps_actual"], 2) if m.get("eps_actual") is not None else None,
                "surprise_pct": round(m["surprise_pct"], 2) if m.get("surprise_pct") is not None else None,
                "beat": (m["surprise_pct"] > 0) if m.get("surprise_pct") is not None else None,
                "pre_10d_pct": _pct(base_close, closes[idx - 10]) if idx >= 10 else None,
                "pre_5d_pct": _pct(base_close, closes[idx - 5]) if idx >= 5 else None,
                "post_1d_pct": _pct(closes[idx + 1], base_close) if idx + 1 < len(closes) else None,
                "post_5d_pct": _pct(closes[idx + 5], base_close) if idx + 5 < len(closes) else None,
                "post_20d_pct": _pct(closes[idx + 20], base_close) if idx + 20 < len(closes) else None,
                "source": m.get("source"),
            }
        )
    events = events[:18]

    def _avg(vals: list[float | None]) -> float | None:
        clean = [v for v in vals if v is not None]
        return round(sum(clean) / len(clean), 2) if clean else None

    with_beat = [e for e in events if e["beat"] is not None]
    beats = [e for e in with_beat if e["beat"] is True]
    misses = [e for e in with_beat if e["beat"] is False]
    post1_all = sorted([e["post_1d_pct"] for e in events if e["post_1d_pct"] is not None])
    event_loss_p10 = round(max(0.0, -float(np.percentile(post1_all, 10))), 1) if len(post1_all) >= 6 else None

    sell_the_news_count = sum(
        1 for e in beats if (e["pre_10d_pct"] or 0) > 2.0 and ((e["post_1d_pct"] or 0) < 0 or (e["post_5d_pct"] or 0) < -1.0)
    )
    sell_the_news_flag = len(beats) >= 3 and (sell_the_news_count / max(len(beats), 1)) >= 0.4

    next_date = calendar.get("next_earnings_date")
    is_est = calendar.get("is_estimate", True)
    if not next_date and sec_8k_dates:
        try:
            next_date = (datetime.strptime(sec_8k_dates[0], "%Y-%m-%d") + pd.Timedelta(days=91)).strftime("%Y-%m-%d")
            is_est = True
        except Exception:
            pass

    days_to_earn = None
    if next_date:
        try:
            ndt = datetime.strptime(next_date[:10], "%Y-%m-%d").replace(tzinfo=timezone.utc)
            days_to_earn = (ndt - datetime.now(timezone.utc)).days
        except Exception:
            pass

    return {
        "next_earnings": {
            "date": next_date,
            "is_estimate": is_est,
            "days_away": days_to_earn,
            "is_imminent": bool(days_to_earn is not None and -2 <= days_to_earn <= 35),
            "eps_avg": calendar.get("eps_avg"),
            "eps_low": calendar.get("eps_low"),
            "eps_high": calendar.get("eps_high"),
            "rev_avg": calendar.get("rev_avg"),
            "rev_low": calendar.get("rev_low"),
            "rev_high": calendar.get("rev_high"),
        },
        "summary": {
            "events_analyzed": len(events),
            "beat_rate_pct": round(len(beats) / len(with_beat) * 100.0, 0) if with_beat else None,
            "avg_pre_10d_pct": _avg([e["pre_10d_pct"] for e in events]),
            "avg_post_1d_pct": _avg([e["post_1d_pct"] for e in events]),
            "avg_post_5d_pct": _avg([e["post_5d_pct"] for e in events]),
            "avg_beat_post_1d_pct": _avg([e["post_1d_pct"] for e in beats]),
            "avg_miss_post_1d_pct": _avg([e["post_1d_pct"] for e in misses]),
            "worst_10pct_gap_pct": event_loss_p10,
            "sell_the_news_count": sell_the_news_count,
            "sell_the_news_flag": sell_the_news_flag,
        },
        "events": list(reversed(events)),
    }


def _compute_unclaimed_revenue(all_quarters: list[dict[str, Any]]) -> dict[str, Any]:
    rows = []
    for i, q in enumerate(all_quarters):
        def_rev = q.get("deferred_revenue")
        def_curr = q.get("deferred_revenue_current")
        rpo = q.get("rpo")
        rev = q.get("revenue")
        billings = None
        if rev is not None and def_rev is not None and i > 0 and all_quarters[i - 1].get("deferred_revenue") is not None:
            prev_dt = datetime.strptime(all_quarters[i - 1]["date"], "%Y-%m-%d")
            curr_dt = datetime.strptime(q["date"], "%Y-%m-%d")
            if 60 <= (curr_dt - prev_dt).days <= 125:
                billings = rev + (def_rev - all_quarters[i - 1]["deferred_revenue"])
        rows.append(
            {
                "date": q["date"],
                "label": q["label"],
                "revenue": rev,
                "deferred_revenue": def_rev,
                "deferred_revenue_current": def_curr,
                "rpo": rpo,
                "implied_billings": billings,
                "book_to_bill_x": round(billings / rev, 2) if (billings is not None and rev and rev > 0) else None,
                "backlog_coverage_x": round(def_rev / rev, 2) if (def_rev is not None and rev and rev > 0) else None,
            }
        )

    def _find_yoy(idx: int, field: str) -> float | None:
        curr_dt = datetime.strptime(rows[idx]["date"], "%Y-%m-%d")
        for j in range(idx - 1, -1, -1):
            jdt = datetime.strptime(rows[j]["date"], "%Y-%m-%d")
            if abs((curr_dt - jdt).days - 365) <= 25:
                return rows[j].get(field)
        return None

    for i, r in enumerate(rows):
        for fld, out_k in (
            ("revenue", "rev_yoy_pct"),
            ("deferred_revenue", "deferred_yoy_pct"),
            ("rpo", "rpo_yoy_pct"),
            ("implied_billings", "billings_yoy_pct"),
        ):
            prev = _find_yoy(i, fld)
            r[out_k] = _pct(r.get(fld), prev) if (r.get(fld) is not None and prev is not None and prev > 0) else None

    has_deferred = any(r.get("deferred_revenue") is not None for r in rows[-6:])
    has_rpo = any(r.get("rpo") is not None for r in rows[-6:])
    if not has_deferred and not has_rpo:
        return {
            "available": False,
            "verdict": "not_applicable",
            "headline": "No material order book (RPO) or deferred revenue reported in SEC XBRL.",
            "explanation": "Non-subscription businesses recognize revenue on delivery rather than multi-year contracted backlog.",
            "series": [],
        }

    latest_def = next((r for r in reversed(rows) if r.get("deferred_revenue") is not None), None)
    latest_rpo = next((r for r in reversed(rows) if r.get("rpo") is not None), None)
    latest_bill = next((r for r in reversed(rows) if r.get("implied_billings") is not None), None)

    def_g = latest_def.get("deferred_yoy_pct") if latest_def else None
    rev_g = latest_def.get("rev_yoy_pct") if latest_def else None
    rpo_g = latest_rpo.get("rpo_yoy_pct") if latest_rpo else None
    bill_g = latest_bill.get("billings_yoy_pct") if latest_bill else None
    # Prioritize RPO (contracted order book!) over deferred revenue per quant feedback
    lead_g = rpo_g if rpo_g is not None else (def_g if def_g is not None else bill_g)

    if lead_g is not None and rev_g is not None:
        if lead_g >= rev_g + 3.0:
            verdict = "building"
            headline = f"Order book is building faster than sales ({lead_g:+.1f}% vs {rev_g:+.1f}% YoY revenue)."
            explanation = "Multi-year contracted RPO / deferred revenue is outpacing recognized revenue — constructive demand signal."
        elif lead_g <= rev_g - 5.0:
            verdict = "decelerating"
            headline = f"Order book slowing ({lead_g:+.1f}% YoY) vs recognized revenue ({rev_g:+.1f}% YoY)."
            explanation = "Contracted backlog growing slower than recognized revenue can warn of softer bookings ahead of earnings."
        else:
            verdict = "steady"
            headline = f"Order book tracks recognized revenue ({lead_g:+.1f}% vs {rev_g:+.1f}% YoY)."
            explanation = "Forward contracted demand is keeping pace with current top-line recognition."
    else:
        verdict = "steady"
        headline = "Contracted order book tracked below."
        explanation = "Compare RPO and book-to-bill ratio against recognized sales growth."

    return {
        "available": True,
        "has_rpo": has_rpo,
        "verdict": verdict,
        "headline": headline,
        "explanation": explanation,
        "latest": {
            "date": latest_rpo["date"] if latest_rpo else (latest_def["date"] if latest_def else None),
            "deferred_revenue": latest_def["deferred_revenue"] if latest_def else None,
            "deferred_yoy_pct": def_g,
            "rpo": latest_rpo["rpo"] if latest_rpo else None,
            "rpo_yoy_pct": rpo_g,
            "implied_billings": latest_bill["implied_billings"] if latest_bill else None,
            "billings_yoy_pct": bill_g,
            "book_to_bill_x": latest_bill["book_to_bill_x"] if latest_bill else None,
            "backlog_coverage_x": latest_def["backlog_coverage_x"] if latest_def else None,
            "rev_yoy_pct": rev_g,
        },
        "series": rows[-14:],
    }


def _compute_accounting_health(
    all_quarters: list[dict[str, Any]],
    info: dict[str, Any],
    price: float | None,
) -> dict[str, Any]:
    """Comprehensive balance-sheet, solvency, capital efficiency & forensic accounting analysis."""
    if not all_quarters:
        return {"available": False, "green_flags": [], "red_flags": []}

    def _ttm_slice(qs: list[dict[str, Any]], field: str) -> float | None:
        vals = [q[field] for q in qs if q.get(field) is not None]
        if not vals:
            return None
        return float(sum(vals)) * (4.0 / len(vals)) if len(vals) < 4 else float(sum(vals))

    def _latest(qs: list[dict[str, Any]], field: str) -> float | None:
        for q in reversed(qs):
            if q.get(field) is not None:
                return float(q[field])
        return None

    def _prior_yoy(qs: list[dict[str, Any]], field: str) -> float | None:
        if len(qs) < 5:
            return None
        return _latest(qs[:-4], field)

    cur4 = all_quarters[-4:] if len(all_quarters) >= 4 else all_quarters
    prev4 = all_quarters[-8:-4] if len(all_quarters) >= 8 else []

    ttm_rev = _ttm_slice(cur4, "revenue")
    ttm_gp = _ttm_slice(cur4, "gross_profit")
    ttm_cogs = _ttm_slice(cur4, "cost_of_revenue")
    if ttm_cogs is None and ttm_rev is not None and ttm_gp is not None:
        ttm_cogs = ttm_rev - ttm_gp
    ttm_oi = _ttm_slice(cur4, "operating_income")
    ttm_ni = _ttm_slice(cur4, "net_income")
    ttm_ocf = _ttm_slice(cur4, "ocf")
    ttm_fcf = _ttm_slice(cur4, "fcf")
    ttm_sbc = _ttm_slice(cur4, "sbc")
    ttm_da = _ttm_slice(cur4, "da")
    ttm_int_exp = _ttm_slice(cur4, "interest_expense")
    ttm_tax = _ttm_slice(cur4, "income_tax")

    prev_rev = _ttm_slice(prev4, "revenue") if prev4 else None
    prev_gp = _ttm_slice(prev4, "gross_profit") if prev4 else None
    prev_ni = _ttm_slice(prev4, "net_income") if prev4 else None

    assets = _latest(all_quarters, "total_assets")
    prev_assets = _prior_yoy(all_quarters, "total_assets")
    avg_assets = ((assets + prev_assets) / 2.0) if (assets and prev_assets and assets > 0 and prev_assets > 0) else assets

    curr_assets = _latest(all_quarters, "current_assets")
    curr_liab = _latest(all_quarters, "current_liabilities")
    prev_curr_assets = _prior_yoy(all_quarters, "current_assets")
    prev_curr_liab = _prior_yoy(all_quarters, "current_liabilities")

    total_liab = _latest(all_quarters, "total_liabilities")
    equity = _latest(all_quarters, "stockholders_equity")
    if total_liab is None and assets is not None and equity is not None:
        total_liab = assets - equity

    retained = _latest(all_quarters, "retained_earnings")
    receivables = _latest(all_quarters, "accounts_receivable")
    prev_receivables = _prior_yoy(all_quarters, "accounts_receivable")
    inventory = _latest(all_quarters, "inventory")
    prev_inventory = _prior_yoy(all_quarters, "inventory")
    goodwill = _latest(all_quarters, "goodwill") or 0.0
    intangibles = _latest(all_quarters, "intangibles") or 0.0

    total_debt = _latest(all_quarters, "total_debt")
    if total_debt is None:
        total_debt = info.get("total_debt")
    lt_debt = _latest(all_quarters, "lt_debt_noncurrent")
    prev_lt_debt = _prior_yoy(all_quarters, "lt_debt_noncurrent")
    cash = _latest(all_quarters, "cash_and_st")
    if cash is None:
        cash = info.get("total_cash")

    shares = _latest(all_quarters, "shares_diluted") or _latest(all_quarters, "shares_outstanding")
    prev_shares = _prior_yoy(all_quarters, "shares_diluted") or _prior_yoy(all_quarters, "shares_outstanding")

    # Liquidity & Solvency
    current_ratio = round(curr_assets / curr_liab, 2) if (curr_assets is not None and curr_liab and curr_liab > 0) else None
    prev_current_ratio = (prev_curr_assets / prev_curr_liab) if (prev_curr_assets is not None and prev_curr_liab and prev_curr_liab > 0) else None
    quick_ratio = round(((cash or 0.0) + (receivables or 0.0)) / curr_liab, 2) if (curr_liab and curr_liab > 0 and (cash is not None or receivables is not None)) else None

    debt_to_equity = round(total_debt / equity, 2) if (total_debt is not None and equity and equity > 0) else None
    debt_to_assets_pct = round((total_debt / assets) * 100.0, 1) if (total_debt is not None and assets and assets > 0) else None

    ttm_ebitda = (ttm_oi + (ttm_da or 0.0)) if ttm_oi is not None else None
    net_debt_to_ebitda = (
        round(((total_debt or 0.0) - (cash or 0.0)) / ttm_ebitda, 2)
        if (ttm_ebitda is not None and ttm_ebitda > 0 and (total_debt is not None or cash is not None))
        else None
    )
    interest_coverage_x = (
        round(ttm_oi / ttm_int_exp, 1)
        if (ttm_oi is not None and ttm_int_exp is not None and ttm_int_exp > 0)
        else None
    )
    cash_runway_quarters = (
        round(cash / (abs(ttm_fcf) / 4.0), 1)
        if (cash is not None and cash > 0 and ttm_fcf is not None and ttm_fcf < 0)
        else None
    )
    goodwill_intangibles_pct = (
        round(((goodwill + intangibles) / assets) * 100.0, 1)
        if (assets and assets > 0 and (goodwill > 0 or intangibles > 0))
        else 0.0 if (assets and assets > 0) else None
    )

    # Capital Efficiency (ROIC / ROE / ROA / Asset Turnover)
    pretax = (ttm_ni + ttm_tax) if (ttm_ni is not None and ttm_tax is not None) else None
    if pretax and pretax > 0 and ttm_tax is not None and ttm_tax >= 0:
        eff_tax = min(max(ttm_tax / pretax, 0.0), 0.30)
    else:
        eff_tax = 0.21
    nopat = (ttm_oi * (1.0 - eff_tax)) if ttm_oi is not None else None
    invested_capital = (equity + (total_debt or 0.0) - (cash or 0.0)) if equity is not None else None
    if (invested_capital is None or invested_capital <= 0) and assets is not None and curr_liab is not None:
        invested_capital = assets - curr_liab
    roic_pct = round((nopat / invested_capital) * 100.0, 1) if (nopat is not None and invested_capital and invested_capital > 0) else None
    roe_pct = round((ttm_ni / equity) * 100.0, 1) if (ttm_ni is not None and equity and equity > 0) else None
    roa_pct = round((ttm_ni / avg_assets) * 100.0, 1) if (ttm_ni is not None and avg_assets and avg_assets > 0) else None
    prev_roa_pct = (prev_ni / prev_assets * 100.0) if (prev_ni is not None and prev_assets and prev_assets > 0) else None
    asset_turnover_x = round(ttm_rev / avg_assets, 2) if (ttm_rev is not None and avg_assets and avg_assets > 0) else None
    prev_asset_turnover_x = (prev_rev / prev_assets) if (prev_rev is not None and prev_assets and prev_assets > 0) else None

    # Earnings Quality & Forensics
    ocf_to_ni_x = round(ttm_ocf / ttm_ni, 2) if (ttm_ocf is not None and ttm_ni is not None and ttm_ni > 0) else None
    fcf_to_ni_x = round(ttm_fcf / ttm_ni, 2) if (ttm_fcf is not None and ttm_ni is not None and ttm_ni > 0) else None
    sloan_accruals_pct = (
        round(((ttm_ni - ttm_ocf) / avg_assets) * 100.0, 1)
        if (ttm_ni is not None and ttm_ocf is not None and avg_assets and avg_assets > 0)
        else None
    )
    true_fcf_margin_pct = (
        round(((ttm_fcf - (ttm_sbc or 0.0)) / ttm_rev) * 100.0, 1)
        if (ttm_fcf is not None and ttm_rev and ttm_rev > 0)
        else None
    )
    share_dilution_yoy_pct = (
        round(((shares / prev_shares) - 1.0) * 100.0, 2)
        if (shares and prev_shares and prev_shares > 0)
        else None
    )

    latest_q = all_quarters[-1]
    prev_yoy_q = all_quarters[-5] if len(all_quarters) >= 5 else None
    latest_q_rev = latest_q.get("revenue")
    latest_q_cogs = latest_q.get("cost_of_revenue")
    if latest_q_cogs is None and latest_q_rev is not None and latest_q.get("gross_profit") is not None:
        latest_q_cogs = latest_q_rev - latest_q["gross_profit"]

    dso_days = round((receivables / latest_q_rev) * 90.0, 1) if (receivables is not None and latest_q_rev and latest_q_rev > 0) else None
    prev_dso = None
    if prev_yoy_q and prev_receivables is not None and prev_yoy_q.get("revenue") and prev_yoy_q["revenue"] > 0:
        prev_dso = (prev_receivables / prev_yoy_q["revenue"]) * 90.0
    dso_delta = round(dso_days - prev_dso, 1) if (dso_days is not None and prev_dso is not None) else None

    dio_days = round((inventory / latest_q_cogs) * 90.0, 1) if (inventory is not None and inventory > 0 and latest_q_cogs and latest_q_cogs > 0) else None
    prev_dio = None
    if prev_yoy_q and prev_inventory is not None and prev_inventory > 0:
        p_cogs = prev_yoy_q.get("cost_of_revenue")
        if p_cogs is None and prev_yoy_q.get("revenue") is not None and prev_yoy_q.get("gross_profit") is not None:
            p_cogs = prev_yoy_q["revenue"] - prev_yoy_q["gross_profit"]
        if p_cogs and p_cogs > 0:
            prev_dio = (prev_inventory / p_cogs) * 90.0
    dio_delta = round(dio_days - prev_dio, 1) if (dio_days is not None and prev_dio is not None) else None

    # Piotroski F-Score (9 criteria)
    ttm_gm = (ttm_gp / ttm_rev * 100.0) if (ttm_gp is not None and ttm_rev and ttm_rev > 0) else None
    prev_gm = (prev_gp / prev_rev * 100.0) if (prev_gp is not None and prev_rev and prev_rev > 0) else None
    cur_lev = (lt_debt / assets) if (lt_debt is not None and assets and assets > 0) else None
    prev_lev = (prev_lt_debt / prev_assets) if (prev_lt_debt is not None and prev_assets and prev_assets > 0) else None

    criteria = [
        {
            "id": "roa_pos",
            "label": "Positive ROA",
            "passed": (ttm_ni > 0) if ttm_ni is not None else None,
            "detail": f"TTM ROA {roa_pct:+.1f}%" if roa_pct is not None else "Insufficient data",
        },
        {
            "id": "ocf_pos",
            "label": "Positive Operating Cash Flow",
            "passed": (ttm_ocf > 0) if ttm_ocf is not None else None,
            "detail": f"TTM OCF {_format_money(ttm_ocf)}" if ttm_ocf is not None else "Insufficient data",
        },
        {
            "id": "roa_delta",
            "label": "Improving ROA (YoY)",
            "passed": ((ttm_ni / avg_assets * 100.0) > prev_roa_pct) if (roa_pct is not None and prev_roa_pct is not None) else None,
            "detail": f"{roa_pct:+.1f}% vs {prev_roa_pct:+.1f}% prior" if (roa_pct is not None and prev_roa_pct is not None) else "Prior year missing",
        },
        {
            "id": "accruals",
            "label": "Cash-Backed Earnings (OCF > NI)",
            "passed": (ttm_ocf > ttm_ni) if (ttm_ocf is not None and ttm_ni is not None) else None,
            "detail": f"OCF {_format_money(ttm_ocf)} vs NI {_format_money(ttm_ni)}" if (ttm_ocf is not None and ttm_ni is not None) else "Insufficient data",
        },
        {
            "id": "leverage",
            "label": "Lower Long-Term Leverage",
            "passed": (cur_lev <= prev_lev + 1e-6) if (cur_lev is not None and prev_lev is not None) else (True if (lt_debt == 0 and assets) else None),
            "detail": f"LT Debt/Assets {cur_lev * 100:.1f}% vs {prev_lev * 100:.1f}%" if (cur_lev is not None and prev_lev is not None) else ("Zero LT Debt" if lt_debt == 0 else "Insufficient data"),
        },
        {
            "id": "liquidity",
            "label": "Higher Liquidity (Current Ratio)",
            "passed": (curr_assets / curr_liab > prev_current_ratio) if (current_ratio is not None and prev_current_ratio is not None and curr_liab and curr_liab > 0) else None,
            "detail": f"{current_ratio:.2f}x vs {prev_current_ratio:.2f}x prior" if (current_ratio is not None and prev_current_ratio is not None) else "Prior year missing",
        },
        {
            "id": "no_dilution",
            "label": "No Share Dilution (≤0.5% YoY)",
            "passed": (share_dilution_yoy_pct <= 0.5) if share_dilution_yoy_pct is not None else None,
            "detail": f"{share_dilution_yoy_pct:+.2f}% YoY shares" if share_dilution_yoy_pct is not None else "Share count history missing",
        },
        {
            "id": "gross_margin",
            "label": "Expanding Gross Margin",
            "passed": (ttm_gm > prev_gm) if (ttm_gm is not None and prev_gm is not None) else None,
            "detail": f"{ttm_gm:.1f}% vs {prev_gm:.1f}% prior" if (ttm_gm is not None and prev_gm is not None) else "Prior year missing",
        },
        {
            "id": "asset_turnover",
            "label": "Higher Asset Turnover",
            "passed": (ttm_rev / avg_assets > prev_asset_turnover_x) if (asset_turnover_x is not None and prev_asset_turnover_x is not None and avg_assets and avg_assets > 0) else None,
            "detail": f"{asset_turnover_x:.2f}x vs {prev_asset_turnover_x:.2f}x prior" if (asset_turnover_x is not None and prev_asset_turnover_x is not None) else "Prior year missing",
        },
    ]
    p_score = sum(1 for c in criteria if c["passed"] is True)
    p_eval = sum(1 for c in criteria if c["passed"] is not None)
    p_verdict = "Strong" if p_score >= 7 else ("Solid" if p_score >= 5 else "Weak")

    # Altman Z-Score (non-financial / non-REIT)
    sector_l = (info.get("sector") or "").lower()
    if "financial" in sector_l or "real estate" in sector_l:
        altman_z = {
            "applicable": False,
            "score": None,
            "zone": "N/A (Financials/REIT)",
            "note": "Altman Z-Score does not apply to banks, insurers, or REITs.",
        }
    else:
        mkt_cap = info.get("market_cap")
        if not mkt_cap and price and shares:
            mkt_cap = price * shares
        if (
            assets and assets > 0
            and curr_assets is not None and curr_liab is not None
            and ttm_oi is not None
            and total_liab is not None and total_liab > 0
            and ttm_rev is not None
            and mkt_cap is not None and mkt_cap > 0
        ):
            wc = curr_assets - curr_liab
            re_val = retained if retained is not None else 0.0
            z = (
                1.2 * (wc / assets)
                + 1.4 * (re_val / assets)
                + 3.3 * (ttm_oi / assets)
                + 0.6 * (mkt_cap / total_liab)
                + 1.0 * (ttm_rev / assets)
            )
            z_round = round(float(z), 2)
            zone = "Safe" if z_round >= 2.99 else ("Grey Zone" if z_round >= 1.81 else "Distress")
            altman_z = {
                "applicable": True,
                "score": z_round,
                "zone": zone,
                "note": (
                    "Low bankruptcy/balance-sheet stress risk (Z ≥ 2.99)."
                    if zone == "Safe"
                    else ("Watch leverage & profitability (1.81 ≤ Z < 2.99)." if zone == "Grey Zone" else "Elevated balance-sheet distress risk (Z < 1.81).")
                ),
            }
        else:
            altman_z = {
                "applicable": False,
                "score": None,
                "zone": "Insufficient Data",
                "note": "Missing balance sheet components required for Altman Z-Score.",
            }

    # Green / Red Flags & Composite Accounting Grade
    green_flags: list[str] = []
    red_flags: list[str] = []
    pts = 50.0

    if p_eval >= 6:
        if p_score >= 7:
            green_flags.append(f"Piotroski F-Score {p_score}/{p_eval} (Strong improving fundamentals).")
            pts += 16
        elif p_score <= 3:
            red_flags.append(f"Piotroski F-Score {p_score}/{p_eval} (Weak or deteriorating trend).")
            pts -= 16

    if altman_z["applicable"] and altman_z["score"] is not None:
        if altman_z["zone"] == "Safe":
            green_flags.append(f"Altman Z-Score {altman_z['score']:.2f} (Safe solvency zone).")
            pts += 10
        elif altman_z["zone"] == "Distress":
            red_flags.append(f"Altman Z-Score {altman_z['score']:.2f} (Distress risk zone).")
            pts -= 22

    if roic_pct is not None:
        if roic_pct >= 15.0:
            green_flags.append(f"High ROIC of {roic_pct:.1f}% (strong capital compounding).")
            pts += 12
        elif roic_pct < 0:
            red_flags.append(f"Negative ROIC ({roic_pct:.1f}%) — operating losses vs invested capital.")
            pts -= 10

    if sloan_accruals_pct is not None:
        if sloan_accruals_pct <= -2.0:
            green_flags.append(f"Conservative accruals ({sloan_accruals_pct:+.1f}% of assets — cash exceeds GAAP earnings).")
            pts += 6
        elif sloan_accruals_pct > 10.0:
            red_flags.append(f"Elevated Sloan accruals ({sloan_accruals_pct:+.1f}% of assets — earnings outpacing cash).")
            pts -= 12

    if true_fcf_margin_pct is not None:
        if true_fcf_margin_pct >= 15.0:
            green_flags.append(f"True FCF margin (ex-SBC) of {true_fcf_margin_pct:.1f}%.")
            pts += 8
        elif true_fcf_margin_pct < 0 and (ttm_fcf or 0) > 0:
            red_flags.append(f"SBC exceeds FCF — True FCF margin is {true_fcf_margin_pct:.1f}%.")
            pts -= 8

    if share_dilution_yoy_pct is not None:
        if share_dilution_yoy_pct <= -1.0:
            green_flags.append(f"Share count shrinking ({share_dilution_yoy_pct:.2f}% YoY net buybacks).")
            pts += 6
        elif share_dilution_yoy_pct > 4.0:
            red_flags.append(f"Heavy YoY share dilution ({share_dilution_yoy_pct:+.2f}%).")
            pts -= 8

    if current_ratio is not None and current_ratio < 1.0 and (ttm_fcf is not None and ttm_fcf < 0):
        red_flags.append(f"Tight liquidity: Current Ratio {current_ratio:.2f}x alongside negative FCF.")
        pts -= 12

    if dso_delta is not None and dso_delta > 12.0:
        red_flags.append(f"Receivables stretching: DSO rose +{dso_delta:.1f} days YoY.")
        pts -= 6

    if goodwill_intangibles_pct is not None and goodwill_intangibles_pct >= 45.0:
        red_flags.append(f"Heavy M&A balance sheet: Goodwill & Intangibles are {goodwill_intangibles_pct:.1f}% of assets.")
        pts -= 5

    score_100 = int(round(_clamp(pts)))
    if score_100 >= 85:
        grade = "A+"
    elif score_100 >= 75:
        grade = "A"
    elif score_100 >= 62:
        grade = "B"
    elif score_100 >= 48:
        grade = "C"
    else:
        grade = "D"

    return {
        "available": any(v is not None for v in (current_ratio, roic_pct, debt_to_equity, sloan_accruals_pct, altman_z["score"])),
        "period_end": latest_q.get("date"),
        "score_100": score_100,
        "grade": grade,
        "liquidity": {
            "current_ratio": current_ratio,
            "quick_ratio": quick_ratio,
            "interest_coverage_x": interest_coverage_x,
            "cash_runway_quarters": cash_runway_quarters,
            "goodwill_intangibles_pct_assets": goodwill_intangibles_pct,
        },
        "leverage": {
            "debt_to_equity": debt_to_equity,
            "debt_to_assets_pct": debt_to_assets_pct,
            "net_debt_to_ebitda": net_debt_to_ebitda,
            "ttm_ebitda": ttm_ebitda,
        },
        "efficiency": {
            "roic_pct": roic_pct,
            "roe_pct": roe_pct,
            "roa_pct": roa_pct,
            "asset_turnover_x": asset_turnover_x,
        },
        "quality": {
            "ocf_to_ni_x": ocf_to_ni_x,
            "fcf_to_ni_x": fcf_to_ni_x,
            "sloan_accruals_pct": sloan_accruals_pct,
            "true_fcf_margin_pct": true_fcf_margin_pct,
            "share_dilution_yoy_pct": share_dilution_yoy_pct,
            "dso_days": dso_days,
            "dso_yoy_delta_days": dso_delta,
            "dio_days": dio_days,
            "dio_yoy_delta_days": dio_delta,
        },
        "piotroski": {
            "score": p_score,
            "evaluated": p_eval,
            "verdict": p_verdict,
            "criteria": criteria,
        },
        "altman_z": altman_z,
        "green_flags": green_flags,
        "red_flags": red_flags,
    }


def _compute_dual_timing_and_lenses(
    info: dict[str, Any],
    tech: dict[str, Any],
    business: dict[str, Any],
    macro_analysis: dict[str, Any],
    earnings_pb: dict[str, Any],
    unclaimed: dict[str, Any],
    peer_pulse: dict[str, Any],
    insiders: dict[str, Any],
    anomalies: dict[str, Any],
    val_bands: dict[str, Any],
    rev_dcf: dict[str, Any],
    risk_profile: dict[str, Any],
    politicians: dict[str, Any] | None = None,
    accounting: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], dict[str, Any], list[dict[str, Any]], dict[str, Any]]:
    moat = business["competitive_moat"]
    ue = business["unit_economics"]
    rm = business["rate_cashflow_mechanics"]

    # Quant Feedback #3: 52-Week High x Core Quality Synthesis
    core_strong = (
        (ue.get("revenue_growth_yoy_pct") or 0) >= 8.0
        and (ue.get("ttm_fcf") is None or (ue.get("ttm_fcf") or 0) > 0)
        and (moat.get("gm_spread_pp") is None or moat["gm_spread_pp"] >= -5.0)
        and unclaimed.get("verdict") != "decelerating"
    )
    from_52h = tech.get("pct_from_52w_high")
    if from_52h is not None and from_52h >= -6.0:
        if core_strong and (not moat.get("peer_pe_premium_flag")):
            q_52 = {
                "quadrant": "healthy_breakout",
                "label": "Healthy Breakout",
                "explanation": "Near 52-week highs backed by strong core quality, competitive margins, and intact order book — high price alone is NOT a sell trigger.",
            }
        else:
            q_52 = {
                "quadrant": "stretched_caution",
                "label": "Stretched Near 52W High",
                "explanation": "Near 52-week highs while valuation carries a premium or core quality/backlog shows soft spots — tighten discipline & consider trimming.",
            }
    elif from_52h is not None and from_52h <= -20.0:
        if core_strong:
            q_52 = {
                "quadrant": "value_pullback",
                "label": "Quality Pullback",
                "explanation": f"Down {abs(from_52h):.1f}% from 52W high while core margins, FCF, and order book remain healthy — constructive buy-zone setup.",
            }
        else:
            q_52 = {
                "quadrant": "falling_knife",
                "label": "Weakness + Deteriorating Core",
                "explanation": f"Down {abs(from_52h):.1f}% from 52W high alongside softer growth/backlog/margins — avoid catching early until core stabilizes.",
            }
    else:
        q_52 = {
            "quadrant": "mid_range",
            "label": "Mid-Range Consolidation",
            "explanation": f"Trading {abs(from_52h or 0):.1f}% below 52W high. Watch order book & peer margin trends for next inflection.",
        }

    # --- 5 QUANTITATIVE LENSES (inspired by virattt/ai-hedge-fund) ---
    # 1. Core Business & Moat (Buffett / Quality)
    moat_buy, moat_sell = 50.0, 40.0
    m_notes = []
    if moat.get("cost_verdict") == "advantage":
        moat_buy += 20; moat_sell -= 15
        m_notes.append(f"COGS edge ({moat['cogs_spread_pp']:+.1f} pp vs peers).")
    elif moat.get("cost_verdict") == "disadvantage":
        moat_buy -= 15; moat_sell += 18
        m_notes.append(f"Heavier COGS ({moat['cogs_spread_pp']:+.1f} pp vs peers).")
    if (ue.get("fcf_margin_pct") or 0) >= 15:
        moat_buy += 15; moat_sell -= 10
        m_notes.append(f"Strong FCF margin ({ue['fcf_margin_pct']:.1f}%).")
    elif ue.get("fcf_margin_pct") is not None and ue["fcf_margin_pct"] < 0:
        moat_buy -= 20; moat_sell += 20
        m_notes.append("Negative FCF margin.")
    if (ue.get("gross_margin_delta_yoy_pp") or 0) < -2.0:
        moat_sell += 14
        m_notes.append(f"Gross margin slipped {ue['gross_margin_delta_yoy_pp']:.1f} pp YoY.")

    if accounting and accounting.get("available"):
        eff = accounting.get("efficiency", {})
        qual = accounting.get("quality", {})
        liq = accounting.get("liquidity", {})
        pio = accounting.get("piotroski", {})
        az = accounting.get("altman_z", {})
        if eff.get("roic_pct") is not None and eff["roic_pct"] >= 15.0:
            moat_buy += 10; moat_sell -= 8
            m_notes.append(f"Strong ROIC ({eff['roic_pct']:.1f}%).")
        if pio.get("evaluated", 0) >= 6:
            if pio["score"] >= 7:
                moat_buy += 10; moat_sell -= 8
                m_notes.append(f"Piotroski F-Score {pio['score']}/9.")
            elif pio["score"] <= 3:
                moat_sell += 14; moat_buy -= 12
                m_notes.append(f"Weak Piotroski F-Score ({pio['score']}/9).")
        if az.get("applicable") and az.get("zone") == "Distress":
            moat_sell += 18; moat_buy -= 18
            m_notes.append(f"Altman Z-Score Distress ({az['score']:.2f}).")
        if qual.get("sloan_accruals_pct") is not None and qual["sloan_accruals_pct"] > 10.0:
            moat_sell += 10; moat_buy -= 8
            m_notes.append(f"High accrual risk ({qual['sloan_accruals_pct']:.1f}% of assets).")
        if qual.get("share_dilution_yoy_pct") is not None and qual["share_dilution_yoy_pct"] > 4.0:
            moat_sell += 6
            m_notes.append(f"Heavy share dilution (+{qual['share_dilution_yoy_pct']:.1f}% YoY).")
        if liq.get("current_ratio") is not None and liq["current_ratio"] < 1.0 and (ue.get("ttm_fcf") or 0) < 0:
            moat_sell += 10; moat_buy -= 8
            m_notes.append("Tight liquidity (Current Ratio < 1.0x with cash burn).")

    # 2. Growth & Order Book (Lynch)
    gr_buy, gr_sell = 45.0, 45.0
    g_notes = []
    rg = ue.get("revenue_growth_yoy_pct")
    if rg is not None:
        if rg >= 25: gr_buy += 22; gr_sell -= 14; g_notes.append(f"Fast revenue growth ({rg:+.1f}% YoY).")
        elif rg >= 10: gr_buy += 10; g_notes.append(f"Steady growth ({rg:+.1f}% YoY).")
        elif rg < 0: gr_buy -= 25; gr_sell += 25; g_notes.append(f"Shrinking sales ({rg:+.1f}% YoY).")
    if unclaimed.get("verdict") == "building":
        gr_buy += 20; gr_sell -= 18; g_notes.append("Order book (RPO) outpacing revenue.")
    elif unclaimed.get("verdict") == "decelerating":
        gr_buy -= 18; gr_sell += 24; g_notes.append("Order book lagging revenue growth.")

    # 3. Valuation & Margin of Safety (Graham / Reverse DCF)
    va_buy, va_sell = 50.0, 45.0
    v_notes = []
    if rev_dcf.get("available") and rg is not None:
        gap = rev_dcf["implied_10y_growth_pct"] - rg
        if gap > 10: va_sell += 26; va_buy -= 22; v_notes.append(f"Priced for {rev_dcf['implied_10y_growth_pct']:.1f}% 10Y growth (vs {rg:.1f}% actual).")
        elif gap > 0: va_sell += 10; v_notes.append(f"Implied 10Y growth {rev_dcf['implied_10y_growth_pct']:.1f}% slightly above actual.")
        else: va_buy += 22; va_sell -= 18; v_notes.append(f"Implied 10Y growth ({rev_dcf['implied_10y_growth_pct']:.1f}%) below current pace.")
    if moat.get("peer_pe_premium_flag"):
        va_sell += 18; va_buy -= 14
        v_notes.append(f"Fwd P/E is {moat['fpe_vs_peer_ratio']:.2f}x peer median (>1.5x warning).")
    if val_bands.get("available"):
        pct_b = val_bands["current_percentile"]
        if pct_b >= 80: va_sell += 14; va_buy -= 12; v_notes.append(f"P/S in {pct_b:.0f}th 5Y percentile.")
        elif pct_b <= 25: va_buy += 16; va_sell -= 14; v_notes.append(f"P/S in cheap {pct_b:.0f}th 5Y percentile.")

    # 4. Technicals, Trend & Anomalies (Druckenmiller)
    te_buy, te_sell = 48.0, 42.0
    t_notes = []
    if q_52["quadrant"] == "healthy_breakout":
        te_buy += 12; te_sell += 2; t_notes.append("Healthy 52W breakout backed by core quality.")
    elif q_52["quadrant"] == "stretched_caution":
        te_sell += 22; te_buy -= 18; t_notes.append("Stretched near 52W high without margin-of-safety.")
    elif q_52["quadrant"] == "value_pullback":
        te_buy += 22; te_sell -= 16; t_notes.append("Quality pullback >20% off 52W high.")
    rsi = tech.get("rsi14")
    if rsi is not None:
        if rsi >= 72: te_sell += 20; te_buy -= 15; t_notes.append(f"Overbought RSI ({rsi:.0f}).")
        elif rsi <= 33: te_buy += 20; te_sell -= 15; t_notes.append(f"Oversold RSI ({rsi:.0f}).")
    if anomalies.get("recent_count_30d", 0) > 0:
        if anomalies.get("latest_kind") == "distribution":
            te_sell += 10; t_notes.append("Recent ML distribution volume spike.")
        elif anomalies.get("latest_kind") == "accumulation":
            te_buy += 10; t_notes.append("Recent ML accumulation volume spike.")

    # 5. Catalysts, Insiders & Macro Risk
    ca_buy, ca_sell = 50.0, 38.0
    c_notes = []
    nxt = earnings_pb["next_earnings"]
    pb = earnings_pb["summary"]
    if nxt.get("is_imminent"):
        ca_sell += 18; c_notes.append(f"Earnings imminent (~{nxt['days_away']}d).")
    if pb.get("sell_the_news_flag"):
        ca_sell += 16; c_notes.append("Sell-the-news earnings history.")
    ins_sig = insiders.get("signal")
    if ins_sig == "cluster_buying":
        ca_buy += 24; ca_sell -= 18; c_notes.append("Form 4 cluster insider buying.")
    elif ins_sig == "cluster_selling":
        ca_sell += 16; ca_buy -= 10; c_notes.append("Form 4 cluster insider selling.")
    elif ins_sig == "net_selling":
        ca_sell += 6; c_notes.append("Net Form 4 selling (verify 10b5-1).")
    if risk_profile.get("stress_downside_20d_pct") and risk_profile["stress_downside_20d_pct"] >= 18:
        ca_sell += 6; c_notes.append(f"20D 10th-pct downside stress: -{risk_profile['stress_downside_20d_pct']:.1f}%.")
    if politicians:
        pol_sig = politicians.get("signal")
        if pol_sig == "bipartisan_buying":
            ca_buy += 6; ca_sell -= 4; c_notes.append("Bipartisan US Congress buying disclosed (note STOCK Act filing lag).")
        elif pol_sig == "bipartisan_selling":
            ca_sell += 5; ca_buy -= 3; c_notes.append("Bipartisan US Congress selling disclosed (note STOCK Act filing lag).")

    def _lens(name: str, subtitle: str, b: float, s: float, notes: list[str]) -> dict[str, Any]:
        bc, sc = round(_clamp(b)), round(_clamp(s))
        if sc >= 66 and sc > bc + 10: sig = "Sell"
        elif sc >= 56 and sc >= bc: sig = "Trim"
        elif bc >= 66 and bc > sc + 10: sig = "Buy"
        else: sig = "Hold"
        return {
            "name": name,
            "subtitle": subtitle,
            "signal": sig,
            "score_buy": bc,
            "score_sell": sc,
            "rationale": " ".join(notes) or "Signals are balanced.",
        }

    lenses = [
        _lens("Core Business & Moat", "Buffett / Quality", moat_buy, moat_sell, m_notes),
        _lens("Order Book & Growth", "Lynch / Durability", gr_buy, gr_sell, g_notes),
        _lens("Valuation & Safety", "Graham / Reverse DCF", va_buy, va_sell, v_notes),
        _lens("Trend & Anomalies", "Druckenmiller / Flow", te_buy, te_sell, t_notes),
        _lens("Catalysts & Insiders", "Form 4 / Earnings / Risk", ca_buy, ca_sell, c_notes),
    ]

    # Build 6-pillar Sell Readiness + Dual Buy Readiness (respecting <10% cash materiality gate!)
    macro_s = 45.0
    macro_notes = []
    if macro_analysis.get("available"):
        snap = macro_analysis["snapshot"]
        cur_reg = snap.get("rate_regime") or ""
        prefix = cur_reg.split(" ")[0]
        match_r = next((r for r in macro_analysis["rate_regimes"] if r["regime"].startswith(prefix)), None)
        if match_r and match_r.get("median_monthly_pct") is not None and match_r["months"] >= 3:
            if match_r["median_monthly_pct"] < -0.5:
                macro_s += 18; macro_notes.append(f"'{match_r['regime']}' median {match_r['median_monthly_pct']:+.1f}%/mo ({match_r.get('vs_spx_median_pct', 0):+.1f}pp vs S&P).")
            elif match_r["median_monthly_pct"] > 2.5:
                macro_s -= 14; macro_notes.append(f"'{match_r['regime']}' median {match_r['median_monthly_pct']:+.1f}%/mo ({match_r.get('vs_spx_median_pct', 0):+.1f}pp vs S&P).")
        # ONLY apply cash-rate tailwind adjustment if cash >= 10% of total assets!
        if rm.get("cash_is_material") and rm.get("rate_cashflow_effect") == "tailwind" and (snap.get("effr") or 0) >= 3.5:
            macro_s -= 5
            macro_notes.append(f"Secondary treasury cushion ({rm.get('cash_pct_of_assets'):.1f}% of assets).")
        elif not rm.get("cash_is_material"):
            macro_notes.append("Treasury cash <10% of assets (excluded).")
        if (snap.get("vix") or 0) >= 24:
            macro_s += 10; macro_notes.append(f"Elevated VIX ({snap['vix']:.1f}).")

    pillars = [
        {"key": "valuation", "label": "Valuation & Peer Premium", "weight": 20, "score": round(_clamp(va_sell)), "summary": " ".join(v_notes) or "Valuation within normal range."},
        {"key": "moat_costs", "label": "Core Moat & Accounting", "weight": 15, "score": round(_clamp(moat_sell)), "summary": " ".join(m_notes) or "Margins & balance sheet inline with peers."},
        {"key": "technicals", "label": "52W High × Quality & Flow", "weight": 20, "score": round(_clamp(te_sell)), "summary": " ".join(t_notes) or "Price action balanced."},
        {"key": "earnings", "label": "Earnings & Form 4 Risk", "weight": 20, "score": round(_clamp(ca_sell)), "summary": " ".join(c_notes) or "No acute event crowding."},
        {"key": "backlog", "label": "Order Book / RPO Health", "weight": 15, "score": round(_clamp(gr_sell)), "summary": " ".join(g_notes) or "Order book tracking revenue."},
        {"key": "macro", "label": "Macro & Rate Regime", "weight": 10, "score": round(_clamp(macro_s)), "summary": " ".join(macro_notes) or "Balanced macro backdrop."},
    ]

    sell_score = round(sum(p["score"] * (p["weight"] / 100.0) for p in pillars))
    buy_score = round(
        0.25 * _clamp(moat_buy)
        + 0.25 * _clamp(gr_buy)
        + 0.20 * _clamp(va_buy)
        + 0.15 * _clamp(te_buy)
        + 0.15 * _clamp(ca_buy)
    )

    if sell_score >= 76:
        tier, color, zone = "High-Conviction Exit Review", "rose", "High-Conviction Exit Review"
        action = "Valuation, momentum, and risk pillars are stretched. Execute your written exit discipline — consider trimming or tightening ATR stops."
    elif sell_score >= 60:
        tier, color, zone = "Consider Partial Trim", "amber", "Consider Partial Trim"
        action = "Risk/reward leans asymmetric. If your target return has been reached, discipline favors trimming a tranche (20–35%)."
    elif buy_score >= 68 and sell_score < 48:
        tier, color, zone = "Strong Buy Zone", "emerald", "Strong Buy Zone"
        action = "Strong core quality, intact order book, and attractive entry cushion align across multiple lenses."
    elif buy_score >= 58 and sell_score < 54:
        tier, color, zone = "Accumulate / Constructive", "emerald", "Accumulate"
        action = "Fundamentals and entry valuation tilt constructive; scaling in gradually manages short-term volatility."
    else:
        tier, color, zone = "Hold / Monitor", "slate", "Hold / Monitor"
        action = "Balanced signals. Hold core conviction if your risk appetite allows volatility; check your personal return target & ATR stops."

    watchouts = [f"{p['label']} ({p['score']}/100): {p['summary']}" for p in sorted(pillars, key=lambda x: x["score"], reverse=True)[:3]]

    sell_readiness = {
        "score": int(sell_score),
        "tier": tier,
        "color": color,
        "action_guidance": action,
        "pillars": pillars,
        "patterns_to_watch": watchouts,
    }
    buy_readiness = {
        "score": int(buy_score),
        "action_zone": zone,
        "bull_signals": [l["name"] + ": " + l["rationale"] for l in lenses if l["signal"] == "Buy" or l["score_buy"] >= 62][:3],
    }
    return sell_readiness, buy_readiness, lenses, q_52


def _compute_monte_carlo_cone(prices: list[dict[str, Any]], atr_stop: float | None) -> dict[str, Any]:
    """Deterministic Student-t Monte Carlo 90-day (~63 trading days) probability cone."""
    if len(prices) < 60:
        return {"available": False, "points": []}
    closes = np.array([float(p["close"]) for p in prices[-252:]], dtype=float)
    last_px = float(closes[-1])
    log_rets = np.diff(np.log(np.maximum(closes, 1e-6)))
    # Conservatively shrink drift toward 0 so recent spikes aren't blindly extrapolated
    mu = float(np.mean(log_rets)) * 0.3
    sigma = float(np.std(log_rets, ddof=1))
    if sigma <= 1e-6:
        return {"available": False, "points": []}

    n_paths = 2000
    horizon = 63
    rng = np.random.default_rng(42)
    df = 5.0
    # Student-t scaled to unit variance: std(t_df) = sqrt(df/(df-2))
    scale = math.sqrt((df - 2.0) / df)
    shocks = rng.standard_t(df, size=(n_paths, horizon)) * scale
    sim_rets = mu + sigma * shocks
    paths = last_px * np.exp(np.cumsum(sim_rets, axis=1))
    paths = np.column_stack([np.full(n_paths, last_px), paths])

    sample_days = [0, 5, 10, 15, 21, 28, 35, 42, 49, 56, 63]
    points = []
    for d in sample_days:
        col = paths[:, d]
        points.append(
            {
                "day": d,
                "label": "Now" if d == 0 else f"+{d}d",
                "p10": round(float(np.percentile(col, 10)), 2),
                "p25": round(float(np.percentile(col, 25)), 2),
                "p50": round(float(np.percentile(col, 50)), 2),
                "p75": round(float(np.percentile(col, 75)), 2),
                "p90": round(float(np.percentile(col, 90)), 2),
            }
        )

    final = paths[:, -1]
    prob_up15 = round(float(np.mean(final >= last_px * 1.15) * 100.0), 1)
    prob_dn15 = round(float(np.mean(final <= last_px * 0.85) * 100.0), 1)
    prob_hit_atr = None
    if atr_stop and atr_stop > 0 and atr_stop < last_px:
        prob_hit_atr = round(float(np.mean(np.min(paths, axis=1) <= atr_stop) * 100.0), 1)

    return {
        "available": True,
        "paths": n_paths,
        "horizon_days": horizon,
        "current_price": round(last_px, 2),
        "atr_stop": round(atr_stop, 2) if atr_stop else None,
        "prob_up_15pct": prob_up15,
        "prob_down_15pct": prob_dn15,
        "prob_hit_atr_stop_pct": prob_hit_atr,
        "p10_90d": points[-1]["p10"],
        "p50_90d": points[-1]["p50"],
        "p90_90d": points[-1]["p90"],
        "points": points,
    }


def _score_news_sentiment(news_items: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Lightweight financial lexicon headline sentiment scorer (FinGPT-inspired zero-GPU fallback)."""
    pos_words = {
        "beat", "beats", "surge", "surges", "surging", "soar", "soars", "rally", "rallies", "upgrade",
        "upgraded", "outperform", "buy", "bullish", "record", "raises", "raised", "growth", "accelerat",
        "strong", "profit", "wins", "win", "deal", "contract", "partnership", "breakout", "gains", "gain",
    }
    neg_words = {
        "miss", "misses", "missed", "plunge", "plunges", "drop", "drops", "fall", "falls", "downgrade",
        "downgraded", "underperform", "sell", "bearish", "cuts", "cut", "lowers", "lowered", "slowdown",
        "slows", "warning", "lawsuit", "investigation", "outage", "breach", "loss", "decline", "weak",
    }
    annotated = []
    pos_c = neg_c = neu_c = 0
    total_score = 0.0
    for item in news_items:
        title = (item.get("title") or "").lower()
        tokens = set(title.replace(",", " ").replace(".", " ").replace(":", " ").replace("'", " ").split())
        p_hit = sum(1 for w in pos_words if w in tokens or any(t.startswith(w) for t in tokens if len(w) >= 6))
        n_hit = sum(1 for w in neg_words if w in tokens or any(t.startswith(w) for t in tokens if len(w) >= 6))
        raw = p_hit - n_hit
        if raw > 0:
            sent, sc = "positive", min(1.0, raw * 0.45)
            pos_c += 1
        elif raw < 0:
            sent, sc = "negative", max(-1.0, raw * 0.45)
            neg_c += 1
        else:
            sent, sc = "neutral", 0.0
            neu_c += 1
        total_score += sc
        annotated.append({**item, "sentiment": sent, "sentiment_score": round(sc, 2)})

    agg = round((total_score / len(annotated)) * 100.0) if annotated else 0
    label = "Bullish" if agg >= 18 else "Bearish" if agg <= -18 else "Neutral"
    return annotated, {
        "score_100": agg,
        "label": label,
        "positive_count": pos_c,
        "negative_count": neg_c,
        "neutral_count": neu_c,
    }


def _compute_stock_liquidity_sensitivity(
    prices: list[dict[str, Any]],
    monthly_net_liq: dict[str, float],
    symbol: str,
) -> dict[str, Any]:
    if not prices or not monthly_net_liq:
        return {"available": False}
    try:
        df_p = pd.DataFrame(prices)[["date", "close"]].copy()
        df_p["dt"] = pd.to_datetime(df_p["date"])
        df_p = df_p.set_index("dt").sort_index()
        stock_m = df_p["close"].resample("ME").last().dropna()
        stock_m.index = stock_m.index.strftime("%Y-%m")
        cur_ym = datetime.now(timezone.utc).strftime("%Y-%m")
        stock_ret = stock_m.pct_change() * 100.0
        stock_ret = stock_ret[stock_ret.index < cur_ym].dropna()

        liq_s = pd.Series(monthly_net_liq).sort_index()
        liq_chg = liq_s.pct_change() * 100.0
        liq_chg = liq_chg[liq_chg.index < cur_ym].dropna()

        joined = pd.concat({"ret": stock_ret, "liq": liq_chg}, axis=1).dropna()
        if len(joined) < 12 or joined["liq"].std() == 0:
            return {"available": False}

        corr = float(joined["ret"].corr(joined["liq"]))
        slope, _, _, p_val, _ = stats.linregress(joined["liq"].values, joined["ret"].values)
        if slope >= 2.0 and corr >= 0.2:
            label = "High-beta liquidity beneficiary"
        elif slope >= 0.7 and corr >= 0.1:
            label = "Moderate liquidity tailwind"
        elif slope <= -0.7 and corr <= -0.1:
            label = "Counter-liquidity / defensive"
        else:
            label = "Low direct liquidity sensitivity"

        return sanitize_json(
            {
                "available": True,
                "n_months": int(len(joined)),
                "corr_net_liq": round(corr, 2),
                "beta_per_1pct_liq": round(float(slope), 2),
                "p_value": round(float(p_val), 3),
                "label": label,
                "summary": (
                    f"{symbol} moved {float(slope):+.2f}%/mo per +1% jump in US Net Liquidity "
                    f"(corr {corr:+.2f}, p={float(p_val):.3f}, {len(joined)} completed months)."
                ),
            }
        )
    except Exception:
        return {"available": False}


def analyze_ticker(symbol: str, force_refresh: bool = False, portfolio_fast: bool = False) -> dict[str, Any]:
    sym = symbol.upper().strip()
    cache = get_cache()
    ck = f"analysis_v12_{sym}"
    pf_ck = f"pf_fast_v1_{sym}"
    if not force_refresh:
        cached = cache.get(ck)
        if cached:
            return cached
        if portfolio_fast:
            fast_cached = cache.get(pf_ck)
            if fast_cached:
                return fast_cached

    if portfolio_fast:
        macro = get_macro_bundle(force_refresh=False)
        market = fetch_stock_market_data(sym)
        # Never block fast portfolio/watchlist loads on live SEC EDGAR HTML scraping
        sec_cached = cache.get(f"sec_data_v5_{sym}")
        sec = sec_cached if (sec_cached and sec_cached.get("available")) else None
        liq_raw = get_liquidity_bundle(effr_latest=macro.get("snapshot", {}).get("effr"), force_refresh=False)
    else:
        with ThreadPoolExecutor(max_workers=4) as w1:
            f_macro = w1.submit(get_macro_bundle, force_refresh)
            f_mkt = w1.submit(fetch_stock_market_data, sym)
            f_sec = w1.submit(fetch_sec_financials, sym, force_refresh)
            f_liq = w1.submit(get_liquidity_bundle, None, force_refresh)
            macro = f_macro.result()
            market = f_mkt.result()
            sec = f_sec.result()
            liq_raw = f_liq.result()
    info = market["info"]

    if portfolio_fast:
        peer_pulse = {"available": False, "group_label": "Peers", "peers": [], "target": {}}
        politicians = {"available": False, "source": "", "signal": "neutral", "summary": "", "transactions": []}
    else:
        with ThreadPoolExecutor(max_workers=2) as wp:
            f_peers = wp.submit(
                fetch_peer_pulse,
                sym,
                info.get("sector"),
                info.get("industry"),
                industry_key=info.get("industry_key"),
                sector_key=info.get("sector_key"),
                quote_type=info.get("quote_type"),
            )
            f_pol = wp.submit(
                fetch_politician_trades,
                sym,
                company_name=info.get("shortName") or info.get("longName"),
                force_refresh=force_refresh,
            )
            peer_pulse = f_peers.result()
            politicians = f_pol.result()

    business = _build_quarters_and_business_model(info, sec, market["yf_quarters"], macro.get("monthly", []), peer_pulse)
    all_quarters = business.pop("all_quarters", [])

    technicals, risk_profile, seasonality = _compute_technicals_risk_and_seasonality(market["prices"], macro)
    price_series = technicals.pop("price_series", [])
    accounting = _compute_accounting_health(all_quarters, info, technicals.get("price"))

    anomalies = {"available": False, "recent_count_30d": 0, "anomalies": []} if portfolio_fast else _detect_ml_anomalies(market["prices"])
    macro_analysis = _compute_macro_analysis(market["prices"], macro, business["rate_cashflow_mechanics"], sym)
    sec_8k_dates = sec.get("earnings_8k_dates", []) if sec else []
    earnings_pb = _compute_earnings_playbook(market["prices"], market["earnings_history"], sec_8k_dates, market["calendar"])
    unclaimed = _compute_unclaimed_revenue(all_quarters)
    insiders = sec.get("insiders", {"available": False, "signal": "neutral", "transactions": []}) if sec else {"available": False, "signal": "neutral", "transactions": []}

    shares = info.get("shares_outstanding")
    if not shares and info.get("market_cap") and technicals["price"] > 0:
        shares = info["market_cap"] / technicals["price"]

    val_bands = _compute_valuation_bands(market["prices"], all_quarters, shares)
    rev_dcf = _compute_reverse_dcf(
        ev=info.get("enterprise_value"),
        ttm_rev=business["unit_economics"].get("ttm_revenue"),
        fcf_margin_pct=business["unit_economics"].get("fcf_margin_pct"),
        us10y=macro.get("snapshot", {}).get("us10y"),
        beta=info.get("beta"),
    )

    sell_readiness, buy_readiness, lenses, high_52w_synthesis = _compute_dual_timing_and_lenses(
        info=info,
        tech=technicals,
        business=business,
        macro_analysis=macro_analysis,
        earnings_pb=earnings_pb,
        unclaimed=unclaimed,
        peer_pulse=peer_pulse,
        insiders=insiders,
        anomalies=anomalies,
        val_bands=val_bands,
        rev_dcf=rev_dcf,
        risk_profile=risk_profile,
        politicians=politicians,
        accounting=accounting,
    )

    pit_filings = sec.get("point_in_time_filings", []) if sec else []
    if portfolio_fast:
        backtest = {"available": False}
        monte_carlo = {"available": False}
        ml_forecast = {"available": False}
        options_flow = {"available": False}
        earnings_tone = {"available": False}
        direction_30d = {"available": False}
        news_annotated, news_sentiment = _score_news_sentiment(market.get("news", [])[:5])
        news_sentiment["engine"] = "lexicon_fallback"
        wsp_neural: dict[str, Any] = {"available": False, "status": "skipped_fast"}
        liq_raw = get_liquidity_bundle(effr_latest=macro.get("snapshot", {}).get("effr"), force_refresh=False)
        stock_liq = {"available": False}
        liquidity_payload = {
            **{k: v for k, v in liq_raw.items() if k != "monthly_net_liq"},
            "stock_sensitivity": stock_liq,
        }
    else:
        next_ed = (earnings_pb.get("next_earnings") or {}).get("date")
        hv30 = risk_profile.get("ann_volatility_5y_pct")
        with ThreadPoolExecutor(max_workers=4) as w2:
            f_bt = w2.submit(run_point_in_time_backtest, market["prices"], pit_filings, macro.get("monthly", []))
            f_mc = w2.submit(_compute_monte_carlo_cone, market["prices"], technicals["atr_stops"].get("balanced"))
            f_ml = w2.submit(compute_conformal_price_target, market["prices"], macro.get("monthly", []), info.get("target_mean_price"))
            f_opt = w2.submit(fetch_options_flow, sym, technicals.get("price"), next_ed, hv30, force_refresh)
            backtest = f_bt.result()
            monte_carlo = f_mc.result()
            ml_forecast = f_ml.result()
            options_flow = f_opt.result()

        news_annotated, news_sentiment = _score_news_sentiment(market.get("news", []))
        news_sentiment["engine"] = "lexicon_fallback"

        # Single combined batched FinBERT WSP pass (headlines + SEC 10-Q + 8-K quotes/guidance, capped at 16)
        wsp_neural = {"available": False, "status": get_wsp_status().get("status", "idle")}
        earnings_tone = {"available": False}
        try:
            raw_news = list(market.get("news", []))[:6]
            raw_filing_sents = list((sec.get("filing_diff") or {}).get("new_sentences") or [])[:4] if sec else []
            e8k = (sec.get("earnings_8k_releases") or {}) if sec else {}
            lq = [(s, "quote") for s in (e8k.get("latest_quotes") or [])[:2]] if e8k.get("available") else []
            lg = [(s, "guidance") for s in (e8k.get("latest_guidance") or [])[:2]] if e8k.get("available") else []
            cur_8k_items = lq + lg
            pq_8k = [s for s in ((e8k.get("prior_quotes") or [])[:1] + (e8k.get("prior_guidance") or [])[:1])] if e8k.get("available") else []

            news_texts = [str(n.get("title") or "").strip() for n in raw_news if str(n.get("title") or "").strip()]
            sec_texts = [str(s).strip() for s in raw_filing_sents if str(s).strip()]
            e8k_cur_texts = [t for t, _ in cur_8k_items]
            all_batch = news_texts + sec_texts + e8k_cur_texts + pq_8k
            n1 = len(news_texts)
            n2 = n1 + len(sec_texts)
            n3 = n2 + len(e8k_cur_texts)

            wsp_res = score_texts_active(all_batch) if all_batch else None
            if wsp_res and wsp_res.get("items"):
                all_preds = wsp_res["items"]
                news_preds = all_preds[:n1]
                sec_preds = all_preds[n1:n2]
                cur_8k_preds = all_preds[n2:n3]
                pri_8k_preds = all_preds[n3:]
                if news_preds:
                    pos_c = sum(1 for p in news_preds if p["label"] == "positive")
                    neg_c = sum(1 for p in news_preds if p["label"] == "negative")
                    neu_c = sum(1 for p in news_preds if p["label"] == "neutral")
                    n_agg = round((sum(p["score"] for p in news_preds) / len(news_preds)) * 100.0)
                    news_label = "Bullish" if n_agg >= 16 else "Bearish" if n_agg <= -16 else "Neutral"
                    p_idx = 0
                    upgraded = []
                    for orig in news_annotated:
                        if p_idx < len(news_preds) and str(orig.get("title") or "").strip():
                            pr = news_preds[p_idx]
                            p_idx += 1
                            upgraded.append({
                                **orig,
                                "sentiment": pr["label"],
                                "sentiment_score": round(pr["score"], 2),
                                "p_positive": pr["positive"],
                                "p_negative": pr["negative"],
                                "p_neutral": pr["neutral"],
                                "engine": "finbert_wsp",
                            })
                        else:
                            upgraded.append(orig)
                    news_annotated = upgraded
                    news_sentiment = {
                        "score_100": n_agg,
                        "label": news_label,
                        "positive_count": pos_c,
                        "negative_count": neg_c,
                        "neutral_count": neu_c,
                        "engine": "finbert_wsp",
                        "model_id": wsp_res["model_id"],
                        "active_patch_name": wsp_res["active_patch_name"],
                    }
                sec_risk_100 = round((sum(p["negative"] for p in sec_preds) / len(sec_preds)) * 100.0) if sec_preds else None
                sec_score_100 = round((sum(p["score"] for p in sec_preds) / len(sec_preds)) * 100.0) if sec_preds else None
                wsp_neural = {
                    "available": True,
                    "status": "ready",
                    "model_id": wsp_res["model_id"],
                    "active_patch_name": wsp_res["active_patch_name"],
                    "news_score_100": news_sentiment["score_100"],
                    "filing_risk_100": sec_risk_100,
                    "filing_score_100": sec_score_100,
                    "headline_items": news_preds,
                    "filing_items": sec_preds,
                }
            else:
                cur_8k_preds = []
                pri_8k_preds = []

            if cur_8k_items:
                engine_8k = "finbert_wsp" if cur_8k_preds else "lexicon_fallback"
                if not cur_8k_preds:
                    lex_list, _ = _score_news_sentiment([{"title": t} for t in (e8k_cur_texts + pq_8k)])
                    cur_8k_preds = [
                        {"text": x["title"], "label": x["sentiment"], "positive": max(0.0, x["sentiment_score"]), "negative": max(0.0, -x["sentiment_score"]), "neutral": 0.5, "score": x["sentiment_score"]}
                        for x in lex_list[:len(e8k_cur_texts)]
                    ]
                    pri_8k_preds = [{"score": x["sentiment_score"]} for x in lex_list[len(e8k_cur_texts):]]
                latest_tone_100 = round((sum(p["score"] for p in cur_8k_preds) / len(cur_8k_preds)) * 100.0)
                prior_tone_100 = round((sum(p["score"] for p in pri_8k_preds) / len(pri_8k_preds)) * 100.0) if pri_8k_preds else None
                qoq_delta = (latest_tone_100 - prior_tone_100) if prior_tone_100 is not None else None
                posture = (
                    "Raised / Upbeat" if latest_tone_100 >= 25 else
                    "Reaffirmed / Steady" if latest_tone_100 >= 0 else
                    "Cautious / Hedging" if latest_tone_100 >= -20 else
                    "Defensive / Cut"
                )
                earnings_tone = {
                    "available": True,
                    "latest_date": e8k.get("latest_date"),
                    "latest_url": e8k.get("latest_url"),
                    "prior_date": e8k.get("prior_date"),
                    "engine": engine_8k,
                    "latest_tone_100": latest_tone_100,
                    "prior_tone_100": prior_tone_100,
                    "qoq_delta": qoq_delta,
                    "guidance_posture": posture,
                    "quotes": [
                        {
                            "text": p["text"],
                            "label": p["label"],
                            "positive": round(float(p["positive"]), 3),
                            "negative": round(float(p["negative"]), 3),
                            "kind": kind,
                        }
                        for p, (_, kind) in zip(cur_8k_preds, cur_8k_items)
                    ],
                }
        except Exception:
            pass

        stock_liq = _compute_stock_liquidity_sensitivity(market["prices"], liq_raw.get("monthly_net_liq", {}), sym)
        liquidity_payload = {
            **{k: v for k, v in liq_raw.items() if k != "monthly_net_liq"},
            "stock_sensitivity": stock_liq,
        }

        direction_30d = compute_30d_direction_probability(
            prices=market["prices"],
            macro_monthly=macro.get("monthly", []),
            spx_daily=macro.get("series", {}).get("spx", []),
            liquidity_weekly=liq_raw.get("weekly_series", []),
            pit_filings=pit_filings,
            live_context={
                "options_skew_25d_pct": options_flow.get("skew_25d_pct") if options_flow.get("available") else None,
                "earnings_tone_100": earnings_tone.get("latest_tone_100") if earnings_tone.get("available") else None,
                "news_score_100": news_sentiment.get("score_100"),
                "insider_signal": insiders.get("signal"),
            },
            use_tabpfn=True,
        )

    forward_eps = None
    if info.get("forward_pe") and info["forward_pe"] > 0:
        forward_eps = round(technicals["price"] / info["forward_pe"], 2)

    moat = business["competitive_moat"]
    what_if_defaults = {
        "price": technicals["price"],
        "shares_outstanding": shares,
        "enterprise_value": info.get("enterprise_value"),
        "net_cash": business["rate_cashflow_mechanics"].get("net_cash"),
        "cash_and_st": business["rate_cashflow_mechanics"].get("cash_and_st"),
        "cash_is_material": business["rate_cashflow_mechanics"].get("cash_is_material"),
        "ttm_revenue": business["unit_economics"].get("ttm_revenue"),
        "rev_growth_pct": business["unit_economics"].get("revenue_growth_yoy_pct") or 10.0,
        "fcf_margin_pct": business["unit_economics"].get("fcf_margin_pct") or 15.0,
        "wacc_pct": rev_dcf.get("assumed_wacc_pct") or 9.5,
        "implied_10y_growth_pct": rev_dcf.get("implied_10y_growth_pct"),
        "forward_eps": forward_eps,
        "forward_pe": round(info["forward_pe"], 1) if info.get("forward_pe") else None,
        "peer_pe_p25": moat.get("peer_fpe_p25") or 18.0,
        "peer_pe_median": moat.get("peer_median_forward_pe") or 25.0,
        "peer_pe_p75": moat.get("peer_fpe_p75") or 35.0,
        "ols_beta_10y": macro_analysis.get("ols", {}).get("beta_10y_per_100bps") if macro_analysis.get("available") else 0.0,
        "ols_beta_cpi": macro_analysis.get("ols", {}).get("beta_cpi_per_1pp") if macro_analysis.get("available") else 0.0,
        "stress_downside_5d_pct": risk_profile.get("stress_downside_5d_pct"),
        "stress_downside_20d_pct": risk_profile.get("stress_downside_20d_pct"),
        "stress_downside_60d_pct": risk_profile.get("stress_downside_60d_pct"),
        "worst_10pct_earnings_gap_pct": earnings_pb["summary"].get("worst_10pct_gap_pct"),
        "atr14": technicals.get("atr14"),
    }

    payload = sanitize_json(
        {
            "symbol": sym,
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "company": {
                "symbol": sym,
                "name": info.get("longName") or sym,
                "short_name": info.get("shortName") or sym,
                "sector": info.get("sector"),
                "industry": info.get("industry"),
                "category": info.get("category"),
                "quote_type": info.get("quote_type"),
                "exchange": info.get("exchange"),
                "country": info.get("country"),
                "currency": info.get("currency", "USD"),
                "website": info.get("website"),
                "employees": info.get("employees"),
            },
            "quote": {
                "price": technicals["price"],
                "day_change_pct": technicals["day_change_pct"],
                "market_cap": info.get("market_cap"),
                "enterprise_value": info.get("enterprise_value"),
                "trailing_pe": info.get("trailing_pe"),
                "forward_pe": info.get("forward_pe"),
                "price_to_sales": info.get("price_to_sales"),
                "ev_to_revenue": info.get("ev_to_revenue"),
                "ev_to_ebitda": info.get("ev_to_ebitda"),
                "peg_ratio": info.get("peg_ratio"),
                "beta": info.get("beta"),
                "dividend_yield_pct": round(info["dividend_yield"] * 100.0, 2) if info.get("dividend_yield") and info["dividend_yield"] < 1 else info.get("dividend_yield"),
                "fifty_two_week_high": technicals["high_52w"],
                "fifty_two_week_low": technicals["low_52w"],
                "target_mean_price": info.get("target_mean_price"),
                "target_high_price": info.get("target_high_price"),
                "target_low_price": info.get("target_low_price"),
                "recommendation_key": info.get("recommendation_key"),
                "analyst_count": info.get("analyst_count"),
                "short_percent_of_float_pct": round(info["short_percent_of_float"] * 100.0, 2) if info.get("short_percent_of_float") else None,
            },
            "sell_readiness": sell_readiness,
            "buy_readiness": buy_readiness,
            "multi_lens": lenses,
            "high_52w_synthesis": high_52w_synthesis,
            "business_model": business,
            "accounting": accounting,
            "technicals": technicals,
            "risk_profile": risk_profile,
            "valuation_bands": val_bands,
            "reverse_dcf": rev_dcf,
            "what_if_defaults": what_if_defaults,
            "anomalies": anomalies,
            "insiders": insiders,
            "politicians": politicians,
            "backtest": backtest,
            "monte_carlo": monte_carlo,
            "ml_forecast": ml_forecast,
            "direction_30d": direction_30d,
            "options_flow": options_flow,
            "earnings_tone": earnings_tone,
            "price_chart": {
                "prices": price_series,
                "milestones": macro.get("milestones", []),
                "macro_daily": {
                    "effr": macro.get("series", {}).get("effr", []),
                    "us10y": macro.get("series", {}).get("us10y", []),
                    "cpi_yoy": macro.get("series", {}).get("cpi_yoy", []),
                    "spx": macro.get("series", {}).get("spx", []),
                },
            },
            "macro_analysis": macro_analysis,
            "liquidity": liquidity_payload,
            "earnings_playbook": earnings_pb,
            "unclaimed_revenue": unclaimed,
            "peer_pulse": peer_pulse,
            "news": news_annotated,
            "news_sentiment": news_sentiment,
            "wsp_neural": wsp_neural,
            "seasonality": seasonality,
            "disclaimer": (
                "Fulcrum is for educational and analytical research only using public SEC EDGAR, NYFed, BLS, "
                "Capitol Trades (STOCK Act PTRs), ApeWisdom Reddit mentions, and market data. "
                "It is not personalized investment, tax, or financial advice."
            ),
        }
    )

    if portfolio_fast:
        cache.set(pf_ck, payload, PORTFOLIO_FAST_TTL)
    else:
        cache.set(ck, payload, ANALYSIS_TTL)
    return payload
