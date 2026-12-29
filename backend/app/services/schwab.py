from __future__ import annotations

import base64
import json
import os
import threading
import time
import urllib.parse
from datetime import datetime, timezone
from typing import Any

import httpx

from app.services.auth import decrypt_secret, encrypt_secret, get_conn
from app.services.portfolio import upsert_account_and_positions

SCHWAB_AUTH_URL = "https://api.schwabapi.com/v1/oauth/authorize"
SCHWAB_TOKEN_URL = "https://api.schwabapi.com/v1/oauth/token"
SCHWAB_ACCOUNTS_URL = "https://api.schwabapi.com/trader/v1/accounts"
REFRESH_TOKEN_TTL_SECONDS = 7 * 24 * 3600  # Schwab hard 7-day refresh token limit

_schwab_lock = threading.Lock()


def init_schwab_db() -> None:
    with _schwab_lock:
        with get_conn() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS schwab_connections (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    label TEXT NOT NULL,
                    owner_label TEXT NOT NULL DEFAULT 'Mine',
                    encrypted_tokens TEXT NOT NULL,
                    refresh_expires_at REAL NOT NULL,
                    last_synced_at TEXT,
                    status TEXT NOT NULL DEFAULT 'active',
                    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
                )
                """
            )
            conn.commit()


def _schwab_config() -> tuple[str, str, str]:
    key = os.environ.get("SCHWAB_APP_KEY", "").strip()
    secret = os.environ.get("SCHWAB_APP_SECRET", "").strip()
    callback = os.environ.get("SCHWAB_CALLBACK_URL", "https://stocks.mehtaghar.com/api/schwab/callback").strip()
    return key, secret, callback


def is_schwab_configured() -> bool:
    key, secret, _ = _schwab_config()
    return bool(key and secret)


def get_schwab_status(user_id: int) -> dict[str, Any]:
    _, _, callback = _schwab_config()
    now = time.time()
    with _schwab_lock:
        with get_conn() as conn:
            rows = conn.execute(
                "SELECT id, label, owner_label, refresh_expires_at, last_synced_at, status FROM schwab_connections WHERE user_id = ? ORDER BY id",
                (user_id,),
            ).fetchall()
    conns = []
    for r in rows:
        days_left = max(0.0, (float(r["refresh_expires_at"]) - now) / 86400.0)
        conns.append(
            {
                "id": int(r["id"]),
                "label": r["label"],
                "owner_label": r["owner_label"],
                "last_synced_at": r["last_synced_at"],
                "status": "expired" if days_left <= 0 else r["status"],
                "days_until_reauth": round(days_left, 1),
            }
        )
    return {
        "configured": is_schwab_configured(),
        "callback_url": callback,
        "connections": conns,
    }


def build_authorize_url(state: str) -> str:
    key, _, callback = _schwab_config()
    if not key:
        raise ValueError("Schwab API credentials (SCHWAB_APP_KEY / SCHWAB_APP_SECRET) are not configured on the server.")
    params = urllib.parse.urlencode({"client_id": key, "redirect_uri": callback})
    return f"{SCHWAB_AUTH_URL}?{params}&state={urllib.parse.quote(state)}"


def _basic_auth_header(key: str, secret: str) -> str:
    raw = f"{key}:{secret}".encode("utf-8")
    return "Basic " + base64.b64encode(raw).decode("ascii")


def exchange_code_and_store(user_id: int, code: str, label: str, owner_label: str) -> int:
    key, secret, callback = _schwab_config()
    if not key or not secret:
        raise ValueError("Schwab API credentials not configured.")
    with httpx.Client(timeout=20.0) as client:
        resp = client.post(
            SCHWAB_TOKEN_URL,
            headers={
                "Authorization": _basic_auth_header(key, secret),
                "Content-Type": "application/x-www-form-urlencoded",
            },
            data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": callback,
            },
        )
        resp.raise_for_status()
        tokens = resp.json()

    now = time.time()
    tokens["access_expires_at"] = now + int(tokens.get("expires_in", 1800)) - 60
    enc = encrypt_secret(json.dumps(tokens))
    ref_exp = now + REFRESH_TOKEN_TTL_SECONDS

    with _schwab_lock:
        with get_conn() as conn:
            existing = conn.execute(
                "SELECT id FROM schwab_connections WHERE user_id = ? AND LOWER(label) = LOWER(?)",
                (user_id, label.strip()),
            ).fetchone()
            if existing:
                conn_id = int(existing["id"])
                conn.execute(
                    """
                    UPDATE schwab_connections
                    SET label = ?, owner_label = ?, encrypted_tokens = ?, refresh_expires_at = ?, status = 'active'
                    WHERE id = ? AND user_id = ?
                    """,
                    (label.strip(), owner_label, enc, ref_exp, conn_id, user_id),
                )
            else:
                cur = conn.execute(
                    """
                    INSERT INTO schwab_connections (user_id, label, owner_label, encrypted_tokens, refresh_expires_at, status)
                    VALUES (?, ?, ?, ?, ?, 'active')
                    """,
                    (user_id, label.strip(), owner_label, enc, ref_exp),
                )
                conn_id = int(cur.lastrowid)
            conn.commit()
    return conn_id


def _refresh_access_token(conn_id: int, user_id: int, tokens: dict[str, Any]) -> dict[str, Any]:
    key, secret, _ = _schwab_config()
    refresh_tok = tokens.get("refresh_token")
    if not refresh_tok:
        raise ValueError("Missing Schwab refresh token — please reconnect.")
    with httpx.Client(timeout=20.0) as client:
        resp = client.post(
            SCHWAB_TOKEN_URL,
            headers={
                "Authorization": _basic_auth_header(key, secret),
                "Content-Type": "application/x-www-form-urlencoded",
            },
            data={
                "grant_type": "refresh_token",
                "refresh_token": refresh_tok,
            },
        )
        resp.raise_for_status()
        new_tokens = resp.json()
    now = time.time()
    new_tokens["refresh_token"] = new_tokens.get("refresh_token", refresh_tok)
    new_tokens["access_expires_at"] = now + int(new_tokens.get("expires_in", 1800)) - 60
    with _schwab_lock:
        with get_conn() as conn:
            conn.execute(
                "UPDATE schwab_connections SET encrypted_tokens = ? WHERE id = ? AND user_id = ?",
                (encrypt_secret(json.dumps(new_tokens)), conn_id, user_id),
            )
            conn.commit()
    return new_tokens


def sync_schwab_connection(user_id: int, conn_id: int) -> dict[str, Any]:
    with _schwab_lock:
        with get_conn() as conn:
            row = conn.execute(
                "SELECT id, label, owner_label, encrypted_tokens, refresh_expires_at FROM schwab_connections WHERE id = ? AND user_id = ?",
                (conn_id, user_id),
            ).fetchone()
    if not row:
        raise ValueError("Schwab connection not found.")
    if float(row["refresh_expires_at"]) <= time.time():
        raise ValueError("Schwab 7-day session expired. Click Reconnect to sign in again.")

    tokens = json.loads(decrypt_secret(row["encrypted_tokens"]))
    if time.time() >= float(tokens.get("access_expires_at", 0)):
        tokens = _refresh_access_token(conn_id, user_id, tokens)

    access = tokens.get("access_token")
    with httpx.Client(timeout=20.0) as client:
        resp = client.get(
            SCHWAB_ACCOUNTS_URL,
            params={"fields": "positions"},
            headers={"Authorization": f"Bearer {access}", "Accept": "application/json"},
        )
        resp.raise_for_status()
        payload = resp.json()

    synced_accounts = []
    for item in payload if isinstance(payload, list) else []:
        sa = item.get("securitiesAccount", {})
        acct_num = str(sa.get("accountNumber", ""))
        acct_type = str(sa.get("type", "BROKERAGE"))
        suffix = acct_num[-4:] if len(acct_num) >= 4 else acct_num
        display = f"{row['label']} · {acct_type.title()} ...{suffix}"
        cur_bal = sa.get("currentBalances", {})
        cash_bal = float(cur_bal.get("cashBalance") or cur_bal.get("availableFunds") or 0.0)

        pos_list = []
        for p in sa.get("positions", []):
            inst = p.get("instrument", {})
            asset_type = str(inst.get("assetType", "")).upper()
            if asset_type not in ("EQUITY", "ETF", "COLLECTIVE_INVESTMENT", "MUTUAL_FUND"):
                continue
            sym = str(inst.get("symbol", "")).upper().strip()
            qty = float(p.get("longQuantity") or 0.0)
            if not sym or qty <= 0:
                continue
            avg_cost = float(p["averagePrice"]) if p.get("averagePrice") is not None else None
            mkt_val = float(p["marketValue"]) if p.get("marketValue") is not None else None
            unreal = (mkt_val - avg_cost * qty) if (mkt_val is not None and avg_cost is not None) else None
            pos_list.append(
                {
                    "symbol": sym,
                    "quantity": qty,
                    "avg_cost": avg_cost,
                    "market_value": mkt_val,
                    "unrealized_pl": unreal,
                }
            )

        aid = upsert_account_and_positions(
            user_id=user_id,
            provider="schwab_api",
            external_id=acct_num or display,
            account_name=display,
            owner_label=row["owner_label"],
            cash_balance=cash_bal,
            positions=pos_list,
            replace_existing=True,
        )
        synced_accounts.append({"id": aid, "account_name": display, "positions": len(pos_list)})

    now_iso = datetime.now(timezone.utc).isoformat()
    with _schwab_lock:
        with get_conn() as conn:
            conn.execute(
                "UPDATE schwab_connections SET last_synced_at = ?, status = 'active' WHERE id = ? AND user_id = ?",
                (now_iso, conn_id, user_id),
            )
            conn.commit()
    return {"synced_accounts": synced_accounts, "last_synced_at": now_iso}


def delete_schwab_connection(user_id: int, conn_id: int) -> None:
    with _schwab_lock:
        with get_conn() as conn:
            conn.execute("DELETE FROM schwab_connections WHERE id = ? AND user_id = ?", (conn_id, user_id))
            conn.commit()
