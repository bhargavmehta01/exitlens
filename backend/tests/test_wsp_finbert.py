from __future__ import annotations

from app.services.wsp_finbert import (
    default_recipe,
    get_wsp_status,
    run_wsp_comparison,
    _engine,
)


def test_real_finbert_wsp_task_vector_and_restoration():
    assert _engine.ensure_ready(wait_timeout=180.0), f"Engine failed to load: {get_wsp_status()}"
    status = get_wsp_status()
    assert status["available"] is True
    assert status["task_vector_ready"] is True
    assert status["params_total"] > 100_000_000

    items = [
        {"source": "news", "text": "Company beats revenue estimates but guides Q4 operating margin slightly below Street expectations."},
        {"source": "sec_10q", "text": "We have experienced elongated enterprise sales cycles and increased competitive pricing pressure."},
    ]

    # Non-identity zero-gradient weight surgery
    recipe = {
        "name": "Test Risk Patch",
        "alpha_early": 1.0,
        "alpha_mid": 1.2,
        "alpha_late": 1.35,
        "head_scales_l11": [0.0] + [1.0] * 11,
        "svd_top_k": 2,
        "risk_axis_gain": 1.4,
    }
    res = run_wsp_comparison(items, recipe)
    diag = res["diagnostics"]
    assert diag["params_modified"] > 1_000_000
    assert diag["total_frobenius_delta"] > 0.0
    assert len(diag["layer_l2_deltas"]) == 12
    assert diag["layer_l2_deltas"][11] > 0.0
    assert diag["layer_l2_deltas"][0] == 0.0
    # Confirm predictions actually shifted
    assert any(abs(r["delta_score"]) > 1e-4 for r in res["items"])

    # Identity recipe immediately afterward proves clean exact restoration (zero drift)
    res_base = run_wsp_comparison(items, default_recipe())
    assert res_base["diagnostics"]["params_modified"] == 0
    assert res_base["diagnostics"]["total_frobenius_delta"] == 0.0
    assert all(abs(r["delta_score"]) < 1e-5 for r in res_base["items"])
