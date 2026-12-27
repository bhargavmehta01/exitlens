from __future__ import annotations

import math
from typing import Any

import numpy as np
from pydantic import BaseModel


def sanitize_json(obj: Any) -> Any:
    """Recursively convert numpy types, pandas values, NaN, and Inf into clean JSON-safe Python values."""
    if obj is None:
        return None
    if isinstance(obj, (bool, np.bool_)):
        return bool(obj)
    if isinstance(obj, (int, np.integer)):
        return int(obj)
    if isinstance(obj, (float, np.floating)):
        v = float(obj)
        if math.isnan(v) or math.isinf(v):
            return None
        return v
    if isinstance(obj, dict):
        return {str(k): sanitize_json(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [sanitize_json(x) for x in obj]
    if hasattr(obj, "isoformat"):
        try:
            return obj.isoformat()
        except Exception:
            return str(obj)
    if isinstance(obj, str):
        return obj
    try:
        # Handle pandas NA / NaT
        if obj != obj:
            return None
    except Exception:
        pass
    return str(obj)


class SearchResult(BaseModel):
    symbol: str
    name: str
    exchange: str | None = None
    type: str | None = None
    sector: str | None = None
