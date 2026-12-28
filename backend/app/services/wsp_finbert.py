from __future__ import annotations

import gc
import json
import logging
import math
import os
import shutil
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

FINBERT_MODEL_ID = "ProsusAI/finbert"
BASE_MODEL_ID = "google-bert/bert-base-uncased"
NUM_LAYERS = 12
NUM_HEADS = 12
HEAD_DIM = 64
MAX_BATCH_TEXTS = 16
MAX_SEQ_LEN = 192


def _data_dir() -> Path:
    return Path(os.environ.get("EXITLENS_DATA_DIR", str(Path(__file__).resolve().parents[2] / "data")))


def _wsp_dir() -> Path:
    d = _data_dir() / "wsp_models"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _task_vector_path() -> Path:
    return _wsp_dir() / "finbert_task_vector_fp16.safetensors"


def _patch_path() -> Path:
    return _wsp_dir() / "wsp_patch.json"


def default_recipe() -> dict[str, Any]:
    return {
        "name": "Baseline FinBERT",
        "alpha_early": 1.0,
        "alpha_mid": 1.0,
        "alpha_late": 1.0,
        "head_scales_l11": [1.0] * NUM_HEADS,
        "svd_top_k": 3,
        "risk_axis_gain": 1.0,
        "source": "default",
    }


def sanitize_recipe(raw: dict[str, Any] | None) -> dict[str, Any]:
    r = raw or {}

    def _f(key: str, default: float, lo: float, hi: float) -> float:
        try:
            v = float(r.get(key, default))
            if not math.isfinite(v):
                return default
            return round(max(lo, min(hi, v)), 4)
        except (TypeError, ValueError):
            return default

    raw_heads = r.get("head_scales_l11")
    heads: list[float] = []
    if isinstance(raw_heads, list) and len(raw_heads) == NUM_HEADS:
        for h in raw_heads:
            try:
                hv = float(h)
                heads.append(round(max(0.0, min(2.0, hv if math.isfinite(hv) else 1.0)), 3))
            except (TypeError, ValueError):
                heads.append(1.0)
    else:
        heads = [1.0] * NUM_HEADS

    try:
        svd_k = int(r.get("svd_top_k", 3))
    except (TypeError, ValueError):
        svd_k = 3
    svd_k = max(1, min(3, svd_k))

    out: dict[str, Any] = {
        "name": str(r.get("name") or "Custom WSP Patch")[:80],
        "alpha_early": _f("alpha_early", 1.0, 0.0, 1.8),
        "alpha_mid": _f("alpha_mid", 1.0, 0.0, 1.8),
        "alpha_late": _f("alpha_late", 1.0, 0.0, 1.8),
        "head_scales_l11": heads,
        "svd_top_k": svd_k,
        "risk_axis_gain": _f("risk_axis_gain", 1.0, 0.5, 2.0),
        "source": str(r.get("source") or "custom")[:40],
    }
    for meta_key in ("oos_dir_acc_pct", "oos_ic", "calibrated_at", "notes", "baseline_dir_acc_pct", "baseline_ic"):
        if meta_key in r and r[meta_key] is not None:
            out[meta_key] = r[meta_key]
    return out


def _is_identity_recipe(recipe: dict[str, Any]) -> bool:
    return (
        abs(recipe["alpha_early"] - 1.0) < 1e-6
        and abs(recipe["alpha_mid"] - 1.0) < 1e-6
        and abs(recipe["alpha_late"] - 1.0) < 1e-6
        and all(abs(h - 1.0) < 1e-6 for h in recipe["head_scales_l11"])
        and recipe["svd_top_k"] == 3
        and abs(recipe["risk_axis_gain"] - 1.0) < 1e-6
    )


def _load_active_patch() -> dict[str, Any]:
    p = _patch_path()
    if p.exists():
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
            return sanitize_recipe(data)
        except Exception as exc:
            logger.warning("Failed to read active WSP patch %s: %s", p, exc)
    return default_recipe()


class _FinBertWspEngine:
    def __init__(self) -> None:
        self._state_lock = threading.Lock()
        self._infer_lock = threading.Lock()
        self._status = "idle"  # idle | warming_up | ready | error
        self._error: str | None = None
        self._tokenizer: Any = None
        self._model: Any = None
        self._base_fp16: dict[str, Any] = {}
        self._dirty_keys: set[str] = set()
        self._active_recipe_sig: str | None = None
        self._params_total: int = 0
        self._task_vector_ready: bool = False
        self._id2label: dict[int, str] = {0: "positive", 1: "negative", 2: "neutral"}
        self._pos_idx = 0
        self._neg_idx = 1
        self._neu_idx = 2
        self._warmup_started = False

    def start_warmup(self) -> None:
        with self._state_lock:
            if self._warmup_started or self._status in ("warming_up", "ready"):
                return
            self._warmup_started = True
            self._status = "warming_up"
            self._error = None
        t = threading.Thread(target=self._warmup_worker, name="wsp-finbert-warmup", daemon=True)
        t.start()

    def ensure_ready(self, wait_timeout: float = 0.0) -> bool:
        if self._status == "ready":
            return True
        if self._status == "idle":
            self.start_warmup()
        if wait_timeout > 0:
            deadline = time.time() + wait_timeout
            while time.time() < deadline:
                if self._status in ("ready", "error"):
                    break
                time.sleep(0.25)
        return self._status == "ready"

    def _remove_base_hf_cache(self) -> None:
        try:
            hf_home = Path(os.environ.get("HF_HOME", str(Path.home() / ".cache" / "huggingface")))
            hub_dir = hf_home / "hub" / f"models--{BASE_MODEL_ID.replace('/', '--')}"
            if hub_dir.exists():
                shutil.rmtree(hub_dir, ignore_errors=True)
                logger.info("Cleaned up raw %s cache after task-vector build", BASE_MODEL_ID)
        except Exception as exc:
            logger.warning("Failed to remove base HF cache: %s", exc)

    def _build_task_vector_if_missing(self, finbert_model: Any) -> bool:
        tv_path = _task_vector_path()
        if tv_path.exists() and tv_path.stat().st_size > 10_000_000:
            return True

        import torch
        from safetensors.torch import save_file
        from transformers import AutoModel

        logger.info("Building FinBERT task vector (%s - %s)...", FINBERT_MODEL_ID, BASE_MODEL_ID)
        base_enc = AutoModel.from_pretrained(BASE_MODEL_ID, dtype=torch.float32)
        base_sd = base_enc.state_dict()
        fin_sd = finbert_model.state_dict()

        deltas: dict[str, Any] = {}
        for k, fin_t in fin_sd.items():
            if not k.startswith("bert.") or not fin_t.is_floating_point():
                continue
            sub_k = k[len("bert."):]
            base_t = base_sd.get(sub_k)
            if base_t is None or base_t.shape != fin_t.shape:
                continue
            deltas[k] = (fin_t.detach().float() - base_t.detach().float()).to(torch.float16).contiguous()

        del base_enc, base_sd
        gc.collect()

        tmp_path = tv_path.with_suffix(".safetensors.tmp")
        save_file(deltas, str(tmp_path))
        tmp_path.replace(tv_path)
        del deltas
        gc.collect()

        self._remove_base_hf_cache()
        logger.info("Saved FinBERT task vector (%s, %.1f MB)", tv_path.name, tv_path.stat().st_size / 1e6)
        return True

    def _warmup_worker(self) -> None:
        try:
            import torch
            from transformers import AutoModelForSequenceClassification, AutoTokenizer

            torch.set_num_threads(2)
            t0 = time.time()
            logger.info("Warming up real FinBERT WSP engine (%s)...", FINBERT_MODEL_ID)

            tokenizer = AutoTokenizer.from_pretrained(FINBERT_MODEL_ID)
            model = AutoModelForSequenceClassification.from_pretrained(FINBERT_MODEL_ID, dtype=torch.float32)
            model.eval()

            id2label = {int(k): str(v).lower() for k, v in (model.config.id2label or {}).items()}
            pos_idx = next((i for i, l in id2label.items() if "pos" in l), 0)
            neg_idx = next((i for i, l in id2label.items() if "neg" in l), 1)
            neu_idx = next((i for i, l in id2label.items() if "neu" in l), 2)

            tv_ready = self._build_task_vector_if_missing(model)

            # Store lean fp16 backup of mutable float weights only (~219 MB)
            base_fp16: dict[str, Any] = {}
            params_total = 0
            for k, p in model.named_parameters():
                params_total += p.numel()
                if p.is_floating_point() and (
                    k.startswith("bert.encoder.layer.")
                    or k.startswith("bert.pooler.")
                    or k.startswith("classifier.")
                ):
                    base_fp16[k] = p.detach().to(torch.float16).cpu().clone()

            with self._state_lock:
                self._tokenizer = tokenizer
                self._model = model
                self._base_fp16 = base_fp16
                self._params_total = params_total
                self._task_vector_ready = tv_ready
                self._id2label = id2label
                self._pos_idx = pos_idx
                self._neg_idx = neg_idx
                self._neu_idx = neu_idx
                self._dirty_keys = set()
                self._active_recipe_sig = None
                self._status = "ready"
                self._error = None

            logger.info(
                "FinBERT WSP ready in %.1fs (params=%d, task_vector=%s, labels=%s)",
                time.time() - t0,
                params_total,
                tv_ready,
                id2label,
            )
        except Exception as exc:
            logger.exception("FinBERT WSP warmup failed")
            with self._state_lock:
                self._status = "error"
                self._error = str(exc)

    def _restore_base_locked(self) -> None:
        if not self._dirty_keys:
            return
        param_map = dict(self._model.named_parameters())
        for k in list(self._dirty_keys):
            base_t = self._base_fp16.get(k)
            p = param_map.get(k)
            if base_t is not None and p is not None:
                p.data.copy_(base_t.to(dtype=p.dtype))
        self._dirty_keys.clear()
        self._active_recipe_sig = None

    def _layer_idx(self, key: str) -> int | None:
        prefix = "bert.encoder.layer."
        if not key.startswith(prefix):
            return None
        rest = key[len(prefix):]
        dot = rest.find(".")
        if dot <= 0:
            return None
        try:
            idx = int(rest[:dot])
            return idx if 0 <= idx < NUM_LAYERS else None
        except ValueError:
            return None

    def _apply_recipe_locked(self, recipe: dict[str, Any]) -> dict[str, Any]:
        import torch
        from safetensors import safe_open

        self._restore_base_locked()
        param_map = dict(self._model.named_parameters())

        # Baseline classifier singular values
        clf_base = self._base_fp16["classifier.weight"].float()
        _, s_before, _ = torch.linalg.svd(clf_base, full_matrices=False)
        sv_before = [round(float(x), 4) for x in s_before.tolist()]

        layer_sq = [0.0] * NUM_LAYERS
        other_sq = 0.0
        params_modified = 0

        if _is_identity_recipe(recipe):
            self._active_recipe_sig = json.dumps(recipe, sort_keys=True)
            return {
                "params_total": self._params_total,
                "params_modified": 0,
                "total_frobenius_delta": 0.0,
                "layer_l2_deltas": [0.0] * NUM_LAYERS,
                "classifier_singular_values_before": sv_before,
                "classifier_singular_values_after": sv_before,
            }

        a_early = float(recipe["alpha_early"])
        a_mid = float(recipe["alpha_mid"])
        a_late = float(recipe["alpha_late"])
        head_scales = [float(h) for h in recipe["head_scales_l11"]]
        svd_k = int(recipe["svd_top_k"])
        risk_gain = float(recipe["risk_axis_gain"])

        # 1. Task-vector arithmetic: W' = W_finbert + (alpha - 1) * (W_finbert - W_bert_base)
        need_tv = (
            abs(a_early - 1.0) > 1e-6
            or abs(a_mid - 1.0) > 1e-6
            or abs(a_late - 1.0) > 1e-6
        )
        if need_tv and self._task_vector_ready and _task_vector_path().exists():
            with safe_open(str(_task_vector_path()), framework="pt", device="cpu") as tv:
                tv_keys = set(tv.keys())
                for k, base_t in self._base_fp16.items():
                    if k.startswith("classifier.") or k not in tv_keys:
                        continue
                    li = self._layer_idx(k)
                    if li is not None:
                        alpha = a_early if li <= 3 else a_mid if li <= 7 else a_late
                    elif k.startswith("bert.pooler."):
                        alpha = a_late
                    else:
                        continue
                    scale = alpha - 1.0
                    if abs(scale) < 1e-6:
                        continue
                    p = param_map.get(k)
                    if p is None:
                        continue
                    delta = tv.get_tensor(k).float() * scale
                    p.data.copy_(base_t.float() + delta)
                    self._dirty_keys.add(k)
                    sq = float(torch.sum(delta * delta).item())
                    params_modified += p.numel()
                    if li is not None:
                        layer_sq[li] += sq
                    else:
                        other_sq += sq

        # 2. Surgical Layer-11 Attention Head Scaling / Ablation
        if any(abs(h - 1.0) > 1e-6 for h in head_scales):
            qkv_prefixes = [
                "bert.encoder.layer.11.attention.self.query",
                "bert.encoder.layer.11.attention.self.key",
                "bert.encoder.layer.11.attention.self.value",
            ]
            for pref in qkv_prefixes:
                wk, bk = f"{pref}.weight", f"{pref}.bias"
                if wk in param_map and wk in self._base_fp16:
                    p = param_map[wk]
                    before = p.data.clone()
                    for h, s in enumerate(head_scales):
                        if abs(s - 1.0) > 1e-6:
                            p.data[h * HEAD_DIM:(h + 1) * HEAD_DIM, :].mul_(s)
                    diff = p.data - before
                    if torch.count_nonzero(diff).item() > 0:
                        self._dirty_keys.add(wk)
                        layer_sq[11] += float(torch.sum(diff * diff).item())
                        params_modified += int(torch.count_nonzero(diff).item())
                if bk in param_map and bk in self._base_fp16:
                    p = param_map[bk]
                    before = p.data.clone()
                    for h, s in enumerate(head_scales):
                        if abs(s - 1.0) > 1e-6:
                            p.data[h * HEAD_DIM:(h + 1) * HEAD_DIM].mul_(s)
                    diff = p.data - before
                    if torch.count_nonzero(diff).item() > 0:
                        self._dirty_keys.add(bk)
                        layer_sq[11] += float(torch.sum(diff * diff).item())
                        params_modified += int(torch.count_nonzero(diff).item())

            out_k = "bert.encoder.layer.11.attention.output.dense.weight"
            if out_k in param_map and out_k in self._base_fp16:
                p = param_map[out_k]
                before = p.data.clone()
                for h, s in enumerate(head_scales):
                    if abs(s - 1.0) > 1e-6:
                        p.data[:, h * HEAD_DIM:(h + 1) * HEAD_DIM].mul_(s)
                diff = p.data - before
                if torch.count_nonzero(diff).item() > 0:
                    self._dirty_keys.add(out_k)
                    layer_sq[11] += float(torch.sum(diff * diff).item())
                    params_modified += int(torch.count_nonzero(diff).item())

        # 3. Classifier Head SVD Rank Truncation + Risk-Axis Gain
        sv_after = list(sv_before)
        if svd_k < 3 or abs(risk_gain - 1.0) > 1e-6:
            p_clf = param_map["classifier.weight"]
            w = clf_base.clone()
            if svd_k < 3:
                u, s, vh = torch.linalg.svd(w, full_matrices=False)
                s_trunc = s.clone()
                s_trunc[svd_k:] = 0.0
                w = (u * s_trunc.unsqueeze(0)) @ vh
            if abs(risk_gain - 1.0) > 1e-6:
                w[self._neg_idx].mul_(risk_gain)
                w[self._pos_idx].mul_(1.0 / math.sqrt(risk_gain))
            diff = w - clf_base
            p_clf.data.copy_(w)
            self._dirty_keys.add("classifier.weight")
            other_sq += float(torch.sum(diff * diff).item())
            params_modified += int(torch.count_nonzero(diff).item())
            _, s_aft, _ = torch.linalg.svd(w, full_matrices=False)
            sv_after = [round(float(x), 4) for x in s_aft.tolist()]

        # Recompute exact per-layer L2 norms vs base_fp16 (avoids double-counting L11 TV + head edit)
        exact_layer_sq = [0.0] * NUM_LAYERS
        exact_other_sq = 0.0
        for k in self._dirty_keys:
            base_t = self._base_fp16.get(k)
            p = param_map.get(k)
            if base_t is None or p is None:
                continue
            d = p.data.float() - base_t.float()
            sq = float(torch.sum(d * d).item())
            li = self._layer_idx(k)
            if li is not None:
                exact_layer_sq[li] += sq
            else:
                exact_other_sq += sq

        total_frob = math.sqrt(sum(exact_layer_sq) + exact_other_sq)
        self._active_recipe_sig = json.dumps(recipe, sort_keys=True)
        return {
            "params_total": self._params_total,
            "params_modified": params_modified,
            "total_frobenius_delta": round(total_frob, 4),
            "layer_l2_deltas": [round(math.sqrt(x), 4) for x in exact_layer_sq],
            "classifier_singular_values_before": sv_before,
            "classifier_singular_values_after": sv_after,
        }

    def _infer_locked(self, texts: list[str]) -> list[dict[str, Any]]:
        import torch

        if not texts:
            return []
        clean_texts = [t.strip()[:900] for t in texts[:MAX_BATCH_TEXTS]]
        enc = self._tokenizer(
            clean_texts,
            padding=True,
            truncation=True,
            max_length=MAX_SEQ_LEN,
            return_tensors="pt",
        )
        with torch.no_grad():
            logits = self._model(**enc).logits
            probs = torch.softmax(logits, dim=-1).cpu().tolist()

        out: list[dict[str, Any]] = []
        for txt, pr in zip(clean_texts, probs):
            p_pos = float(pr[self._pos_idx])
            p_neg = float(pr[self._neg_idx])
            p_neu = float(pr[self._neu_idx])
            if p_pos >= p_neg and p_pos >= p_neu:
                label = "positive"
            elif p_neg >= p_pos and p_neg >= p_neu:
                label = "negative"
            else:
                label = "neutral"
            out.append(
                {
                    "text": txt,
                    "positive": round(p_pos, 4),
                    "negative": round(p_neg, 4),
                    "neutral": round(p_neu, 4),
                    "label": label,
                    "score": round(p_pos - p_neg, 4),
                }
            )
        return out

    def get_status(self) -> dict[str, Any]:
        active = _load_active_patch()
        with self._state_lock:
            return {
                "available": self._status == "ready",
                "status": self._status,
                "error": self._error,
                "model_id": FINBERT_MODEL_ID,
                "base_model_id": BASE_MODEL_ID,
                "params_total": self._params_total or 109_484_547,
                "num_layers": NUM_LAYERS,
                "num_heads": NUM_HEADS,
                "task_vector_ready": self._task_vector_ready or _task_vector_path().exists(),
                "active_patch": active,
            }

    def score_active(self, texts: list[str]) -> dict[str, Any] | None:
        if self._status != "ready":
            return None
        clean = [t for t in texts if isinstance(t, str) and t.strip()]
        if not clean:
            return None
        recipe = _load_active_patch()
        sig = json.dumps(recipe, sort_keys=True)
        with self._infer_lock:
            if self._active_recipe_sig != sig:
                self._apply_recipe_locked(recipe)
            preds = self._infer_locked(clean)
        avg_score = sum(p["score"] for p in preds) / len(preds)
        avg_neg = sum(p["negative"] for p in preds) / len(preds)
        return {
            "model_id": FINBERT_MODEL_ID,
            "active_patch_name": recipe["name"],
            "score_100": round(avg_score * 100.0),
            "risk_100": round(avg_neg * 100.0),
            "items": preds,
        }

    def compare_recipe(self, items: list[dict[str, str]], raw_recipe: dict[str, Any]) -> dict[str, Any]:
        if not self.ensure_ready(wait_timeout=0.0):
            raise RuntimeError(
                f"FinBERT WSP engine is currently '{self._status}'. "
                + (self._error or "Please wait a moment while weights finish loading.")
            )
        recipe = sanitize_recipe(raw_recipe)
        filtered = [
            {"source": str(it.get("source") or "custom"), "text": str(it.get("text") or "").strip()}
            for it in items
            if str(it.get("text") or "").strip()
        ][:MAX_BATCH_TEXTS]
        if not filtered:
            raise ValueError("Provide at least one headline or SEC sentence to score.")
        texts = [x["text"] for x in filtered]

        t0 = time.time()
        with self._infer_lock:
            # 1. Baseline FinBERT (exact identity weights)
            base_recipe = default_recipe()
            self._apply_recipe_locked(base_recipe)
            base_preds = self._infer_locked(texts)

            # 2. Patched FinBERT (user/Colab WSP recipe)
            diag = self._apply_recipe_locked(recipe)
            pat_preds = self._infer_locked(texts)

            # Restore active saved patch so background scoring remains consistent
            active = _load_active_patch()
            if json.dumps(active, sort_keys=True) != self._active_recipe_sig:
                self._apply_recipe_locked(active)

        latency_ms = round((time.time() - t0) * 1000.0, 1)

        rows = []
        flips = 0
        for meta, bp, pp in zip(filtered, base_preds, pat_preds):
            flipped = bp["label"] != pp["label"]
            if flipped:
                flips += 1
            rows.append(
                {
                    "source": meta["source"],
                    "text": meta["text"],
                    "baseline": {k: bp[k] for k in ("positive", "negative", "neutral", "label", "score")},
                    "patched": {k: pp[k] for k in ("positive", "negative", "neutral", "label", "score")},
                    "delta_score": round(pp["score"] - bp["score"], 4),
                    "delta_neg": round(pp["negative"] - bp["negative"], 4),
                    "flipped": flipped,
                }
            )

        def _agg(subset: list[dict[str, Any]], key: str) -> dict[str, Any] | None:
            if not subset:
                return None
            return {
                "count": len(subset),
                "score_100": round((sum(x[key]["score"] for x in subset) / len(subset)) * 100.0),
                "risk_100": round((sum(x[key]["negative"] for x in subset) / len(subset)) * 100.0),
            }

        news_rows = [r for r in rows if r["source"] == "news"]
        sec_rows = [r for r in rows if r["source"] == "sec_10q"]

        return {
            "model_id": FINBERT_MODEL_ID,
            "base_model_id": BASE_MODEL_ID,
            "recipe": recipe,
            "diagnostics": diag,
            "latency_ms": latency_ms,
            "flips_count": flips,
            "summary": {
                "all": {"baseline": _agg(rows, "baseline"), "patched": _agg(rows, "patched")},
                "news": {"baseline": _agg(news_rows, "baseline"), "patched": _agg(news_rows, "patched")},
                "sec_10q": {"baseline": _agg(sec_rows, "baseline"), "patched": _agg(sec_rows, "patched")},
            },
            "items": rows,
        }


_engine = _FinBertWspEngine()


def start_background_wsp_warmup() -> None:
    _engine.start_warmup()


def get_wsp_status() -> dict[str, Any]:
    return _engine.get_status()


def score_texts_active(texts: list[str]) -> dict[str, Any] | None:
    return _engine.score_active(texts)


def run_wsp_comparison(items: list[dict[str, str]], recipe: dict[str, Any]) -> dict[str, Any]:
    return _engine.compare_recipe(items, recipe)


def save_active_patch(raw_patch: dict[str, Any]) -> dict[str, Any]:
    patch = sanitize_recipe(raw_patch)
    patch.setdefault("saved_at", datetime.now(timezone.utc).isoformat())
    p = _patch_path()
    p.write_text(json.dumps(patch, indent=2), encoding="utf-8")
    return _engine.get_status()
