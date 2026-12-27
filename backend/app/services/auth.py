from __future__ import annotations

import hashlib
import hmac
import os
import secrets
import sqlite3
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from cryptography.fernet import Fernet
from fastapi import HTTPException, Request

SESSION_COOKIE = "exitlens_session"
SESSION_TTL_SECONDS = 30 * 24 * 3600
STATE_TTL_SECONDS = 15 * 60

_db_lock = threading.Lock()
_fernet_singleton: Fernet | None = None


def get_app_db_path() -> Path:
    data_dir = Path(os.environ.get("EXITLENS_DATA_DIR", str(Path(__file__).resolve().parents[3] / "data")))
    data_dir.mkdir(parents=True, exist_ok=True)
    return data_dir / "exitlens.db"


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(str(get_app_db_path()), timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def _get_fernet() -> Fernet:
    global _fernet_singleton
    if _fernet_singleton is not None:
        return _fernet_singleton
    env_key = os.environ.get("EXITLENS_ENCRYPTION_KEY", "").strip()
    if env_key:
        _fernet_singleton = Fernet(env_key.encode("utf-8"))
        return _fernet_singleton
    data_dir = get_app_db_path().parent
    key_file = data_dir / ".secret_key"
    if key_file.exists():
        key = key_file.read_bytes().strip()
    else:
        key = Fernet.generate_key()
        key_file.write_bytes(key)
        try:
            os.chmod(key_file, 0o600)
        except OSError:
            pass
    _fernet_singleton = Fernet(key)
    return _fernet_singleton


def encrypt_secret(plaintext: str) -> str:
    return _get_fernet().encrypt(plaintext.encode("utf-8")).decode("utf-8")


def decrypt_secret(ciphertext: str) -> str:
    return _get_fernet().decrypt(ciphertext.encode("utf-8")).decode("utf-8")


def init_auth_db() -> None:
    with _db_lock:
        with get_conn() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    email TEXT NOT NULL UNIQUE,
                    display_name TEXT NOT NULL,
                    password_hash TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS sessions (
                    token_hash TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL,
                    expires_at REAL NOT NULL,
                    created_at REAL NOT NULL,
                    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
                );
                CREATE TABLE IF NOT EXISTS oauth_states (
                    state TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL,
                    label TEXT NOT NULL,
                    owner_label TEXT NOT NULL,
                    expires_at REAL NOT NULL,
                    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
                );
                """
            )
            conn.commit()


def _hash_password(password: str, salt: bytes | None = None) -> str:
    if salt is None:
        salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 260_000)
    return f"{salt.hex()}${dk.hex()}"


def _verify_password(password: str, stored: str) -> bool:
    try:
        salt_hex, dk_hex = stored.split("$", 1)
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(dk_hex)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 260_000)
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def register_user(email: str, password: str, display_name: str) -> tuple[dict[str, Any], str]:
    clean_email = email.strip().lower()
    if "@" not in clean_email or "." not in clean_email.split("@")[-1]:
        raise ValueError("Please enter a valid email address.")
    if len(password) < 8:
        raise ValueError("Password must be at least 8 characters.")
    clean_name = (display_name or clean_email.split("@")[0]).strip()[:60]
    pw_hash = _hash_password(password)
    now_iso = datetime.now(timezone.utc).isoformat()
    with _db_lock:
        with get_conn() as conn:
            existing = conn.execute("SELECT id FROM users WHERE email = ?", (clean_email,)).fetchone()
            if existing:
                raise ValueError("An account with that email already exists.")
            cur = conn.execute(
                "INSERT INTO users (email, display_name, password_hash, created_at) VALUES (?, ?, ?, ?)",
                (clean_email, clean_name, pw_hash, now_iso),
            )
            user_id = int(cur.lastrowid)
            token = _create_session_locked(conn, user_id)
            conn.commit()
    return {"id": user_id, "email": clean_email, "display_name": clean_name}, token


def authenticate_user(email: str, password: str) -> tuple[dict[str, Any], str]:
    clean_email = email.strip().lower()
    with _db_lock:
        with get_conn() as conn:
            row = conn.execute(
                "SELECT id, email, display_name, password_hash FROM users WHERE email = ?",
                (clean_email,),
            ).fetchone()
            if not row or not _verify_password(password, row["password_hash"]):
                raise ValueError("Invalid email or password.")
            token = _create_session_locked(conn, int(row["id"]))
            conn.commit()
    return {"id": int(row["id"]), "email": row["email"], "display_name": row["display_name"]}, token


def _create_session_locked(conn: sqlite3.Connection, user_id: int) -> str:
    raw = secrets.token_urlsafe(32)
    now = time.time()
    # Cleanup expired sessions opportunistically
    conn.execute("DELETE FROM sessions WHERE expires_at < ?", (now,))
    conn.execute(
        "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
        (_hash_token(raw), user_id, now + SESSION_TTL_SECONDS, now),
    )
    return raw


def delete_session(token: str | None) -> None:
    if not token:
        return
    with _db_lock:
        with get_conn() as conn:
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (_hash_token(token),))
            conn.commit()


def create_oauth_state(user_id: int, label: str, owner_label: str) -> str:
    state = secrets.token_urlsafe(24)
    now = time.time()
    with _db_lock:
        with get_conn() as conn:
            conn.execute("DELETE FROM oauth_states WHERE expires_at < ?", (now,))
            conn.execute(
                "INSERT INTO oauth_states (state, user_id, label, owner_label, expires_at) VALUES (?, ?, ?, ?, ?)",
                (state, user_id, label[:80], owner_label[:30], now + STATE_TTL_SECONDS),
            )
            conn.commit()
    return state


def consume_oauth_state(state: str) -> dict[str, Any] | None:
    now = time.time()
    with _db_lock:
        with get_conn() as conn:
            row = conn.execute(
                "SELECT state, user_id, label, owner_label, expires_at FROM oauth_states WHERE state = ?",
                (state,),
            ).fetchone()
            if not row:
                return None
            conn.execute("DELETE FROM oauth_states WHERE state = ?", (state,))
            conn.commit()
            if row["expires_at"] < now:
                return None
            return {
                "user_id": int(row["user_id"]),
                "label": row["label"],
                "owner_label": row["owner_label"],
            }


def get_optional_user(request: Request) -> dict[str, Any] | None:
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        return None
    now = time.time()
    with _db_lock:
        with get_conn() as conn:
            row = conn.execute(
                """
                SELECT u.id, u.email, u.display_name
                FROM sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token_hash = ? AND s.expires_at >= ?
                """,
                (_hash_token(token), now),
            ).fetchone()
    if not row:
        return None
    return {"id": int(row["id"]), "email": row["email"], "display_name": row["display_name"]}


def require_user(request: Request) -> dict[str, Any]:
    user = get_optional_user(request)
    if not user:
        raise HTTPException(status_code=401, detail="Authentication required.")
    return user
