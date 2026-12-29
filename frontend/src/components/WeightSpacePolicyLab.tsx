import React, { useEffect, useRef, useState } from 'react';
import { Cpu, Loader2, Play, RotateCcw, Upload, CheckCircle2, AlertTriangle } from 'lucide-react';
import { fetchWspStatus, runWspFinbert, saveWspPatch } from '../api';
import type { AnalysisResponse, WspRecipe, WspRunResponse, WspStatusResponse } from '../types';
import { InfoTip } from './InfoTip';

interface Props {
  data: AnalysisResponse;
}

const DEFAULT_HEADS = Array.from({ length: 12 }, () => 1.0);

const PRESETS: Record<string, { label: string; desc: string; recipe: WspRecipe }> = {
  baseline: {
    label: 'Baseline FinBERT',
    desc: 'Exact unmodified ProsusAI/finbert (109.5M params) weights.',
    recipe: {
      name: 'Baseline FinBERT',
      alpha_early: 1.0,
      alpha_mid: 1.0,
      alpha_late: 1.0,
      head_scales_l11: [...DEFAULT_HEADS],
      svd_top_k: 3,
      risk_axis_gain: 1.0,
      source: 'preset',
    },
  },
  risk_officer: {
    label: 'Risk-Officer Patch',
    desc: 'Amplifies late-layer financial task vector (1.30×) & negative risk hyperplane (1.45×) to catch subtle downside cues.',
    recipe: {
      name: 'Risk-Officer Patch',
      alpha_early: 1.0,
      alpha_mid: 1.15,
      alpha_late: 1.3,
      head_scales_l11: [1.0, 1.0, 1.25, 1.0, 1.0, 1.0, 1.25, 1.0, 1.0, 1.0, 1.0, 1.0],
      svd_top_k: 3,
      risk_axis_gain: 1.45,
      source: 'preset',
    },
  },
  sec_hedging: {
    label: 'SEC 10-Q Hedging Focus',
    desc: 'Boosts mid-to-late semantic layers + ablates noisy peripheral heads (H0, H11) with Rank-2 denoised classifier SVD.',
    recipe: {
      name: 'SEC 10-Q Hedging Focus',
      alpha_early: 0.9,
      alpha_mid: 1.25,
      alpha_late: 1.35,
      head_scales_l11: [0.0, 1.0, 1.0, 1.5, 1.0, 1.0, 1.0, 1.5, 1.0, 1.0, 1.0, 0.0],
      svd_top_k: 2,
      risk_axis_gain: 1.35,
      source: 'preset',
    },
  },
  despecialized: {
    label: 'De-Specialized Check (α=0.35)',
    desc: 'Rolls late layers 65% back toward base bert-base-uncased to verify how much financial task knowledge lives in L8–L11.',
    recipe: {
      name: 'De-Specialized Check (α=0.35)',
      alpha_early: 0.85,
      alpha_mid: 0.6,
      alpha_late: 0.35,
      head_scales_l11: [...DEFAULT_HEADS],
      svd_top_k: 3,
      risk_axis_gain: 1.0,
      source: 'preset',
    },
  },
};

function labelBadge(lbl: string): string {
  if (lbl === 'positive') return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';
  if (lbl === 'negative') return 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30';
  return 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30';
}

function fmtParams(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
}

export const WeightSpacePolicyLab: React.FC<Props> = ({ data }) => {
  const [status, setStatus] = useState<WspStatusResponse | null>(null);
  const [presetKey, setPresetKey] = useState<string>('risk_officer');
  const [recipe, setRecipe] = useState<WspRecipe>(() => ({
    ...PRESETS.risk_officer.recipe,
    head_scales_l11: [...PRESETS.risk_officer.recipe.head_scales_l11],
  }));
  const [customText, setCustomText] = useState('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<WspRunResponse | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const s = await fetchWspStatus();
        if (!alive) return;
        setStatus(s);
        if (s.status === 'warming_up' || s.status === 'idle') {
          timer = setTimeout(poll, 5000);
        }
      } catch {
        // non-blocking
      }
    };
    poll();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, []);

  const applyPreset = (key: string) => {
    setPresetKey(key);
    setRecipe({
      ...PRESETS[key].recipe,
      head_scales_l11: [...PRESETS[key].recipe.head_scales_l11],
    });
    setNotice(null);
  };

  const cycleHead = (idx: number) => {
    setPresetKey('custom');
    setRecipe((prev) => {
      const cur = prev.head_scales_l11[idx] ?? 1.0;
      const nextVal = Math.abs(cur - 1.0) < 0.05 ? 1.5 : cur > 1.2 ? 0.0 : 1.0;
      const arr = [...prev.head_scales_l11];
      arr[idx] = nextVal;
      return { ...prev, name: 'Custom WSP Patch', head_scales_l11: arr };
    });
  };

  const handleRun = async () => {
    setRunning(true);
    setError(null);
    setNotice(null);
    try {
      const res = await runWspFinbert({
        symbol: data.symbol,
        name: recipe.name,
        alpha_early: recipe.alpha_early,
        alpha_mid: recipe.alpha_mid,
        alpha_late: recipe.alpha_late,
        head_scales_l11: recipe.head_scales_l11,
        svd_top_k: recipe.svd_top_k,
        risk_axis_gain: recipe.risk_axis_gain,
        custom_text: customText.trim() || undefined,
      });
      setResult(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to execute FinBERT weight surgery.');
    } finally {
      setRunning(false);
    }
  };

  const handleImportJson = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    setError(null);
    setNotice(null);
    try {
      const parsed = JSON.parse(await file.text()) as WspRecipe;
      const merged: WspRecipe = {
        name: parsed.name || 'Colab Calibrated Patch',
        alpha_early: Number(parsed.alpha_early ?? 1.0),
        alpha_mid: Number(parsed.alpha_mid ?? 1.0),
        alpha_late: Number(parsed.alpha_late ?? 1.0),
        head_scales_l11:
          Array.isArray(parsed.head_scales_l11) && parsed.head_scales_l11.length === 12
            ? parsed.head_scales_l11.map(Number)
            : [...DEFAULT_HEADS],
        svd_top_k: Number(parsed.svd_top_k ?? 3),
        risk_axis_gain: Number(parsed.risk_axis_gain ?? 1.0),
        source: parsed.source || 'colab',
        oos_dir_acc_pct: parsed.oos_dir_acc_pct ?? null,
        oos_ic: parsed.oos_ic ?? null,
        baseline_dir_acc_pct: parsed.baseline_dir_acc_pct ?? null,
        baseline_ic: parsed.baseline_ic ?? null,
        calibrated_at: parsed.calibrated_at ?? null,
        notes: parsed.notes ?? null,
      };
      setPresetKey('custom');
      setRecipe(merged);
      try {
        const updated = await saveWspPatch(merged);
        setStatus(updated);
        setNotice(`Imported & saved "${merged.name}" as the live Fulcrum FinBERT patch.`);
      } catch {
        setNotice(`Loaded "${merged.name}" into sliders for live preview (sign in to save as server default).`);
      }
    } catch {
      setError('Invalid JSON patch file. Export wsp_patch.json from the Colab notebook.');
    }
  };

  const maxLayerDelta = result
    ? Math.max(0.001, ...result.diagnostics.layer_l2_deltas)
    : 1;

  return (
    <div className="card-surface p-5 sm:p-6 space-y-4">
      {/* Header & Model Status */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <Cpu className="w-4 h-4 text-[var(--accent-gold)]" />
            <h3 className="font-serif-display text-2xl sm:text-3xl text-[var(--ink-primary)]">
              Real FinBERT Weight-Space Programming Lab
              <InfoTip id="wsp_policy" symbol={data.symbol} />
            </h3>
          </div>
          <p className="text-xs text-[var(--ink-muted)] mt-0.5">
            Direct zero-gradient tensor surgery on <span className="font-mono text-[var(--ink-primary)]">ProsusAI/finbert</span> (109.5M params) vs <span className="font-mono">bert-base-uncased</span> task vector · Layer-11 12-head attention · Classifier SVD
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap self-start">
          {status?.status === 'ready' ? (
            <span className="px-2.5 py-1 rounded-full text-[11px] font-medium border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 inline-flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3" /> Real Weights Ready ({fmtParams(status.params_total)})
            </span>
          ) : status?.status === 'error' ? (
            <span className="px-2.5 py-1 rounded-full text-[11px] font-medium border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 inline-flex items-center gap-1">
              <AlertTriangle className="w-3 h-3" /> Load Error
            </span>
          ) : (
            <span className="px-2.5 py-1 rounded-full text-[11px] font-medium border border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300 inline-flex items-center gap-1">
              <Loader2 className="w-3 h-3 animate-spin" /> Loading FinBERT…
            </span>
          )}
          <input ref={fileRef} type="file" accept=".json,application/json" className="hidden" onChange={handleImportJson} />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="px-2.5 py-1 rounded-lg text-[11px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--ink-primary)] hover:border-[var(--accent-gold)] inline-flex items-center gap-1 cursor-pointer"
          >
            <Upload className="w-3 h-3" /> Import Colab Patch
          </button>
          <button
            type="button"
            onClick={() => applyPreset('baseline')}
            className="px-2.5 py-1 rounded-lg text-[11px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] inline-flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" /> Reset
          </button>
        </div>
      </div>

      {/* Live Active Patch Notice */}
      {status?.active_patch && (
        <div className="subtle-surface px-3.5 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2 text-[var(--ink-muted)]">
          <span>
            Live server patch: <strong className="text-[var(--ink-primary)]">{status.active_patch.name}</strong>
            {' '}· α=({status.active_patch.alpha_early.toFixed(2)}, {status.active_patch.alpha_mid.toFixed(2)}, {status.active_patch.alpha_late.toFixed(2)})
            {' '}· SVD Rank {status.active_patch.svd_top_k} · Risk-Axis {status.active_patch.risk_axis_gain.toFixed(2)}×
          </span>
          {data.wsp_neural?.available ? (
            <span className="font-mono text-emerald-700 dark:text-emerald-300">
              {data.symbol} active: News {data.wsp_neural.news_score_100 ?? '—'} · 10-Q Risk {data.wsp_neural.filing_risk_100 ?? '—'}%
            </span>
          ) : (
            <span className="font-mono">Task vector: {status.task_vector_ready ? 'ready (safetensors)' : 'building…'}</span>
          )}
        </div>
      )}

      {/* 1-Click Real Weight Presets */}
      <div className="flex flex-wrap gap-1.5">
        {Object.entries(PRESETS).map(([k, p]) => (
          <button
            key={k}
            type="button"
            onClick={() => applyPreset(k)}
            title={p.desc}
            className={`px-3 py-1 rounded-full text-xs border transition cursor-pointer ${
              presetKey === k
                ? 'bg-slate-900 text-amber-100 border-slate-900 dark:bg-amber-300/20 dark:text-amber-200 dark:border-amber-300/40 font-semibold'
                : 'bg-[var(--bg-subtle)] text-[var(--ink-muted)] border-[var(--border-subtle)] hover:text-[var(--ink-primary)]'
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>

      {/* Real PyTorch Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="subtle-surface p-4 space-y-3">
          <div className="text-[11px] uppercase tracking-wider font-semibold text-[var(--ink-primary)] inline-flex items-center">
            1. Task-Vector Arithmetic (τ = W_finbert − W_bert-base)
            <InfoTip id="wsp_task_vector" symbol={data.symbol} />
          </div>
          {[
            { key: 'alpha_early' as const, label: 'Layers 0–3 (Lexical / Syntax)' },
            { key: 'alpha_mid' as const, label: 'Layers 4–7 (Financial Phrases)' },
            { key: 'alpha_late' as const, label: 'Layers 8–11 + Pooler (Sentiment / Tone)' },
          ].map((s) => (
            <div key={s.key} className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-[var(--ink-muted)]">{s.label}</span>
                <span className="font-mono font-semibold text-[var(--ink-primary)]">{recipe[s.key].toFixed(2)}×</span>
              </div>
              <input
                type="range"
                min={0}
                max={1.6}
                step={0.05}
                value={recipe[s.key]}
                onChange={(e) => {
                  setPresetKey('custom');
                  setRecipe((prev) => ({ ...prev, name: 'Custom WSP Patch', [s.key]: Number(e.target.value) }));
                }}
                className="w-full accent-amber-600 cursor-pointer"
              />
            </div>
          ))}
        </div>

        <div className="subtle-surface p-4 space-y-3">
          <div className="text-[11px] uppercase tracking-wider font-semibold text-[var(--ink-primary)] inline-flex items-center">
            2. Layer-11 Attention Heads &amp; Classifier Hyperplane
            <InfoTip id="wsp_heads_svd" symbol={data.symbol} />
          </div>
          <div className="grid grid-cols-6 gap-1.5">
            {recipe.head_scales_l11.map((val, idx) => {
              const cls =
                val === 0
                  ? 'bg-rose-500/20 text-rose-700 dark:text-rose-300 border-rose-500/40'
                  : val > 1.2
                  ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-500/40'
                  : 'bg-[var(--bg-card)] text-[var(--ink-muted)] border-[var(--border-subtle)]';
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => cycleHead(idx)}
                  title="Click to cycle: 1.0× Normal → 1.5× Boost → 0.0× Ablated"
                  className={`py-1 rounded-md border text-[10px] font-mono cursor-pointer transition ${cls}`}
                >
                  H{idx} {val === 0 ? '0×' : `${val.toFixed(1)}×`}
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div>
              <div className="flex justify-between text-xs mb-1">
                <span className="text-[var(--ink-muted)]">Risk-Axis Gain</span>
                <span className="font-mono font-semibold text-[var(--ink-primary)]">{recipe.risk_axis_gain.toFixed(2)}×</span>
              </div>
              <input
                type="range"
                min={0.5}
                max={1.8}
                step={0.05}
                value={recipe.risk_axis_gain}
                onChange={(e) => {
                  setPresetKey('custom');
                  setRecipe((prev) => ({ ...prev, name: 'Custom WSP Patch', risk_axis_gain: Number(e.target.value) }));
                }}
                className="w-full accent-rose-500 cursor-pointer"
              />
            </div>
            <div>
              <div className="text-xs text-[var(--ink-muted)] mb-1">Classifier SVD Rank</div>
              <div className="flex gap-1">
                {[1, 2, 3].map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => {
                      setPresetKey('custom');
                      setRecipe((prev) => ({ ...prev, name: 'Custom WSP Patch', svd_top_k: k }));
                    }}
                    className={`flex-1 py-1 rounded text-xs font-mono border cursor-pointer ${
                      recipe.svd_top_k === k
                        ? 'bg-slate-900 text-amber-100 border-slate-900 dark:bg-amber-300/20 dark:text-amber-200 dark:border-amber-300/40'
                        : 'bg-[var(--bg-card)] text-[var(--ink-muted)] border-[var(--border-subtle)]'
                    }`}
                  >
                    Rank {k}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Custom Text & Run Button */}
      <div className="flex flex-col sm:flex-row gap-2">
        <input
          type="text"
          value={customText}
          onChange={(e) => setCustomText(e.target.value)}
          placeholder={`Optional: test a custom earnings quote or 10-Q risk sentence alongside ${data.symbol}'s live news & filings…`}
          className="flex-1 px-3 py-2 rounded-lg text-xs border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent-gold)]"
        />
        <button
          type="button"
          onClick={handleRun}
          disabled={running || status?.status !== 'ready'}
          className="px-4 py-2 rounded-lg text-xs font-semibold bg-slate-900 text-amber-100 dark:bg-amber-400 dark:text-slate-950 hover:opacity-90 disabled:opacity-50 inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
        >
          {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
          {running ? 'Running PyTorch…' : 'Run Real Weight Surgery'}
        </button>
      </div>

      {error && (
        <div className="px-3 py-2 rounded-lg text-xs border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="px-3 py-2 rounded-lg text-xs border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {/* Results & Tensor Diagnostics */}
      {result && (
        <div className="space-y-4 pt-2 border-t border-[var(--border-subtle)]">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div className="subtle-surface p-3">
              <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] inline-flex items-center">
                Params Modified <InfoTip id="wsp_params_frob" symbol={data.symbol} />
              </div>
              <div className="font-mono text-base font-bold text-[var(--ink-primary)] mt-0.5">
                {fmtParams(result.diagnostics.params_modified)}
              </div>
              <div className="text-[10px] text-[var(--ink-muted)]">of {fmtParams(result.diagnostics.params_total)}</div>
            </div>
            <div className="subtle-surface p-3">
              <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] inline-flex items-center">
                Frobenius ‖ΔW‖_F <InfoTip id="wsp_params_frob" symbol={data.symbol} />
              </div>
              <div className="font-mono text-base font-bold text-[var(--ink-primary)] mt-0.5">
                {result.diagnostics.total_frobenius_delta.toFixed(2)}
              </div>
              <div className="text-[10px] text-[var(--ink-muted)]">{result.flips_count} verdict flip{result.flips_count === 1 ? '' : 's'}</div>
            </div>
            <div className="subtle-surface p-3">
              <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] inline-flex items-center">
                Classifier SVD (σ₁, σ₂, σ₃) <InfoTip id="wsp_svd" symbol={data.symbol} />
              </div>
              <div className="font-mono text-[11px] font-semibold text-[var(--ink-primary)] mt-1">
                {result.diagnostics.classifier_singular_values_after.map((v) => v.toFixed(2)).join(' · ')}
              </div>
              <div className="text-[10px] text-[var(--ink-muted)]">
                Base: {result.diagnostics.classifier_singular_values_before.map((v) => v.toFixed(2)).join(' · ')}
              </div>
            </div>
            <div className="subtle-surface p-3">
              <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">Inference Latency</div>
              <div className="font-mono text-base font-bold text-[var(--ink-primary)] mt-0.5">
                {Math.round(result.latency_ms)} ms
              </div>
              <div className="text-[10px] text-[var(--ink-muted)]">2× forward pass ({result.items.length} texts)</div>
            </div>
          </div>

          {/* 12-Layer Weight Shift Mini Bars */}
          <div className="subtle-surface p-3.5">
            <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] mb-2 inline-flex items-center">
              Per-Layer Real Weight Shift (‖ΔW_ℓ‖_F across Encoder Layers L0–L11)
              <InfoTip id="wsp_layer_shift" symbol={data.symbol} />
            </div>
            <div className="grid grid-cols-12 gap-1.5 items-end h-16">
              {result.diagnostics.layer_l2_deltas.map((val, idx) => {
                const pct = val > 0 ? Math.max(8, (val / maxLayerDelta) * 100) : 2;
                return (
                  <div key={idx} className="flex flex-col items-center gap-1 h-full justify-end" title={`L${idx}: ‖ΔW‖_F = ${val.toFixed(3)}`}>
                    <div
                      className={`w-full rounded-t ${val > 0 ? 'bg-amber-500/80 dark:bg-amber-400/80' : 'bg-[var(--border-subtle)]'}`}
                      style={{ height: `${pct}%` }}
                    />
                    <span className="text-[9px] font-mono text-[var(--ink-muted)]">L{idx}</span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Aggregate Score Comparison */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            {[
              { title: 'Headlines Sentiment', data: result.summary.news },
              { title: 'SEC 10-Q / 10-K Risk Sentences', data: result.summary.sec_10q },
            ].map((b) => (
              <div key={b.title} className="subtle-surface p-3.5 flex items-center justify-between gap-2">
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">{b.title}</div>
                  {b.data.baseline && b.data.patched ? (
                    <div className="mt-1 font-mono text-xs text-[var(--ink-primary)]">
                      Score: {b.data.baseline.score_100} → <strong>{b.data.patched.score_100}</strong>
                      <span className="ml-2 text-[var(--ink-muted)]">
                        Risk%: {b.data.baseline.risk_100}% → <strong className="text-rose-600 dark:text-rose-400">{b.data.patched.risk_100}%</strong>
                      </span>
                    </div>
                  ) : (
                    <div className="mt-1 text-[11px] text-[var(--ink-muted)]">No texts in this bucket for {data.symbol}</div>
                  )}
                </div>
                {b.data.baseline && b.data.patched && (
                  <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)]">
                    Δ {b.data.patched.score_100 - b.data.baseline.score_100 >= 0 ? '+' : ''}
                    {b.data.patched.score_100 - b.data.baseline.score_100}
                  </span>
                )}
              </div>
            ))}
          </div>

          {/* Per-Sentence Table */}
          <div className="overflow-x-auto border border-[var(--border-subtle)] rounded-xl">
            <table className="w-full text-xs">
              <thead className="bg-[var(--bg-subtle)] text-[var(--ink-muted)] text-[10px] uppercase tracking-wider">
                <tr>
                  <th className="text-left px-3 py-2">Source</th>
                  <th className="text-left px-3 py-2">Text</th>
                  <th className="text-center px-2 py-2">Base</th>
                  <th className="text-center px-2 py-2">Patched</th>
                  <th className="text-right px-3 py-2">Δ Score / Δ Neg</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {result.items.map((row, idx) => (
                  <tr key={idx} className={row.flipped ? 'bg-amber-500/5' : ''}>
                    <td className="px-3 py-2 font-mono text-[10px] uppercase text-[var(--ink-muted)] whitespace-nowrap">
                      {row.source === 'sec_10q' ? '10-Q/K' : row.source}
                    </td>
                    <td className="px-3 py-2 text-[var(--ink-primary)] max-w-md">
                      <div className="line-clamp-2">{row.text}</div>
                      {row.flipped && (
                        <span className="inline-block mt-1 px-1.5 py-0.5 rounded text-[9px] font-semibold bg-amber-500/20 text-amber-800 dark:text-amber-200">
                          VERDICT FLIPPED
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-2 text-center whitespace-nowrap">
                      <span className={`px-1.5 py-0.5 rounded border text-[10px] capitalize ${labelBadge(row.baseline.label)}`}>
                        {row.baseline.label}
                      </span>
                      <div className="font-mono text-[10px] text-[var(--ink-muted)] mt-0.5">
                        +{Math.round(row.baseline.positive * 100)} / −{Math.round(row.baseline.negative * 100)}
                      </div>
                    </td>
                    <td className="px-2 py-2 text-center whitespace-nowrap">
                      <span className={`px-1.5 py-0.5 rounded border text-[10px] capitalize ${labelBadge(row.patched.label)}`}>
                        {row.patched.label}
                      </span>
                      <div className="font-mono text-[10px] text-[var(--ink-muted)] mt-0.5">
                        +{Math.round(row.patched.positive * 100)} / −{Math.round(row.patched.negative * 100)}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-[10px] whitespace-nowrap">
                      <div className={row.delta_score >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                        {row.delta_score >= 0 ? '+' : ''}{(row.delta_score * 100).toFixed(1)} pt
                      </div>
                      <div className="text-[var(--ink-muted)]">
                        neg {row.delta_neg >= 0 ? '+' : ''}{(row.delta_neg * 100).toFixed(1)}%
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
