from __future__ import annotations

import logging
import re
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx

from app.models import sanitize_json
from app.services.auth import get_conn

logger = logging.getLogger(__name__)

_alerts_lock = threading.Lock()
_watchdog_started = False

_TAX_ADV_RE = re.compile(r"\b(ira|roth|401\s*\(?k\)?|403\s*\(?b\)?|hsa|sep|simple|retire|pension)\b", re.I)


def init_alerts_db() -> None:
    with _alerts_lock:
        with get_conn() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS user_alert_settings (
                    user_id INTEGER PRIMARY KEY,
                    sell_threshold INTEGER NOT NULL DEFAULT 62,
                    buy_threshold INTEGER NOT NULL DEFAULT 68,
                    earnings_days INTEGER NOT NULL DEFAULT 14,
                    schwab_reauth_days REAL NOT NULL DEFAULT 2.0,
                    tax_rate_pct REAL NOT NULL DEFAULT 24.0,
                    webhook_url TEXT NOT NULL DEFAULT '',
                    enabled INTEGER NOT NULL DEFAULT 1,
                    updated_at TEXT,
                    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS user_alert_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    alert_key TEXT NOT NULL,
                    severity TEXT NOT NULL,
                    title TEXT NOT NULL,
                    detail TEXT NOT NULL,
                    sent_webhook INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
                )
                """
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_alert_log_user_key ON user_alert_log(user_id, alert_key, created_at)"
            )
            conn.commit()


def get_alert_settings(user_id: int) -> dict[str, Any]:
    with _alerts_lock:
        with get_conn() as conn:
            row = conn.execute("SELECT * FROM user_alert_settings WHERE user_id = ?", (user_id,)).fetchone()
    if not row:
        return {
            "sell_threshold": 62,
            "buy_threshold": 68,
            "earnings_days": 14,
            "schwab_reauth_days": 2.0,
            "tax_rate_pct": 24.0,
            "webhook_url": "",
            "enabled": True,
            "updated_at": None,
        }
    return {
        "sell_threshold": int(row["sell_threshold"]),
        "buy_threshold": int(row["buy_threshold"]),
        "earnings_days": int(row["earnings_days"]),
        "schwab_reauth_days": float(row["schwab_reauth_days"]),
        "tax_rate_pct": float(row["tax_rate_pct"]),
        "webhook_url": str(row["webhook_url"] or ""),
        "enabled": bool(row["enabled"]),
        "updated_at": row["updated_at"],
    }


def save_alert_settings(user_id: int, raw: dict[str, Any]) -> dict[str, Any]:
    sell_th = max(40, min(95, int(raw.get("sell_threshold", 62))))
    buy_th = max(40, min(95, int(raw.get("buy_threshold", 68))))
    earn_d = max(1, min(60, int(raw.get("earnings_days", 14))))
    reauth_d = max(0.5, min(6.5, float(raw.get("schwab_reauth_days", 2.0))))
    tax_r = max(0.0, min(55.0, float(raw.get("tax_rate_pct", 24.0))))
    webhook = str(raw.get("webhook_url") or "").strip()[:400]
    if webhook and not webhook.startswith(("https://", "http://")):
        raise ValueError("Webhook URL must start with https:// or http://")
    enabled = 1 if raw.get("enabled", True) else 0
    now_iso = datetime.now(timezone.utc).isoformat()
    with _alerts_lock:
        with get_conn() as conn:
            conn.execute(
                """
                INSERT INTO user_alert_settings (user_id, sell_threshold, buy_threshold, earnings_days, schwab_reauth_days, tax_rate_pct, webhook_url, enabled, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(user_id) DO UPDATE SET
                    sell_threshold = excluded.sell_threshold,
                    buy_threshold = excluded.buy_threshold,
                    earnings_days = excluded.earnings_days,
                    schwab_reauth_days = excluded.schwab_reauth_days,
                    tax_rate_pct = excluded.tax_rate_pct,
                    webhook_url = excluded.webhook_url,
                    enabled = excluded.enabled,
                    updated_at = excluded.updated_at
                """,
                (user_id, sell_th, buy_th, earn_d, reauth_d, tax_r, webhook, enabled, now_iso),
            )
            conn.commit()
    return get_alert_settings(user_id)


def evaluate_user_alerts(
    user_id: int,
    holdings: list[dict[str, Any]],
    schwab_conns: list[dict[str, Any]],
    settings: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    cfg = settings or get_alert_settings(user_id)
    sell_th = int(cfg.get("sell_threshold", 62))
    buy_th = int(cfg.get("buy_threshold", 68))
    earn_d = int(cfg.get("earnings_days", 14))
    reauth_d = float(cfg.get("schwab_reauth_days", 2.0))

    alerts: list[dict[str, Any]] = []
    # 1. Schwab 7-day re-auth warning
    for c in schwab_conns:
        days_left = float(c.get("days_until_reauth", 7.0))
        if days_left <= reauth_d:
            alerts.append(
                {
                    "key": f"schwab_reauth_{c.get('id')}",
                    "severity": "high" if days_left <= 0.5 else "medium",
                    "category": "Schwab Sync",
                    "symbol": None,
                    "title": f"Schwab '{c.get('label')}' re-auth due in {days_left:.1f}d" if days_left > 0 else f"Schwab '{c.get('label')}' session expired",
                    "detail": "Click Reconnect in My Portfolio to refresh the 7-day OAuth2 session.",
                }
            )

    for h in holdings:
        sym = h.get("symbol")
        ss = h.get("sell_score")
        bs = h.get("buy_score")
        dte = h.get("days_to_earnings")
        ins = h.get("insider_signal")
        if ss is not None and ss >= sell_th:
            alerts.append(
                {
                    "key": f"sell_{sym}",
                    "severity": "high" if ss >= sell_th + 10 else "medium",
                    "category": "Exit / Trim",
                    "symbol": sym,
                    "title": f"{sym} Sell Score {ss}/100 (≥ {sell_th} threshold)",
                    "detail": f"Action Zone: {h.get('action_zone')} · Weight {h.get('weight_pct', 0)}% · P&L {h.get('unrealized_pl_pct', '—')}%",
                }
            )
        if bs is not None and bs >= buy_th:
            alerts.append(
                {
                    "key": f"buy_{sym}",
                    "severity": "info",
                    "category": "Accumulate",
                    "symbol": sym,
                    "title": f"{sym} Buy Score {bs}/100 (≥ {buy_th} threshold)",
                    "detail": f"Action Zone: {h.get('action_zone')} · Weight {h.get('weight_pct', 0)}%",
                }
            )
        if dte is not None and 0 <= dte <= earn_d:
            alerts.append(
                {
                    "key": f"earn_{sym}",
                    "severity": "medium",
                    "category": "Earnings",
                    "symbol": sym,
                    "title": f"{sym} reports earnings in {dte} day{'s' if dte == 1 else ''}",
                    "detail": f"Check Options Implied Move & pre-10D run-up before binary print.",
                }
            )
        if ins == "cluster_selling":
            alerts.append(
                {
                    "key": f"insider_{sym}",
                    "severity": "medium",
                    "category": "Insiders",
                    "symbol": sym,
                    "title": f"{sym} shows Form 4 cluster insider selling",
                    "detail": "Multiple executives sold open-market shares recently.",
                }
            )

    sev_rank = {"high": 0, "medium": 1, "info": 2}
    alerts.sort(key=lambda a: (sev_rank.get(a["severity"], 9), a.get("title", "")))
    return alerts


def dispatch_webhook(url: str, title: str, lines: list[str]) -> dict[str, Any]:
    clean = (url or "").strip()
    if not clean:
        return {"ok": False, "error": "No webhook URL configured."}
    body_text = f"**{title}**\n" + "\n".join(f"• {l}" for l in lines)
    try:
        with httpx.Client(timeout=8.0) as client:
            if "discord.com/api/webhooks" in clean or "discordapp.com/api/webhooks" in clean:
                resp = client.post(clean, json={"content": body_text[:1950]})
            elif "hooks.slack.com" in clean:
                resp = client.post(clean, json={"text": body_text.replace("**", "*")})
            elif "ntfy.sh" in clean or "/ntfy" in clean:
                resp = client.post(
                    clean,
                    content=("\n".join(f"- {l}" for l in lines)).encode("utf-8"),
                    headers={"Title": title, "Priority": "default"},
                )
            else:
                resp = client.post(clean, json={"title": title, "alerts": lines})
        ok = 200 <= resp.status_code < 300
        return {"ok": ok, "status_code": resp.status_code, "error": None if ok else resp.text[:200]}
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:200]}


def _is_tax_advantaged(account_name: str, external_id: str | None = None) -> bool:
    name = account_name or ""
    if _TAX_ADV_RE.search(name):
        return True
    # Known IRA heuristic for Schwab API masks when Schwab returns generic "CASH"
    return False


def compute_tax_wash_sale_guard(
    user_id: int,
    accounts: list[dict[str, Any]],
    raw_positions: list[dict[str, Any]],
    holdings: list[dict[str, Any]],
    tax_rate_pct: float = 24.0,
    recent_trades: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    acct_map = {int(a["id"]): a for a in accounts}
    by_sym: dict[str, list[dict[str, Any]]] = {}
    for p in raw_positions:
        sym = str(p["symbol"]).upper()
        acct = acct_map.get(int(p["account_id"]), {})
        aname = acct.get("account_name") or p.get("account_name") or ""
        tax_adv = _is_tax_advantaged(aname)
        by_sym.setdefault(sym, []).append(
            {
                "account_id": int(p["account_id"]),
                "account_name": aname,
                "owner_label": acct.get("owner_label") or p.get("owner_label") or "Mine",
                "tax_advantaged": tax_adv,
                "quantity": float(p.get("quantity") or 0.0),
                "unrealized_pl": float(p["unrealized_pl"]) if p.get("unrealized_pl") is not None else None,
                "market_value": float(p.get("market_value") or 0.0),
            }
        )

    recent_syms: dict[str, list[dict[str, Any]]] = {}
    for tr in recent_trades or []:
        s = str(tr.get("symbol") or "").upper()
        if s:
            recent_syms.setdefault(s, []).append(tr)

    # 1. Cross-account overlap & IRS Rev. Rul. 2008-5 / §1091 spousal wash-sale hazards
    wash_hazards = []
    for sym, lots in by_sym.items():
        uniq_accts = {l["account_id"] for l in lots}
        if len(uniq_accts) >= 2:
            owners = sorted({l["owner_label"] for l in lots})
            has_ira = any(l["tax_advantaged"] for l in lots)
            has_tax = any(not l["tax_advantaged"] for l in lots)
            spousal = len(owners) > 1
            severity = "high" if (has_ira and has_tax) or spousal else "medium"
            reason = []
            if has_ira and has_tax:
                reason.append("Taxable + IRA overlap (permanent loss disallowance risk)")
            if spousal:
                reason.append("Spousal overlap (Mine + Wife — IRS §1091 applies)")
            if not reason:
                reason.append("Held in multiple accounts — coordinate buys/sells within ±30 days")
            wash_hazards.append(
                {
                    "symbol": sym,
                    "severity": severity,
                    "accounts": [f"{l['account_name']} ({l['owner_label']})" for l in lots],
                    "recent_trade_30d": sym in recent_syms,
                    "reason": " · ".join(reason),
                }
            )
    wash_hazards.sort(key=lambda x: (0 if x["severity"] == "high" else 1, x["symbol"]))

    # 2. Tax-loss harvesting candidates
    holding_map = {h["symbol"]: h for h in holdings}
    harvest_candidates = []
    total_harvestable = 0.0
    for sym, lots in by_sym.items():
        for l in lots:
            pl = l["unrealized_pl"]
            if not l["tax_advantaged"] and pl is not None and pl <= -50.0:
                loss_abs = abs(pl)
                est_tax_saved = loss_abs * (tax_rate_pct / 100.0)
                total_harvestable += loss_abs
                overlap = len({x["account_id"] for x in lots}) >= 2
                h = holding_map.get(sym, {})
                harvest_candidates.append(
                    {
                        "symbol": sym,
                        "name": h.get("name") or sym,
                        "account_name": l["account_name"],
                        "owner_label": l["owner_label"],
                        "unrealized_loss": round(pl, 2),
                        "est_tax_offset": round(est_tax_saved, 2),
                        "sell_score": h.get("sell_score"),
                        "wash_sale_risk": overlap or (sym in recent_syms),
                        "wash_note": (
                            "Held across multiple accounts — avoid rebuying in ANY account for 31 days"
                            if overlap
                            else "Recent trade within 30d"
                            if sym in recent_syms
                            else "Clear — wait 31 days before rebuying"
                        ),
                    }
                )
    harvest_candidates.sort(key=lambda x: x["unrealized_loss"])

    return sanitize_json(
        {
            "tax_rate_pct": tax_rate_pct,
            "total_harvestable_loss": round(total_harvestable, 2),
            "est_total_tax_offset": round(total_harvestable * (tax_rate_pct / 100.0), 2),
            "harvest_candidates": harvest_candidates,
            "wash_sale_hazards": wash_hazards,
            "recent_trades_count": len(recent_trades or []),
            "note": "Educational tax-lot estimate only. Note: Schwab API may label IRAs as 'Cash' — double-check IRA accounts manually.",
        }
    )


def _already_logged_recently(user_id: int, alert_key: str, hours: int = 24) -> bool:
    cutoff = (datetime.now(timezone.utc) - timedelta(hours=hours)).isoformat()
    with _alerts_lock:
        with get_conn() as conn:
            row = conn.execute(
                "SELECT 1 FROM user_alert_log WHERE user_id = ? AND alert_key = ? AND created_at >= ? LIMIT 1",
                (user_id, alert_key, cutoff),
            ).fetchone()
    return row is not None


def _watchdog_worker() -> None:
    from app.services.analytics import analyze_ticker
    from app.services.portfolio import get_portfolio_dashboard
    from app.services.schwab import get_schwab_status

    while True:
        time.sleep(120)
        try:
            with _alerts_lock:
                with get_conn() as conn:
                    rows = conn.execute(
                        "SELECT user_id, webhook_url FROM user_alert_settings WHERE enabled = 1 AND webhook_url != ''"
                    ).fetchall()
            for r in rows:
                uid = int(r["user_id"])
                wh = str(r["webhook_url"])
                try:
                    pf = get_portfolio_dashboard(uid, analyze_ticker)
                    sc = get_schwab_status(uid).get("connections", [])
                    alerts = evaluate_user_alerts(uid, pf.get("holdings", []), sc)
                    fresh = [a for a in alerts if a["severity"] in ("high", "medium") and not _already_logged_recently(uid, a["key"], 24)]
                    if fresh:
                        lines = [f"[{a['severity'].upper()}] {a['title']} — {a['detail']}" for a in fresh[:10]]
                        res = dispatch_webhook(wh, "Fulcrum Portfolio Alert", lines)
                        now_iso = datetime.now(timezone.utc).isoformat()
                        with _alerts_lock:
                            with get_conn() as conn:
                                for a in fresh[:10]:
                                    conn.execute(
                                        """
                                        INSERT INTO user_alert_log (user_id, alert_key, severity, title, detail, sent_webhook, created_at)
                                        VALUES (?, ?, ?, ?, ?, ?, ?)
                                        """,
                                        (uid, a["key"], a["severity"], a["title"], a["detail"], 1 if res.get("ok") else 0, now_iso),
                                    )
                                conn.commit()
                except Exception as exc:
                    logger.warning("Alert watchdog error for user %s: %s", uid, exc)
        except Exception as exc:
            logger.warning("Alert watchdog outer error: %s", exc)
        time.sleep(4 * 3600)


def start_background_alert_watchdog() -> None:
    global _watchdog_started
    with _alerts_lock:
        if _watchdog_started:
            return
        _watchdog_started = True
    t = threading.Thread(target=_watchdog_worker, name="fulcrum-alert-watchdog", daemon=True)
    t.start()
