from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any

_lock = threading.Lock()


def get_db_path() -> Path:
    data_dir = Path(os.environ.get("EXITLENS_DATA_DIR", str(Path(__file__).resolve().parents[3] / "data")))
    data_dir.mkdir(parents=True, exist_ok=True)
    return data_dir / "cache.db"


class SQLiteTTLCache:
    def __init__(self, db_path: Path | None = None):
        self.db_path = db_path or get_db_path()
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=15)
        conn.execute("PRAGMA journal_mode=WAL;")
        return conn

    def _init_db(self) -> None:
        with _lock:
            with self._connect() as conn:
                conn.execute(
                    """
                    CREATE TABLE IF NOT EXISTS cache (
                        key TEXT PRIMARY KEY,
                        value TEXT NOT NULL,
                        expires_at REAL NOT NULL,
                        updated_at REAL NOT NULL
                    )
                    """
                )
                conn.commit()

    def get(self, key: str, allow_stale: bool = False) -> Any | None:
        now = time.time()
        try:
            with _lock:
                with self._connect() as conn:
                    row = conn.execute(
                        "SELECT value, expires_at FROM cache WHERE key = ?",
                        (key,),
                    ).fetchone()
            if not row:
                return None
            value_str, expires_at = row
            if not allow_stale and expires_at < now:
                return None
            return json.loads(value_str)
        except Exception:
            return None

    def set(self, key: str, value: Any, ttl_seconds: int) -> None:
        now = time.time()
        expires_at = now + ttl_seconds
        payload = json.dumps(value, separators=(",", ":"), allow_nan=False)
        with _lock:
            with self._connect() as conn:
                conn.execute(
                    """
                    INSERT INTO cache (key, value, expires_at, updated_at)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(key) DO UPDATE SET
                        value = excluded.value,
                        expires_at = excluded.expires_at,
                        updated_at = excluded.updated_at
                    """,
                    (key, payload, expires_at, now),
                )
                conn.commit()

    def has_key(self, key: str) -> bool:
        try:
            with _lock:
                with self._connect() as conn:
                    row = conn.execute("SELECT 1 FROM cache WHERE key = ?", (key,)).fetchone()
            return row is not None
        except Exception:
            return False

    def delete(self, key: str) -> None:
        with _lock:
            with self._connect() as conn:
                conn.execute("DELETE FROM cache WHERE key = ?", (key,))
                conn.commit()


_singleton: SQLiteTTLCache | None = None


def get_cache() -> SQLiteTTLCache:
    global _singleton
    if _singleton is None:
        _singleton = SQLiteTTLCache()
    return _singleton
