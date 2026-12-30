from __future__ import annotations

import csv
import hashlib
import io
import logging
import math
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from typing import Any

import numpy as np
import pandas as pd
import yfinance as yf
from scipy.optimize import minimize

from app.models import sanitize_json
from app.services.alerts import compute_tax_wash_sale_guard, evaluate_user_alerts, get_alert_settings
from app.services.auth import get_conn
from app.services.cache import get_cache
from app.services.factors import compute_portfolio_factors
from app.services.liquidity import get_liquidity_bundle

logger = logging.getLogger(__name__)
_pf_lock = threading.Lock()
_refreshing_users: set[int] = set()
_refreshing_watchlists: set[str] = set()
PORTFOLIO_DASH_TTL = 900  # 15 minutes fresh
PORTFOLIO_STALE_TTL = 24 * 3600  # 24 hours stale-while-revalidate
PORTFOLIO_OPT_TTL = 4 * 3600  # 4 hours
WATCHLIST_DASH_TTL = 600  # 10 minutes fresh
WATCHLIST_STALE_TTL = 24 * 3600


def invalidate_portfolio_cache(user_id: int, clear_stale: bool = False) -> None:
    try:
        cache = get_cache()
        cache.delete(f"pf_dash_v2_{user_id}")
        if clear_stale:
            cache.delete(f"pf_dash_stale_v2_{user_id}")
    except Exception:
        pass


def init_portfolio_db() -> None:
    with _pf_lock:
        with get_conn() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS portfolio_accounts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    provider TEXT NOT NULL DEFAULT 'manual',
                    external_id TEXT,
                    account_name TEXT NOT NULL,
                    owner_label TEXT NOT NULL DEFAULT 'Mine',
                    cash_balance REAL NOT NULL DEFAULT 0,
                    last_synced_at TEXT NOT NULL,
                    UNIQUE(user_id, provider, external_id),
                    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
                );
                CREATE TABLE IF NOT EXISTS portfolio_positions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    account_id INTEGER NOT NULL,
                    user_id INTEGER NOT NULL,
                    symbol TEXT NOT NULL,
                    quantity REAL NOT NULL,
                    avg_cost REAL,
                    market_value REAL,
                    unrealized_pl REAL,
                    entry_date TEXT,
                    target_return_pct REAL,
                    loss_limit_pct REAL,
                    updated_at TEXT NOT NULL,
                    UNIQUE(account_id, symbol),
                    FOREIGN KEY(account_id) REFERENCES portfolio_accounts(id) ON DELETE CASCADE,
                    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
                );
                CREATE TABLE IF NOT EXISTS user_watchlist (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    symbol TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    UNIQUE(user_id, symbol),
                    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
                );
                """
            )
            conn.commit()


def _parse_num(raw: str | None) -> float | None:
    if raw is None:
        return None
    s = raw.strip().replace("$", "").replace(",", "").replace("%", "").replace("+", "")
    if not s or s in ("--", "N/A", "n/a", "-"):
        return None
    if s.startswith("(") and s.endswith(")"):
        s = "-" + s[1:-1]
    try:
        return float(s)
    except ValueError:
        return None


def upsert_account_and_positions(
    user_id: int,
    provider: str,
    external_id: str,
    account_name: str,
    owner_label: str,
    cash_balance: float,
    positions: list[dict[str, Any]],
    replace_existing: bool = True,
) -> int:
    now_iso = datetime.now(timezone.utc).isoformat()
    with _pf_lock:
        with get_conn() as conn:
            row = conn.execute(
                "SELECT id FROM portfolio_accounts WHERE user_id = ? AND provider = ? AND external_id = ?",
                (user_id, provider, external_id),
            ).fetchone()
            if row:
                account_id = int(row["id"])
                conn.execute(
                    """
                    UPDATE portfolio_accounts
                    SET account_name = ?, owner_label = ?, cash_balance = ?, last_synced_at = ?
                    WHERE id = ? AND user_id = ?
                    """,
                    (account_name, owner_label, float(cash_balance or 0.0), now_iso, account_id, user_id),
                )
            else:
                cur = conn.execute(
                    """
                    INSERT INTO portfolio_accounts (user_id, provider, external_id, account_name, owner_label, cash_balance, last_synced_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (user_id, provider, external_id, account_name, owner_label, float(cash_balance or 0.0), now_iso),
                )
                account_id = int(cur.lastrowid)

            if replace_existing:
                conn.execute("DELETE FROM portfolio_positions WHERE account_id = ? AND user_id = ?", (account_id, user_id))

            for p in positions:
                sym = str(p.get("symbol", "")).upper().strip()
                qty = float(p.get("quantity") or 0.0)
                if not sym or qty <= 0:
                    continue
                conn.execute(
                    """
                    INSERT INTO portfolio_positions (account_id, user_id, symbol, quantity, avg_cost, market_value, unrealized_pl, entry_date, target_return_pct, loss_limit_pct, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(account_id, symbol) DO UPDATE SET
                        quantity = excluded.quantity,
                        avg_cost = excluded.avg_cost,
                        market_value = excluded.market_value,
                        unrealized_pl = excluded.unrealized_pl,
                        updated_at = excluded.updated_at
                    """,
                    (
                        account_id,
                        user_id,
                        sym,
                        qty,
                        p.get("avg_cost"),
                        p.get("market_value"),
                        p.get("unrealized_pl"),
                        p.get("entry_date"),
                        p.get("target_return_pct"),
                        p.get("loss_limit_pct"),
                        now_iso,
                    ),
                )
            conn.commit()
    return account_id


def import_schwab_csv(
    user_id: int,
    csv_text: str,
    default_account_name: str = "Schwab Account",
    owner_label: str = "Mine",
) -> dict[str, Any]:
    """
    Parse official Charles Schwab Positions CSV (supports BOTH single-account and multi-account 'All Accounts' exports).
    """
    lines = csv_text.lstrip("\ufeff").splitlines()
    if not lines:
        raise ValueError("CSV file is empty.")

    sections: list[dict[str, Any]] = []
    cur_name = default_account_name.strip() or "Schwab Account"
    cur_headers: list[str] | None = None
    cur_rows: list[list[str]] = []

    def _flush_section() -> None:
        nonlocal cur_headers, cur_rows
        if cur_headers and cur_rows:
            sections.append({"name": cur_name, "headers": cur_headers, "rows": cur_rows})
        cur_headers = None
        cur_rows = []

    reader = csv.reader(io.StringIO("\n".join(lines)))
    for row in reader:
        if not row or all(not c.strip() for c in row):
            continue
        first = row[0].strip()

        # Skip Schwab's top summary banner
        if first.lower().startswith("positions for account"):
            _flush_section()
            m = re.search(r"Positions for account\s+(.+?)\s+as of", first, re.I)
            cur_name = m.group(1).strip() if m else default_account_name
            continue

        # Multi-account section banner (single non-empty cell that looks like an account label)
        non_empty = [c.strip() for c in row if c.strip()]
        if len(non_empty) == 1 and first.lower() not in ("symbol",):
            if "positions for" not in first.lower() and "account total" not in first.lower() and "total" != first.lower():
                _flush_section()
                cur_name = first
            continue

        # Detect header row
        lower_row = [c.strip().lower() for c in row]
        if "symbol" in lower_row and any("qty" in h or "quantity" in h for h in lower_row):
            _flush_section()
            cur_headers = lower_row
            continue

        if cur_headers is not None:
            cur_rows.append(row)

    _flush_section()

    if not sections:
        raise ValueError("Could not find Schwab 'Symbol' & 'Qty (Quantity)' columns in the uploaded CSV.")

    imported_accounts = []
    total_positions = 0

    for idx, sec in enumerate(sections):
        hdr = sec["headers"]

        def _col(*candidates: str) -> int | None:
            for cand in candidates:
                for i, h in enumerate(hdr):
                    if cand in h:
                        return i
            return None

        i_sym = _col("symbol")
        i_qty = _col("qty", "quantity")
        i_cost_total = _col("cost basis")
        i_price = _col("price")
        i_mkt = _col("mkt val", "market value")
        i_gain = _col("gain $", "gain/loss $", "unrealized")

        if i_sym is None or i_qty is None:
            continue

        cash_bal = 0.0
        pos_list: list[dict[str, Any]] = []
        for r in sec["rows"]:
            sym_raw = r[i_sym].strip() if i_sym < len(r) else ""
            sym_l = sym_raw.lower()
            if not sym_raw or "account total" in sym_l or sym_l == "positions total":
                continue
            if "cash & cash" in sym_l or "cash balance" in sym_l:
                mv = _parse_num(r[i_mkt]) if (i_mkt is not None and i_mkt < len(r)) else None
                if mv:
                    cash_bal += mv
                continue

            # Keep clean equity/ETF ticker symbols (skip option strings / junk)
            clean_sym = sym_raw.upper().replace("/", "-")
            if not re.match(r"^[A-Z]{1,6}(-[A-Z]{1,2})?$", clean_sym):
                continue
            qty = _parse_num(r[i_qty]) if i_qty < len(r) else None
            if qty is None or qty <= 0:
                continue
            mkt_val = _parse_num(r[i_mkt]) if (i_mkt is not None and i_mkt < len(r)) else None
            if mkt_val is None and i_price is not None and i_price < len(r):
                px = _parse_num(r[i_price])
                mkt_val = px * qty if px is not None else None
            cost_basis_total = _parse_num(r[i_cost_total]) if (i_cost_total is not None and i_cost_total < len(r)) else None
            avg_cost = (cost_basis_total / qty) if (cost_basis_total is not None and qty > 0) else None
            gain_val = _parse_num(r[i_gain]) if (i_gain is not None and i_gain < len(r)) else None
            if gain_val is None and mkt_val is not None and cost_basis_total is not None:
                gain_val = mkt_val - cost_basis_total

            pos_list.append(
                {
                    "symbol": clean_sym,
                    "quantity": round(qty, 4),
                    "avg_cost": round(avg_cost, 4) if avg_cost is not None else None,
                    "market_value": round(mkt_val, 2) if mkt_val is not None else None,
                    "unrealized_pl": round(gain_val, 2) if gain_val is not None else None,
                }
            )

        acct_name = sec["name"]
        ext_id = re.sub(r"[^a-z0-9]+", "_", acct_name.lower()).strip("_") or f"schwab_{idx + 1}"
        aid = upsert_account_and_positions(
            user_id=user_id,
            provider="schwab_csv",
            external_id=ext_id,
            account_name=acct_name,
            owner_label=owner_label,
            cash_balance=cash_bal,
            positions=pos_list,
            replace_existing=True,
        )
        imported_accounts.append({"id": aid, "account_name": acct_name, "positions": len(pos_list), "cash": round(cash_bal, 2)})
        total_positions += len(pos_list)

    if not imported_accounts:
        raise ValueError("No equity or ETF positions were parsed from the CSV.")
    return {"accounts_imported": imported_accounts, "total_positions": total_positions}


def create_manual_account(user_id: int, account_name: str, owner_label: str = "Mine", cash_balance: float = 0.0) -> int:
    ext_id = re.sub(r"[^a-z0-9]+", "_", account_name.lower()).strip("_") or "manual"
    return upsert_account_and_positions(
        user_id=user_id,
        provider="manual",
        external_id=ext_id,
        account_name=account_name.strip(),
        owner_label=owner_label.strip() or "Mine",
        cash_balance=cash_balance,
        positions=[],
        replace_existing=False,
    )


def upsert_manual_position(
    user_id: int,
    account_id: int,
    symbol: str,
    quantity: float,
    avg_cost: float | None = None,
    entry_date: str | None = None,
    target_return_pct: float | None = None,
    loss_limit_pct: float | None = None,
) -> None:
    sym = symbol.upper().strip()
    if not sym or quantity <= 0:
        raise ValueError("Valid symbol and positive quantity required.")
    now_iso = datetime.now(timezone.utc).isoformat()
    with _pf_lock:
        with get_conn() as conn:
            acct = conn.execute("SELECT id FROM portfolio_accounts WHERE id = ? AND user_id = ?", (account_id, user_id)).fetchone()
            if not acct:
                raise ValueError("Account not found.")
            conn.execute(
                """
                INSERT INTO portfolio_positions (account_id, user_id, symbol, quantity, avg_cost, entry_date, target_return_pct, loss_limit_pct, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(account_id, symbol) DO UPDATE SET
                    quantity = excluded.quantity,
                    avg_cost = excluded.avg_cost,
                    entry_date = excluded.entry_date,
                    target_return_pct = excluded.target_return_pct,
                    loss_limit_pct = excluded.loss_limit_pct,
                    updated_at = excluded.updated_at
                """,
                (account_id, user_id, sym, quantity, avg_cost, entry_date, target_return_pct, loss_limit_pct, now_iso),
            )
            conn.commit()


def delete_account(user_id: int, account_id: int) -> None:
    with _pf_lock:
        with get_conn() as conn:
            conn.execute("DELETE FROM portfolio_accounts WHERE id = ? AND user_id = ?", (account_id, user_id))
            conn.commit()


def delete_position(user_id: int, position_id: int) -> None:
    with _pf_lock:
        with get_conn() as conn:
            conn.execute("DELETE FROM portfolio_positions WHERE id = ? AND user_id = ?", (position_id, user_id))
            conn.commit()


def get_user_symbol_position(user_id: int, symbol: str) -> dict[str, Any]:
    sym = symbol.upper().strip()
    with _pf_lock:
        with get_conn() as conn:
            rows = conn.execute(
                """
                SELECT p.quantity, p.avg_cost, p.entry_date, p.target_return_pct, p.loss_limit_pct, a.account_name, a.owner_label
                FROM portfolio_positions p
                JOIN portfolio_accounts a ON a.id = p.account_id
                WHERE p.user_id = ? AND p.symbol = ?
                """,
                (user_id, sym),
            ).fetchall()
    if not rows:
        return {"held": False, "symbol": sym}
    total_qty = sum(float(r["quantity"]) for r in rows)
    cost_rows = [(float(r["quantity"]), float(r["avg_cost"])) for r in rows if r["avg_cost"] is not None]
    w_cost = (sum(q * c for q, c in cost_rows) / sum(q for q, _ in cost_rows)) if cost_rows else None
    entry_date = min((r["entry_date"] for r in rows if r["entry_date"]), default=None)
    return {
        "held": True,
        "symbol": sym,
        "shares": round(total_qty, 4),
        "avg_cost": round(w_cost, 2) if w_cost is not None else None,
        "entry_date": entry_date,
        "accounts": [f"{r['account_name']} ({r['owner_label']})" for r in rows],
    }


def _resolve_holding_sector(sym: str, res: dict[str, Any] | None) -> str:
    """Resolve accurate sector/asset-class labels for equities, ETFs, and commodity trusts."""
    s = sym.upper().strip()
    co = (res.get("company") or {}) if res else {}
    sec = (co.get("sector") or "").strip()
    if sec:
        return sec

    # Curated physical metals, miners, nuclear, grid, energy & broad ETFs
    exact_map: dict[str, str] = {
        "PHYS": "Precious Metals (Physical)",
        "PSLV": "Precious Metals (Physical)",
        "GLD": "Precious Metals (Physical)",
        "IAU": "Precious Metals (Physical)",
        "SLV": "Precious Metals (Physical)",
        "SGOL": "Precious Metals (Physical)",
        "SIVR": "Precious Metals (Physical)",
        "RING": "Metals & Mining ETF",
        "SLVR": "Metals & Mining ETF",
        "GDX": "Metals & Mining ETF",
        "GDXJ": "Metals & Mining ETF",
        "SIL": "Metals & Mining ETF",
        "SILJ": "Metals & Mining ETF",
        "COPX": "Metals & Mining ETF",
        "PICK": "Metals & Mining ETF",
        "NLR": "Nuclear & Uranium ETF",
        "URA": "Nuclear & Uranium ETF",
        "URNM": "Nuclear & Uranium ETF",
        "URNJ": "Nuclear & Uranium ETF",
        "GRID": "Infrastructure & Grid ETF",
        "IFRA": "Infrastructure & Grid ETF",
        "PAVE": "Infrastructure & Grid ETF",
        "IGF": "Infrastructure & Grid ETF",
        "UNG": "Energy & Commodities ETF",
        "USO": "Energy & Commodities ETF",
        "XLE": "Energy & Commodities ETF",
        "OIH": "Energy & Commodities ETF",
        "XOP": "Energy & Commodities ETF",
        "SPY": "Broad Market ETF",
        "VOO": "Broad Market ETF",
        "IVV": "Broad Market ETF",
        "VTI": "Broad Market ETF",
        "QQQ": "Broad Market ETF",
        "IWM": "Broad Market ETF",
        "DIA": "Broad Market ETF",
        "TLT": "Fixed Income ETF",
        "IEF": "Fixed Income ETF",
        "SHY": "Fixed Income ETF",
        "BND": "Fixed Income ETF",
        "AGG": "Fixed Income ETF",
        "HYG": "Fixed Income ETF",
        "LQD": "Fixed Income ETF",
        "SGOV": "Fixed Income ETF",
    }
    if s in exact_map:
        return exact_map[s]

    cat = (co.get("category") or "").strip()
    ind = (co.get("industry") or "").strip()
    blob = f"{co.get('name') or ''} {co.get('short_name') or ''} {cat} {ind}".lower()

    if any(k in blob for k in ("gold", "silver", "precious metal", "bullion", "platinum", "palladium")):
        return "Precious Metals ETF"
    if any(k in blob for k in ("uranium", "nuclear")):
        return "Nuclear & Uranium ETF"
    if any(k in blob for k in ("smart grid", "grid", "infrastructure")):
        return "Infrastructure & Grid ETF"
    if any(k in blob for k in ("natural gas", "crude oil", "oil", "energy", "commodit")):
        return "Energy & Commodities ETF"
    if any(k in blob for k in ("mining", "miners", "metals")):
        return "Metals & Mining ETF"
    if any(k in blob for k in ("real estate", "reit")):
        return "Real Estate"
    if any(k in blob for k in ("semiconductor", "cybersecurity", "software", "tech", "artificial intelligence")):
        return "Technology ETF"
    if any(k in blob for k in ("bond", "treasury", "fixed income", "high yield")):
        return "Fixed Income ETF"

    if cat:
        return f"ETF · {cat}"
    if ind:
        return ind
    return "Other"


def _optimize_portfolio(symbols: list[str], weights_cur: np.ndarray) -> tuple[dict[str, Any], pd.DataFrame | None]:
    """PyPortfolioOpt-style correlation matrix, portfolio volatility/Sharpe & SLSQP max-Sharpe weights."""
    if len(symbols) < 2:
        return {"available": False}, None
    try:
        top_syms = symbols[:60]
        data = yf.download(top_syms, period="1y", interval="1d", auto_adjust=True, progress=False)
        if data is None or data.empty:
            return {"available": False}, None
        closes = data["Close"] if isinstance(data.columns, pd.MultiIndex) else data[["Close"]]
        if not isinstance(data.columns, pd.MultiIndex) and len(top_syms) == 1:
            closes.columns = top_syms
        raw_rets = closes.pct_change()
        valid_cols = [
            s for s in top_syms
            if s in raw_rets.columns and int(raw_rets[s].notna().sum()) >= 10 and float(raw_rets[s].std() or 0.0) > 0
        ]
        if len(valid_cols) < 2:
            return {"available": False}, closes
        rets = raw_rets[valid_cols].dropna(how="all").fillna(0.0)
        if len(rets) < 20:
            return {"available": False}, closes

        w = np.array([weights_cur[symbols.index(s)] for s in valid_cols], dtype=float)
        w = w / max(w.sum(), 1e-9)

        mu = rets.mean().to_numpy() * 252.0
        cov = rets.cov().to_numpy() * 252.0
        rf = 0.04

        cur_ret = float(w @ mu)
        cur_vol = float(math.sqrt(max(w @ cov @ w, 1e-9)))
        cur_sharpe = (cur_ret - rf) / cur_vol if cur_vol > 1e-8 else 0.0

        # Correlation pairs >= 0.72
        corr_df = rets.corr()
        high_corr = []
        for i in range(len(valid_cols)):
            for j in range(i + 1, len(valid_cols)):
                r_val = float(corr_df.iloc[i, j])
                if r_val >= 0.72:
                    high_corr.append({"a": valid_cols[i], "b": valid_cols[j], "corr": round(r_val, 2)})
        high_corr.sort(key=lambda x: x["corr"], reverse=True)

        # SLSQP Max-Sharpe optimization (capped at 25% single position when >=4 stocks)
        n = len(valid_cols)
        max_w = 0.25 if n >= 4 else 0.55

        def _neg_sharpe(x: np.ndarray) -> float:
            p_ret = float(x @ mu)
            p_vol = float(math.sqrt(max(x @ cov @ x, 1e-9)))
            return -((p_ret - rf) / p_vol)

        x0 = np.ones(n) / n
        res = minimize(
            _neg_sharpe,
            x0,
            method="SLSQP",
            bounds=[(0.0, max_w)] * n,
            constraints=[{"type": "eq", "fun": lambda x: np.sum(x) - 1.0}],
        )
        opt_w = res.x if res.success else x0
        opt_vol = float(math.sqrt(max(opt_w @ cov @ opt_w, 1e-9)))
        opt_ret = float(opt_w @ mu)
        opt_sharpe = (opt_ret - rf) / opt_vol if opt_vol > 1e-8 else cur_sharpe

        allocation = [
            {
                "symbol": s,
                "current_pct": round(float(w[i]) * 100.0, 1),
                "optimal_pct": round(float(opt_w[i]) * 100.0, 1),
                "delta_pct": round(float(opt_w[i] - w[i]) * 100.0, 1),
            }
            for i, s in enumerate(valid_cols)
        ]

        return {
            "available": True,
            "portfolio_vol_pct": round(cur_vol * 100.0, 1),
            "portfolio_sharpe": round(cur_sharpe, 2),
            "optimal_vol_pct": round(opt_vol * 100.0, 1),
            "optimal_sharpe": round(opt_sharpe, 2),
            "high_correlation_pairs": high_corr[:6],
            "included_count": len(valid_cols),
            "total_holdings": len(symbols),
            "excluded_symbols": [s for s in top_syms if s not in valid_cols],
            "allocation": sorted(allocation, key=lambda x: x["current_pct"], reverse=True),
        }, closes
    except Exception:
        return {"available": False}, None


def _build_portfolio_dashboard(user_id: int, analyze_fn: Any, force_refresh: bool = False) -> dict[str, Any]:
    from app.services.schwab import (
        auto_sync_stale_connections,
        fetch_schwab_realtime_quotes,
        fetch_schwab_recent_trades,
        get_schwab_status,
    )

    cache = get_cache()
    dash_key = f"pf_dash_v2_{user_id}"
    stale_key = f"pf_dash_stale_v2_{user_id}"

    # Auto-sync any active Schwab login older than 15 minutes (or 60s on explicit Refresh)
    auto_synced = auto_sync_stale_connections(user_id, max_age_sec=60 if force_refresh else 900)

    with _pf_lock:
        with get_conn() as conn:
            accts = [
                dict(r)
                for r in conn.execute(
                    "SELECT id, provider, account_name, owner_label, cash_balance, last_synced_at FROM portfolio_accounts WHERE user_id = ? ORDER BY owner_label, account_name",
                    (user_id,),
                ).fetchall()
            ]
            pos_rows = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT p.id, p.account_id, p.symbol, p.quantity, p.avg_cost, p.market_value, p.unrealized_pl, a.account_name, a.owner_label
                    FROM portfolio_positions p
                    JOIN portfolio_accounts a ON a.id = p.account_id
                    WHERE p.user_id = ?
                    """,
                    (user_id,),
                ).fetchall()
            ]

    total_cash = sum(float(a["cash_balance"] or 0.0) for a in accts)
    if not pos_rows:
        return sanitize_json(
            {
                "accounts": accts,
                "holdings": [],
                "raw_positions": [],
                "summary": {
                    "total_value": round(total_cash, 2),
                    "equity_value": 0.0,
                    "cash_value": round(total_cash, 2),
                    "cash_pct": 100.0 if total_cash > 0 else 0.0,
                    "total_cost": 0.0,
                    "unrealized_pl": 0.0,
                    "unrealized_pl_pct": 0.0,
                    "top1_pct": 0.0,
                    "top3_pct": 0.0,
                    "imminent_earnings_count": 0,
                },
                "sector_weights": [],
                "optimizer": {"available": False},
            }
        )

    # Aggregate across all accounts (e.g. all 3 Schwab accounts)
    agg: dict[str, dict[str, Any]] = {}
    for p in pos_rows:
        sym = p["symbol"].upper()
        if sym not in agg:
            agg[sym] = {
                "symbol": sym,
                "shares": 0.0,
                "cost_sum": 0.0,
                "cost_qty": 0.0,
                "stored_mv": 0.0,
                "accounts": [],
            }
        q = float(p["quantity"])
        agg[sym]["shares"] += q
        if p["avg_cost"] is not None:
            agg[sym]["cost_sum"] += q * float(p["avg_cost"])
            agg[sym]["cost_qty"] += q
        if p["market_value"] is not None:
            agg[sym]["stored_mv"] += float(p["market_value"])
        agg[sym]["accounts"].append(f"{p['account_name']} ({p['owner_label']})")

    # Enrich each unique symbol sorted by market value (up to 60 holdings) with retry on transient errors
    unique_syms = [
        sym for sym, _ in sorted(agg.items(), key=lambda kv: kv[1]["stored_mv"], reverse=True)[:60]
    ]
    enriched_map: dict[str, dict[str, Any]] = {}

    def _enrich(s: str) -> tuple[str, dict[str, Any] | None]:
        for attempt in range(2):
            try:
                try:
                    return s, analyze_fn(s, portfolio_fast=True)
                except TypeError:
                    return s, analyze_fn(s)
            except Exception as exc:
                if attempt == 0:
                    time.sleep(0.4)
                    continue
                logger.warning("Portfolio enrichment failed for %s: %s", s, exc)
                return s, None
        return s, None

    with ThreadPoolExecutor(max_workers=6) as pool:
        futs = [pool.submit(_enrich, s) for s in unique_syms]
        for fut in as_completed(futs):
            s, res = fut.result()
            if res:
                enriched_map[s] = res

    # Real-time quote overlay via user's own Schwab Market Data token (zero public leak)
    rt_quotes = fetch_schwab_realtime_quotes(user_id, list(agg.keys()))
    quote_source = "schwab_realtime" if rt_quotes else "yahoo"

    holdings = []
    sector_totals: dict[str, float] = {}
    equity_val = 0.0
    total_cost = 0.0
    imminent_count = 0

    for sym, info in agg.items():
        res = enriched_map.get(sym)
        qty = info["shares"]
        avg_cost = (info["cost_sum"] / info["cost_qty"]) if info["cost_qty"] > 0 else None
        rt = rt_quotes.get(sym)
        price = rt["last"] if rt else (res["quote"]["price"] if res else (info["stored_mv"] / qty if qty > 0 else 0.0))
        day_chg = rt.get("day_change_pct") if rt else (res["quote"].get("day_change_pct") if res else None)
        mv = qty * price if price else info["stored_mv"]
        cost_tot = qty * avg_cost if avg_cost is not None else 0.0
        pl = (mv - cost_tot) if avg_cost is not None else None
        pl_pct = ((mv / cost_tot - 1.0) * 100.0) if (avg_cost is not None and cost_tot > 0) else None

        sector = _resolve_holding_sector(sym, res)
        sector_totals[sector] = sector_totals.get(sector, 0.0) + mv
        equity_val += mv
        total_cost += cost_tot
        days_earn = res["earnings_playbook"]["next_earnings"].get("days_away") if res else None
        if res and res["earnings_playbook"]["next_earnings"].get("is_imminent"):
            imminent_count += 1

        holdings.append(
            {
                "symbol": sym,
                "name": res["company"]["short_name"] if res else sym,
                "sector": sector,
                "shares": round(qty, 4),
                "avg_cost": round(avg_cost, 2) if avg_cost is not None else None,
                "price": round(price, 2) if price else None,
                "day_change_pct": day_chg,
                "quote_source": "schwab_realtime" if rt else "yahoo",
                "market_value": round(mv, 2),
                "unrealized_pl": round(pl, 2) if pl is not None else None,
                "unrealized_pl_pct": round(pl_pct, 1) if pl_pct is not None else None,
                "accounts": sorted(set(info["accounts"])),
                "action_zone": res["buy_readiness"]["action_zone"] if res else "Unavailable",
                "buy_score": res["buy_readiness"]["score"] if res else None,
                "sell_score": res["sell_readiness"]["score"] if res else None,
                "days_to_earnings": days_earn,
                "insider_signal": res["insiders"]["signal"] if res else None,
            }
        )

    holdings.sort(key=lambda x: x["market_value"], reverse=True)
    total_val = equity_val + total_cash
    for h in holdings:
        h["weight_pct"] = round((h["market_value"] / total_val) * 100.0, 1) if total_val > 0 else 0.0

    sector_weights = sorted(
        [{"sector": k, "value": round(v, 2), "weight_pct": round(v / max(total_val, 1.0) * 100.0, 1)} for k, v in sector_totals.items()],
        key=lambda x: x["value"],
        reverse=True,
    )

    top1 = holdings[0]["weight_pct"] if holdings else 0.0
    top3 = round(sum(h["weight_pct"] for h in holdings[:3]), 1)
    unreal_pl = equity_val - total_cost if total_cost > 0 else 0.0
    unreal_pct = (unreal_pl / total_cost * 100.0) if total_cost > 0 else 0.0

    opt_syms = [h["symbol"] for h in holdings if h["market_value"] > 0]
    opt_w = np.array([h["market_value"] / max(equity_val, 1.0) for h in holdings if h["market_value"] > 0], dtype=float)
    opt_sig = hashlib.sha1(",".join(f"{s}:{w:.3f}" for s, w in zip(opt_syms, opt_w)).encode()).hexdigest()[:12]
    opt_ck = f"pf_opt_v2_{opt_sig}"
    cached_opt = None if force_refresh else cache.get(opt_ck)
    if cached_opt and cached_opt.get("optimizer") and cached_opt.get("factors"):
        optimizer = cached_opt["optimizer"]
        factors = cached_opt["factors"]
    else:
        optimizer, closes_df = _optimize_portfolio(opt_syms, opt_w)
        factors = compute_portfolio_factors(opt_syms, opt_w, closes_df=closes_df)
        cache.set(opt_ck, sanitize_json({"optimizer": optimizer, "factors": factors}), PORTFOLIO_OPT_TTL)

    alert_cfg = get_alert_settings(user_id)
    schwab_conns = get_schwab_status(user_id).get("connections", [])
    recent_trades = fetch_schwab_recent_trades(user_id, days=35, force_refresh=force_refresh)
    tax_guard = compute_tax_wash_sale_guard(
        user_id=user_id,
        accounts=accts,
        raw_positions=pos_rows,
        holdings=holdings,
        tax_rate_pct=float(alert_cfg.get("tax_rate_pct", 24.0)),
        recent_trades=recent_trades,
    )
    alerts = evaluate_user_alerts(user_id, holdings, schwab_conns, settings=alert_cfg)

    liquidity_regime: dict[str, Any] | None = None
    try:
        liq = get_liquidity_bundle()
        if liq and liq.get("available"):
            snap = liq.get("snapshot", {})
            liquidity_regime = {
                "score_100": liq.get("score_100"),
                "cycle_phase": liq.get("cycle_phase"),
                "portfolio_tilt": liq.get("portfolio_tilt"),
                "net_liq_t": snap.get("net_liq_t"),
                "chg_13w_b": snap.get("chg_13w_b"),
                "move": snap.get("move"),
                "dxy": snap.get("dxy"),
            }
    except Exception as exc:
        logger.warning("Portfolio liquidity summary failed: %s", exc)

    payload = sanitize_json(
        {
            "accounts": accts,
            "holdings": holdings,
            "raw_positions": pos_rows,
            "quote_source": quote_source,
            "realtime_quote_count": len(rt_quotes),
            "auto_synced_count": len(auto_synced),
            "summary": {
                "total_value": round(total_val, 2),
                "equity_value": round(equity_val, 2),
                "cash_value": round(total_cash, 2),
                "cash_pct": round((total_cash / total_val) * 100.0, 1) if total_val > 0 else 0.0,
                "total_cost": round(total_cost, 2),
                "unrealized_pl": round(unreal_pl, 2),
                "unrealized_pl_pct": round(unreal_pct, 1),
                "top1_pct": top1,
                "top3_pct": top3,
                "imminent_earnings_count": imminent_count,
            },
            "sector_weights": sector_weights,
            "optimizer": optimizer,
            "factors": factors,
            "tax_guard": tax_guard,
            "alerts": alerts,
            "liquidity_regime": liquidity_regime,
            "refreshing": False,
            "generated_at": datetime.now(timezone.utc).isoformat(),
        }
    )
    cache.set(dash_key, payload, PORTFOLIO_DASH_TTL)
    cache.set(stale_key, payload, PORTFOLIO_STALE_TTL)
    return payload


def _bg_refresh_portfolio(user_id: int, analyze_fn: Any) -> None:
    try:
        _build_portfolio_dashboard(user_id, analyze_fn, force_refresh=False)
    except Exception as exc:
        logger.warning("Background portfolio SWR refresh failed for user %s: %s", user_id, exc)
    finally:
        with _pf_lock:
            _refreshing_users.discard(user_id)


def get_portfolio_dashboard(user_id: int, analyze_fn: Any, force_refresh: bool = False) -> dict[str, Any]:
    cache = get_cache()
    dash_key = f"pf_dash_v2_{user_id}"
    stale_key = f"pf_dash_stale_v2_{user_id}"

    if not force_refresh:
        fresh = cache.get(dash_key)
        if fresh:
            return {**fresh, "refreshing": user_id in _refreshing_users}
        stale = cache.get(stale_key)
        if stale:
            should_spawn = False
            with _pf_lock:
                if user_id not in _refreshing_users:
                    _refreshing_users.add(user_id)
                    should_spawn = True
            if should_spawn:
                threading.Thread(
                    target=_bg_refresh_portfolio,
                    args=(user_id, analyze_fn),
                    name=f"pf-swr-{user_id}",
                    daemon=True,
                ).start()
            return {**stale, "refreshing": True}

    return _build_portfolio_dashboard(user_id, analyze_fn, force_refresh=force_refresh)


def _build_watchlist_dashboard(
    symbols: list[str],
    user_id: int | None,
    analyze_fn: Any,
    cache_key: str,
    stale_key: str,
) -> dict[str, Any]:
    from app.services.schwab import fetch_schwab_realtime_quotes

    cache = get_cache()
    cleaned: list[str] = []
    seen: set[str] = set()
    for raw in symbols:
        try:
            s = _clean_watchlist_symbol(raw)
        except ValueError:
            continue
        if s not in seen:
            seen.add(s)
            cleaned.append(s)
        if len(cleaned) >= _MAX_WATCHLIST_SIZE:
            break

    if not cleaned:
        return sanitize_json(
            {
                "items": [],
                "summary": {"total": 0, "strong_buys": 0, "trim_watch": 0, "imminent_earnings": 0, "avg_buy_score": 0, "avg_sell_score": 0},
                "quote_source": "yahoo",
                "realtime_quote_count": 0,
                "refreshing": False,
                "generated_at": datetime.now(timezone.utc).isoformat(),
            }
        )

    def _enrich_wl(s: str) -> tuple[str, dict[str, Any] | None]:
        try:
            try:
                return s, analyze_fn(s, portfolio_fast=True)
            except TypeError:
                return s, analyze_fn(s)
        except Exception as exc:
            logger.warning("Watchlist enrich failed for %s: %s", s, exc)
            return s, None

    enriched: dict[str, dict[str, Any]] = {}
    with ThreadPoolExecutor(max_workers=6) as pool:
        futs = [pool.submit(_enrich_wl, s) for s in cleaned]
        for f in as_completed(futs):
            s, r = f.result()
            if r:
                enriched[s] = r

    rt_quotes = fetch_schwab_realtime_quotes(user_id, cleaned) if user_id else {}

    items = []
    for s in cleaned:
        res = enriched.get(s)
        # Overlay richer ML/Options/8-K metrics ONLY if full analysis is already cached (0ms cost!)
        full_cached = cache.get(f"analysis_v12_{s}")
        rt = rt_quotes.get(s)
        q = (res.get("quote") or {}) if res else {}
        t = (res.get("technicals") or {}) if res else {}
        price = rt["last"] if rt else q.get("price")
        day_chg = rt.get("day_change_pct") if rt else q.get("day_change_pct")
        hi52 = q.get("fifty_two_week_high")
        lo52 = q.get("fifty_two_week_low")
        range_pct = None
        if price and hi52 and lo52 and hi52 > lo52:
            range_pct = round(max(0.0, min(100.0, ((price - lo52) / (hi52 - lo52)) * 100.0)), 0)
        tgt = q.get("target_mean_price")
        upside = round(((tgt / price) - 1.0) * 100.0, 1) if (tgt and price and price > 0) else None
        src_rich = full_cached if full_cached else (res if res else {})
        d30 = (src_rich.get("direction_30d") or {}) if src_rich else {}
        of = (src_rich.get("options_flow") or {}) if src_rich else {}
        et = (src_rich.get("earnings_tone") or {}) if src_rich else {}
        sector = _resolve_holding_sector(s, res)
        items.append(
            {
                "symbol": s,
                "name": (res.get("company") or {}).get("short_name") if res else s,
                "sector": sector,
                "price": round(float(price), 2) if isinstance(price, (int, float)) else None,
                "day_change_pct": day_chg,
                "quote_source": "schwab_realtime" if rt else "yahoo",
                "range_52w_pct": range_pct,
                "low_52w": lo52,
                "high_52w": hi52,
                "action_zone": (res.get("buy_readiness") or {}).get("action_zone") if res else "Unavailable",
                "buy_score": (res.get("buy_readiness") or {}).get("score") if res else None,
                "sell_score": (res.get("sell_readiness") or {}).get("score") if res else None,
                "days_to_earnings": ((res.get("earnings_playbook") or {}).get("next_earnings") or {}).get("days_away") if res else None,
                "target_upside_pct": upside,
                "rsi14": t.get("rsi14"),
                "prob_up_30d_pct": d30.get("prob_up_30d_pct") if d30.get("available") else None,
                "conviction_tier": d30.get("conviction_tier") if d30.get("available") else None,
                "implied_move_pct": of.get("implied_move_pct") if of.get("available") else None,
                "guidance_posture": et.get("guidance_posture") if et.get("available") else None,
                "insider_signal": (res.get("insiders") or {}).get("signal") if res else None,
            }
        )

    b_scores = [x["buy_score"] for x in items if x["buy_score"] is not None]
    s_scores = [x["sell_score"] for x in items if x["sell_score"] is not None]
    summary = {
        "total": len(items),
        "strong_buys": sum(1 for x in items if "buy" in x["action_zone"].lower() or "accumulate" in x["action_zone"].lower()),
        "trim_watch": sum(1 for x in items if "trim" in x["action_zone"].lower() or "exit" in x["action_zone"].lower()),
        "imminent_earnings": sum(1 for x in items if x["days_to_earnings"] is not None and 0 <= x["days_to_earnings"] <= 35),
        "avg_buy_score": round(sum(b_scores) / len(b_scores)) if b_scores else 0,
        "avg_sell_score": round(sum(s_scores) / len(s_scores)) if s_scores else 0,
    }
    payload = sanitize_json(
        {
            "items": items,
            "summary": summary,
            "quote_source": "schwab_realtime" if rt_quotes else "yahoo",
            "realtime_quote_count": len(rt_quotes),
            "refreshing": False,
            "generated_at": datetime.now(timezone.utc).isoformat(),
        }
    )
    cache.set(cache_key, payload, WATCHLIST_DASH_TTL)
    cache.set(stale_key, payload, WATCHLIST_STALE_TTL)
    return payload


def _bg_refresh_watchlist(symbols: list[str], user_id: int | None, analyze_fn: Any, ck: str, sk: str) -> None:
    try:
        _build_watchlist_dashboard(symbols, user_id, analyze_fn, ck, sk)
    except Exception as exc:
        logger.warning("Background watchlist refresh failed: %s", exc)
    finally:
        with _pf_lock:
            _refreshing_watchlists.discard(ck)


def get_watchlist_dashboard(
    symbols: list[str],
    user_id: int | None,
    analyze_fn: Any,
    force_refresh: bool = False,
) -> dict[str, Any]:
    cache = get_cache()
    sig = hashlib.sha1(",".join(sorted(s.upper().strip() for s in symbols if s.strip())).encode()).hexdigest()[:12]
    ck = f"wl_dash_v1_{user_id or 'anon'}_{sig}"
    sk = f"wl_dash_stale_v1_{user_id or 'anon'}_{sig}"

    if not force_refresh:
        fresh = cache.get(ck)
        if fresh:
            return {**fresh, "refreshing": ck in _refreshing_watchlists}
        stale = cache.get(sk)
        if stale:
            should_spawn = False
            with _pf_lock:
                if ck not in _refreshing_watchlists:
                    _refreshing_watchlists.add(ck)
                    should_spawn = True
            if should_spawn:
                threading.Thread(
                    target=_bg_refresh_watchlist,
                    args=(symbols, user_id, analyze_fn, ck, sk),
                    name=f"wl-swr-{sig}",
                    daemon=True,
                ).start()
            return {**stale, "refreshing": True}

    return _build_watchlist_dashboard(symbols, user_id, analyze_fn, ck, sk)


_WATCHLIST_SYMBOL_RE = re.compile(r"^[A-Z0-9.\-]{1,12}$")
_MAX_WATCHLIST_SIZE = 30


def _clean_watchlist_symbol(symbol: str) -> str:
    sym = (symbol or "").upper().strip()
    if not _WATCHLIST_SYMBOL_RE.fullmatch(sym):
        raise ValueError(f"Invalid ticker symbol: {symbol}")
    return sym


def get_user_watchlist(user_id: int) -> list[str]:
    with _pf_lock:
        with get_conn() as conn:
            rows = conn.execute(
                "SELECT symbol FROM user_watchlist WHERE user_id = ? ORDER BY id ASC",
                (user_id,),
            ).fetchall()
            return [str(r["symbol"]) for r in rows]


def add_watchlist_symbol(user_id: int, symbol: str) -> list[str]:
    sym = _clean_watchlist_symbol(symbol)
    now_iso = datetime.now(timezone.utc).isoformat()
    with _pf_lock:
        with get_conn() as conn:
            existing = conn.execute(
                "SELECT COUNT(*) AS cnt FROM user_watchlist WHERE user_id = ?",
                (user_id,),
            ).fetchone()["cnt"]
            already = conn.execute(
                "SELECT 1 FROM user_watchlist WHERE user_id = ? AND symbol = ?",
                (user_id, sym),
            ).fetchone()
            if not already and existing >= _MAX_WATCHLIST_SIZE:
                raise ValueError(f"Watchlist limit reached ({_MAX_WATCHLIST_SIZE} symbols).")
            conn.execute(
                "INSERT OR IGNORE INTO user_watchlist (user_id, symbol, created_at) VALUES (?, ?, ?)",
                (user_id, sym, now_iso),
            )
            conn.commit()
            rows = conn.execute(
                "SELECT symbol FROM user_watchlist WHERE user_id = ? ORDER BY id ASC",
                (user_id,),
            ).fetchall()
            return [str(r["symbol"]) for r in rows]


def remove_watchlist_symbol(user_id: int, symbol: str) -> list[str]:
    sym = (symbol or "").upper().strip()
    with _pf_lock:
        with get_conn() as conn:
            conn.execute(
                "DELETE FROM user_watchlist WHERE user_id = ? AND symbol = ?",
                (user_id, sym),
            )
            conn.commit()
            rows = conn.execute(
                "SELECT symbol FROM user_watchlist WHERE user_id = ? ORDER BY id ASC",
                (user_id,),
            ).fetchall()
            return [str(r["symbol"]) for r in rows]


def replace_user_watchlist(user_id: int, symbols: list[str]) -> list[str]:
    seen: set[str] = set()
    cleaned: list[str] = []
    for raw in symbols:
        try:
            sym = _clean_watchlist_symbol(raw)
        except ValueError:
            continue
        if sym not in seen:
            seen.add(sym)
            cleaned.append(sym)
        if len(cleaned) >= _MAX_WATCHLIST_SIZE:
            break
    now_iso = datetime.now(timezone.utc).isoformat()
    with _pf_lock:
        with get_conn() as conn:
            conn.execute("DELETE FROM user_watchlist WHERE user_id = ?", (user_id,))
            conn.executemany(
                "INSERT OR IGNORE INTO user_watchlist (user_id, symbol, created_at) VALUES (?, ?, ?)",
                [(user_id, sym, now_iso) for sym in cleaned],
            )
            conn.commit()
            return cleaned
